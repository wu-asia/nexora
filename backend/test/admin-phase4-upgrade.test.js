/**
 * Phase 4 migration: v9 -> v10.
 * Verifies that existing audit rows gain readable identity snapshots, the new
 * history table is available, and pre-upgrade sessions remain valid.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/database/migrations");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-phase4-upgrade-"));
const legacyPath = path.join(tmpDir, "legacy.db");
const { openDatabase } = await import("../src/database/driver/index.js");
const legacy = openDatabase(legacyPath, "auto");
legacy.pragma("foreign_keys = ON");
legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, "001_init.sql"), "utf8"));
legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, "002_feedback.sql"), "utf8"));
// 003 contains the legacy email verification tables used by later migrations.
legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, "003_email_verification.sql"), "utf8"));
legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, "004_admin_console.sql"), "utf8"));
legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, "005_username_unique.sql"), "utf8"));
legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, "006_user_accounts.sql"), "utf8"));
legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, "007_email_domain_allowlist.sql"), "utf8"));
legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, "008_admin_lifecycle.sql"), "utf8"));
legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, "009_admin_permissions.sql"), "utf8"));
legacy.pragma("user_version = 9");

const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
const { hashPassword } = await import("../src/utils/password.js");
const hash = await hashPassword("Legacy-Password-1");
legacy
  .prepare(
    `INSERT INTO administrators
       (username, password_hash, display_name, role, email, must_change_password)
     VALUES ('legacy-owner', ?, 'Legacy Owner', 'owner', 'legacy-owner@example.test', 0)`
  )
  .run(hash);
legacy
  .prepare(
    `INSERT INTO admin_audit_log
       (admin_id, action, target_type, target_id, detail, created_at)
     VALUES (1, 'ticket_status', 'ticket', 'NX-LEGACY1', '{"status":"open"}', datetime('now'))`
  )
  .run();
const token = crypto.randomBytes(32).toString("base64url");
const sessionId = crypto.createHash("sha256").update(token).digest("hex");
legacy
  .prepare(
    `INSERT INTO admin_sessions
       (id, admin_id, expires_at, max_expires_at, last_seen_at)
     VALUES (?, 1, ?, ?, datetime('now'))`
  )
  .run(sessionId, future, future);
legacy.close();

process.env.DB_PATH = legacyPath;
process.env.IP_SALT = "phase4-upgrade-ip-salt";
process.env.FORM_SECRET = "phase4-upgrade-form-secret";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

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

test("v9 upgrades to v10, backfills audit identity and keeps the old session", async () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 11);
  assert.equal(db.pragma("user_version", { simple: true }), 11);
  assert.deepEqual(inspectSchema().missing, []);

  const row = db.prepare("SELECT actor_snapshot, target_snapshot, outcome FROM admin_audit_log").get();
  assert.equal(row.outcome, "success");
  const actor = JSON.parse(row.actor_snapshot);
  assert.equal(actor.username, "legacy-owner");
  assert.equal(actor.email, "legacy-owner@example.test");
  assert.equal(actor.role, "owner");
  assert.equal(row.target_snapshot, null, "ticket targets are not administrator identities");

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((item) => item.name);
  assert.ok(tables.includes("admin_login_history"));
  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
    .all()
    .map((item) => item.name);
  for (const name of [
    "idx_admin_login_history_admin_created",
    "idx_admin_login_history_event_created",
    "idx_admin_sessions_admin_created",
    "idx_audit_outcome_created",
  ]) {
    assert.ok(indexes.includes(name), `missing index ${name}`);
  }

  const me = await fetch(`${baseUrl}/api/admin/console/me`, {
    headers: { Cookie: `nexora_admin=${token}` },
  });
  assert.equal(me.status, 200);
});
