/**
 * Phase 5 migration: v10 -> v11.
 * Verifies the dedicated impersonation table and audit context columns are
 * created, the owner-only capability is seeded, and pre-upgrade Owner sessions
 * and audit history remain valid.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/database/migrations");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-phase5-upgrade-"));
const legacyPath = path.join(tmpDir, "legacy.db");
const { openDatabase } = await import("../src/database/driver/index.js");
const legacy = openDatabase(legacyPath, "auto");
legacy.pragma("foreign_keys = ON");
for (const file of [
  "001_init.sql", "002_feedback.sql", "003_email_verification.sql",
  "004_admin_console.sql", "005_username_unique.sql", "006_user_accounts.sql",
  "007_email_domain_allowlist.sql", "008_admin_lifecycle.sql",
  "009_admin_permissions.sql", "010_admin_audit_sessions.sql",
]) {
  legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
}
legacy.pragma("user_version = 10");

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
process.env.IP_SALT = "phase5-upgrade-ip-salt";
process.env.FORM_SECRET = "phase5-upgrade-form-secret";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb, LATEST_VERSION, inspectSchema } = await import("../src/database/index.js");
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

test("v10 upgrades to v11 with impersonation structure and keeps the old session", async () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 11);
  assert.equal(db.pragma("user_version", { simple: true }), 11);
  assert.deepEqual(inspectSchema().missing, []);

  const impersonationCols = db.prepare("PRAGMA table_info(admin_impersonations)").all().map((row) => row.name);
  for (const column of [
    "id", "owner_admin_id", "target_admin_id", "owner_session_id", "token_hash",
    "csrf_hash", "reason", "read_only", "started_at", "expires_at", "ended_at",
    "end_reason", "voluntary_end", "owner_snapshot", "target_snapshot",
  ]) {
    assert.ok(impersonationCols.includes(column), `missing column ${column}`);
  }
  const auditCols = db.prepare("PRAGMA table_info(admin_audit_log)").all().map((row) => row.name);
  for (const column of [
    "impersonation_id", "effective_admin_id", "effective_admin_snapshot", "session_id",
  ]) {
    assert.ok(auditCols.includes(column), `missing audit column ${column}`);
  }

  // Legacy audit rows remain readable and unmodified in their original fields.
  const legacyAudit = db
    .prepare("SELECT actor_snapshot, action, outcome FROM admin_audit_log")
    .get();
  assert.equal(legacyAudit.action, "ticket_status");
  assert.equal(legacyAudit.outcome, "success");

  // The owner-only impersonation capability is seeded into the catalogue.
  const key = db
    .prepare("SELECT owner_only FROM admin_permissions WHERE key = 'admins.impersonate'")
    .get();
  assert.equal(key.owner_only, 1);

  // The pre-upgrade Owner session still authenticates and has all permissions.
  const res = await fetch(`${baseUrl}/api/admin/console/me`, {
    headers: { Cookie: `nexora_admin=${token}` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.admin.role, "owner");
  assert.ok(body.permissions.includes("admins.impersonate"));
  assert.equal(body.impersonation, null);

  // Indexes needed for scoped impersonation queries exist.
  const indexes = db.prepare("PRAGMA index_list(admin_impersonations)").all().map((row) => row.name);
  assert.ok(indexes.includes("idx_imp_one_active_per_owner"));
  assert.ok(indexes.includes("idx_imp_token"));
  assert.ok(indexes.includes("idx_imp_owner_started"));
  assert.ok(indexes.includes("idx_imp_target_started"));
});
