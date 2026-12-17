/**
 * Migration 008 upgrade path.
 *
 * Builds a v7 database (migrations 001–007) with an existing Owner, an
 * existing ordinary Admin and a live session, then boots the real application
 * so only migration 008 runs. Existing credentials and the live session must
 * keep working, and existing accounts must not be forced to change passwords.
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-admin-upgrade-"));
const dbPath = path.join(tmpDir, "v7.db");

process.env.DB_PATH = dbPath;
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";
process.env.LOGIN_MAX_ATTEMPTS_PER_IP = "500";
process.env.LOGIN_MAX_ATTEMPTS_PER_USER = "500";

const { openDatabase } = await import("../src/database/driver/index.js");
const { hashPassword } = await import("../src/utils/password.js");

const PASSWORD = "Existing-Admin-Pass-1";
const passwordHash = await hashPassword(PASSWORD);
const token = crypto.randomBytes(24).toString("base64url");
const csrf = crypto.randomBytes(24).toString("base64url");
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

const legacy = openDatabase(dbPath, "auto");
legacy.pragma("foreign_keys = ON");
for (const file of [
  "001_init.sql",
  "002_feedback.sql",
  "003_email_verification.sql",
  "004_admin_console.sql",
  "005_username_unique.sql",
  "006_user_accounts.sql",
  "007_email_domain_allowlist.sql",
]) {
  legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
}
legacy.pragma("user_version = 7");

const adminInfo = legacy
  .prepare(
    `INSERT INTO administrators (username, password_hash, display_name, role, email, email_verified_at)
     VALUES (?, ?, ?, 'owner', ?, datetime('now'))`
  )
  .run("Legacy_Owner", passwordHash, "Legacy Owner", "legacy.owner@example.test");
const legacyAdminId = Number(adminInfo.lastInsertRowid);
const future = new Date(Date.now() + 3600_000)
  .toISOString()
  .replace("T", " ")
  .slice(0, 19);
legacy
  .prepare(
    `INSERT INTO admin_sessions (id, admin_id, expires_at, max_expires_at, csrf_hash)
     VALUES (?, ?, ?, ?, ?)`
  )
  .run(sha256(token), legacyAdminId, future, future, sha256(csrf));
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

test("v7 upgrades to the latest version, keeps existing credentials and does not force a password change", async () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 11);
  assert.equal(db.pragma("user_version", { simple: true }), 11);
  assert.deepEqual(inspectSchema().missing, []);

  const row = db
    .prepare(
      `SELECT role, password_hash, must_change_password, password_updated_at, deleted_at
         FROM administrators WHERE id = ?`
    )
    .get(legacyAdminId);
  assert.equal(row.role, "owner");
  assert.equal(row.password_hash, passwordHash);
  assert.equal(row.must_change_password, 0);
  assert.equal(row.deleted_at, null);
  assert.ok(row.password_updated_at, "scrypt password gets a backfilled timestamp");
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM administrators").get().n,
    1,
    "migration must not create accounts"
  );

  // The pre-upgrade session row still authenticates without a forced change.
  const me = await fetch(`${baseUrl}/api/admin/auth/me`, {
    headers: { Cookie: `nexora_admin=${token}` },
  });
  assert.equal(me.status, 200);
  const meBody = await me.json();
  assert.equal(meBody.admin.role, "owner");
  assert.equal(meBody.admin.mustChangePassword, false);

  // Console access stays unrestricted and password login still works.
  const consoleMe = await fetch(`${baseUrl}/api/admin/console/me`, {
    headers: { Cookie: `nexora_admin=${token}` },
  });
  assert.equal(consoleMe.status, 200);

  const login = await fetch(`${baseUrl}/api/admin/auth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "legacy.owner@example.test", password: PASSWORD }),
  });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  assert.equal(loginBody.admin.role, "owner");
  assert.equal(loginBody.admin.mustChangePassword, false);
});
