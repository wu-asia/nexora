/**
 * Migration 009 upgrade path: an existing v8 database with a live ordinary
 * Admin session must gain the narrow permission baseline, not full access.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(HERE, "../src/database/migrations");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-perm-upgrade-"));
const dbPath = path.join(tmpDir, "v8.db");

process.env.DB_PATH = dbPath;
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { openDatabase } = await import("../src/database/driver/index.js");
const { hashPassword } = await import("../src/utils/password.js");

const passwordHash = await hashPassword("Upgrade-Password-1");
const token = crypto.randomBytes(24).toString("base64url");
const csrf = crypto.randomBytes(24).toString("base64url");
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

const legacy = openDatabase(dbPath, "auto");
legacy.pragma("foreign_keys = ON");
for (const file of [
  "001_init.sql", "002_feedback.sql", "003_email_verification.sql",
  "004_admin_console.sql", "005_username_unique.sql", "006_user_accounts.sql",
  "007_email_domain_allowlist.sql", "008_admin_lifecycle.sql",
]) {
  legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
}
legacy.pragma("user_version = 8");
legacy
  .prepare(
    `INSERT INTO administrators
       (username, password_hash, display_name, role, email, email_verified_at)
     VALUES ('Upgrade_Owner', ?, 'Upgrade Owner', 'owner', 'upgrade.owner@example.test', datetime('now'))`
  )
  .run(passwordHash);
const adminId = Number(
  legacy
    .prepare(
      `INSERT INTO administrators
         (username, password_hash, display_name, role, email, email_verified_at)
       VALUES ('Upgrade_Admin', ?, 'Upgrade Admin', 'admin', 'upgrade.admin@example.test', datetime('now'))`
    )
    .run(passwordHash).lastInsertRowid
);
const future = new Date(Date.now() + 3600_000)
  .toISOString()
  .replace("T", " ")
  .slice(0, 19);
legacy
  .prepare(
    `INSERT INTO admin_sessions (id, admin_id, expires_at, max_expires_at, csrf_hash)
     VALUES (?, ?, ?, ?, ?)`
  )
  .run(sha256(token), adminId, future, future, sha256(csrf));
legacy.close();

const { createApp } = await import("../src/app.js");
const { getDb, closeDb, LATEST_VERSION, inspectSchema } = await import(
  "../src/database/index.js"
);
const app = createApp();
let server;
let baseUrl;
const cookie = `nexora_admin=${token}`;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("v8 upgrades to v9 with a narrow baseline and keeps the existing session", async () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 11);
  assert.equal(db.pragma("user_version", { simple: true }), 11);
  assert.deepEqual(inspectSchema().missing, []);

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_permissions").get().n, 17);
  const grants = db
    .prepare("SELECT permission_key FROM admin_permission_grants WHERE admin_id = ? ORDER BY permission_key")
    .all(adminId)
    .map((row) => row.permission_key);
  assert.deepEqual(grants, [
    "dashboard.view", "email_domains.view", "mail.view", "tickets.close",
    "tickets.note", "tickets.reply", "tickets.view", "users.view",
  ]);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM admin_permission_grants WHERE admin_id = 1").get().n,
    0,
    "Owner must not depend on grant rows"
  );
  for (const key of ["admins.manage", "audit.view", "tickets.manage", "email_domains.manage"]) {
    assert.ok(!grants.includes(key), `upgrade over-granted ${key}`);
  }

  const me = await fetch(`${baseUrl}/api/admin/console/me`, { headers: { Cookie: cookie } });
  assert.equal(me.status, 200);
  assert.deepEqual((await me.json()).permissions, grants);

  const tickets = await fetch(`${baseUrl}/api/admin/console/tickets`, { headers: { Cookie: cookie } });
  assert.equal(tickets.status, 200);
  const audit = await fetch(`${baseUrl}/api/admin/console/audit`, { headers: { Cookie: cookie } });
  assert.equal(audit.status, 403);
  assert.equal((await audit.json()).error, "forbidden");
});
