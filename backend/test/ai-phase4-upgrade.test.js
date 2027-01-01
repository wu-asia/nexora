/**
 * Nexora AI Phase 4 — migration 014 -> 015 upgrade test.
 *
 * Builds a v14 database containing an already-existing conversation and
 * messages, then boots the app to verify migration 015 is purely additive:
 * public ids are backfilled, request ids are nullable, the atomic quota ledger
 * exists, the global daily cap is seeded, and all prior rows survive.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/database/migrations"
);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase4-upgrade-"));
const legacyPath = path.join(tmpDir, "legacy-v14.db");

const { openDatabase } = await import("../src/database/driver/index.js");
const legacy = openDatabase(legacyPath, "auto");
legacy.pragma("foreign_keys = ON");
for (const file of [
  "001_init.sql", "002_feedback.sql", "003_email_verification.sql",
  "004_admin_console.sql", "005_username_unique.sql", "006_user_accounts.sql",
  "007_email_domain_allowlist.sql", "008_admin_lifecycle.sql",
  "009_admin_permissions.sql", "010_admin_audit_sessions.sql",
  "011_admin_impersonation.sql", "012_ai_foundation.sql",
  "013_ai_admin_api.sql", "014_ai_gateway_ledger.sql",
]) {
  legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
}
legacy.pragma("user_version = 14");
legacy
  .prepare(
    `INSERT INTO users (email, password_hash, display_name, status, email_verified_at)
     VALUES ('legacy@example.test', 'scrypt$test$hash', 'Legacy', 'active', datetime('now'))`
  )
  .run();
legacy
  .prepare(
    `INSERT INTO ai_providers (name, display_name, protocol, base_url, status)
     VALUES ('njfu-ai-hub', 'NJFU AI Hub', 'openai-compatible',
             'https://acm.njfu.edu.cn/aihub/api/v1', 'active')`
  )
  .run();
legacy
  .prepare(
    `INSERT INTO ai_models (provider_id, model_id, display_name, enabled)
     VALUES (1, 'deepseek-flash', 'DeepSeek Flash', 1)`
  )
  .run();
legacy
  .prepare(
    `INSERT INTO ai_conversations (user_id, title, message_count)
     VALUES (1, 'Legacy conversation', 2)`
  )
  .run();
legacy
  .prepare(
    `INSERT INTO ai_messages (conversation_id, role, content, status)
     VALUES (1, 'user', 'legacy question', 'completed')`
  )
  .run();
legacy
  .prepare(
    `INSERT INTO ai_messages (conversation_id, role, content, status)
     VALUES (1, 'assistant', 'legacy answer', 'completed')`
  )
  .run();
legacy.close();

process.env.DB_PATH = legacyPath;
process.env.IP_SALT = "phase4-upgrade-ip-salt-value";
process.env.FORM_SECRET = "phase4-upgrade-form-secret-value";
process.env.AI_KEY_ENCRYPTION_SECRET = "f".repeat(64);
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { getDb, closeDb, LATEST_VERSION, inspectSchema } = await import("../src/database/index.js");
const { getGatewayDiagnostics } = await import("../src/ai/gateway.js");

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("v14 upgrades to v15 additively and preserves all existing AI content", () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 18);
  assert.equal(db.pragma("user_version", { simple: true }), 18);
  assert.equal(inspectSchema().ok, true);
  assert.deepEqual(inspectSchema().missing, []);

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_conversations").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_messages").get().n, 2);
  assert.equal(db.prepare("SELECT content FROM ai_messages WHERE id = 1").get().content, "legacy question");

  const conversation = db.prepare("SELECT * FROM ai_conversations WHERE id = 1").get();
  assert.match(conversation.public_id, /^cnv_[0-9a-f]{24}$/);
  assert.equal(db.prepare("SELECT request_id FROM ai_messages WHERE id = 1").get().request_id, null);

  const columns = db.pragma("table_info(ai_chat_quota_reservations)").map((col) => col.name);
  for (const name of ["request_id", "user_id", "quota_day", "status", "release_reason"]) {
    assert.ok(columns.includes(name), `missing reservation column ${name}`);
  }
  assert.equal(
    db.prepare("SELECT value FROM ai_settings WHERE key = 'daily_requests_global'").get().value,
    "1000"
  );
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_settings").get().n, 11);

  // One reservation per logical request is enforced by the unique request_id.
  db.prepare(
    `INSERT INTO ai_chat_quota_reservations (request_id, user_id, quota_day)
     VALUES ('legacy-req-1', 1, '2026-12-30')`
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO ai_chat_quota_reservations (request_id, user_id, quota_day)
           VALUES ('legacy-req-1', 1, '2026-12-30')`
        )
        .run(),
    /UNIQUE constraint failed/
  );
  assert.equal(getGatewayDiagnostics().chat_enabled, false);
});
