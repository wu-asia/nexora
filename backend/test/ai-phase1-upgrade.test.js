/**
 * Migration 012 upgrade path: an existing v11 database with live users,
 * administrators and sessions must gain the AI foundation and five owner-only
 * permission keys without altering any existing row or granting AI access.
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-upgrade-"));
const dbPath = path.join(tmpDir, "v11.db");

process.env.DB_PATH = dbPath;
process.env.IP_SALT = "ai-upgrade-ip-salt-long-enough";
process.env.FORM_SECRET = "ai-upgrade-form-secret-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "f".repeat(64);
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { openDatabase } = await import("../src/database/driver/index.js");
const { hashPassword } = await import("../src/utils/password.js");

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);

const legacy = openDatabase(dbPath, "auto");
legacy.pragma("foreign_keys = ON");
for (let version = 1; version <= 11; version += 1) {
  const file = fs.readdirSync(MIGRATIONS_DIR).find((name) => name.startsWith(`${String(version).padStart(3, "0")}_`));
  legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
}
legacy.pragma("user_version = 11");

const passwordHash = await hashPassword("Upgrade-Password-1");
legacy
  .prepare(
    `INSERT INTO administrators (username, password_hash, display_name, role, email, email_verified_at)
     VALUES ('AI_Owner', ?, 'AI Owner', 'owner', 'ai.owner@example.test', datetime('now'))`
  )
  .run(passwordHash);
const adminId = Number(
  legacy
    .prepare(
      `INSERT INTO administrators (username, password_hash, display_name, role, email, email_verified_at)
       VALUES ('AI_Admin', ?, 'AI Admin', 'admin', 'ai.admin@example.test', datetime('now'))`
    )
    .run(passwordHash).lastInsertRowid
);
const userId = Number(
  legacy
    .prepare(
      `INSERT INTO users (email, password_hash, display_name, status, email_verified_at)
       VALUES ('ai.user@example.test', ?, 'AI User', 'active', datetime('now'))`
    )
    .run(passwordHash).lastInsertRowid
);
// Mirror the v11 narrow baseline that migration 009 would have seeded.
for (const key of [
  "dashboard.view", "tickets.view", "tickets.reply", "tickets.note",
  "tickets.close", "users.view", "mail.view", "email_domains.view",
]) {
  legacy
    .prepare("INSERT INTO admin_permission_grants (admin_id, permission_key) VALUES (?, ?)")
    .run(adminId, key);
}
const adminToken = crypto.randomBytes(24).toString("base64url");
const adminCsrf = crypto.randomBytes(24).toString("base64url");
legacy
  .prepare(
    `INSERT INTO admin_sessions (id, admin_id, expires_at, max_expires_at, csrf_hash)
     VALUES (?, ?, ?, ?, ?)`
  )
  .run(sha256(adminToken), adminId, future, future, sha256(adminCsrf));
legacy.close();

const { createApp } = await import("../src/app.js");
const { getDb, closeDb, LATEST_VERSION, inspectSchema } = await import(
  "../src/database/index.js"
);

const app = createApp();
let server;
let baseUrl;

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

test("v11 upgrades to v12 with AI tables, owner-only keys and preserved data", async () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 18);
  assert.equal(db.pragma("user_version", { simple: true }), 18);
  const report = inspectSchema();
  assert.equal(report.ok, true);
  assert.deepEqual(report.missing, []);
  assert.equal(report.foreignKeyErrors.length, 0);

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM administrators").get().n, 2);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users WHERE id = ?").get(userId).n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_sessions").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_permissions").get().n, 28);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM admin_permissions WHERE group_name = 'ai' AND owner_only = 1").get().n,
    11
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_settings").get().n, 11);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM admin_permission_grants WHERE permission_key LIKE 'ai.%'").get().n,
    0,
    "upgrade must not grant AI permissions to existing admins"
  );

  const me = await fetch(`${baseUrl}/api/admin/console/me`, {
    headers: { Cookie: `nexora_admin=${adminToken}` },
  });
  assert.equal(me.status, 200);
  const body = await me.json();
  assert.equal(body.admin.role, "admin");
  assert.equal(body.permissions.length, 8);
  assert.ok(!body.permissions.some((key) => key.startsWith("ai.")));
});
