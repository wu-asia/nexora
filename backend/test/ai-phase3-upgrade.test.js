/**
 * Nexora AI Phase 3 — migration 013 -> 014 (and later additive) upgrade test.
 *
 * Builds a v13 database with existing provider, model, request log and usage
 * rows, then boots the app to verify migration 014 is additive, preserves all
 * data, and enforces the one-usage-event-per-request_id duplicate-billing
 * guard. Later additive migrations (015) apply on top without altering these
 * assertions.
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
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase3-upgrade-"));
const legacyPath = path.join(tmpDir, "legacy-v13.db");

const { openDatabase } = await import("../src/database/driver/index.js");
const legacy = openDatabase(legacyPath, "auto");
legacy.pragma("foreign_keys = ON");
for (const file of [
  "001_init.sql", "002_feedback.sql", "003_email_verification.sql",
  "004_admin_console.sql", "005_username_unique.sql", "006_user_accounts.sql",
  "007_email_domain_allowlist.sql", "008_admin_lifecycle.sql",
  "009_admin_permissions.sql", "010_admin_audit_sessions.sql",
  "011_admin_impersonation.sql", "012_ai_foundation.sql",
  "013_ai_admin_api.sql",
]) {
  legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
}
legacy.pragma("user_version = 13");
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
    `INSERT INTO ai_request_logs (provider_id, model_id, protocol, status)
     VALUES (1, 1, 'openai-compatible', 'success')`
  )
  .run();
legacy
  .prepare(
    `INSERT INTO ai_usage_events (provider_id, model_id, event_type, quota_day, total_tokens)
     VALUES (1, 1, 'completion', '2026-12-30', 42)`
  )
  .run();
legacy.close();

process.env.DB_PATH = legacyPath;
process.env.IP_SALT = "phase3-upgrade-ip-salt-value";
process.env.FORM_SECRET = "phase3-upgrade-form-secret-value";
process.env.AI_KEY_ENCRYPTION_SECRET = "e".repeat(64);
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { getDb, closeDb, LATEST_VERSION, inspectSchema } = await import("../src/database/index.js");
const { getGatewayDiagnostics } = await import("../src/ai/gateway.js");

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("v13 upgrades through v14/v15 additively and preserves existing AI rows", () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 16);
  assert.equal(db.pragma("user_version", { simple: true }), 16);
  assert.equal(inspectSchema().ok, true);
  assert.deepEqual(inspectSchema().missing, []);

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_providers").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_models").get().n, 1);
  assert.equal(db.prepare("SELECT total_tokens AS n FROM ai_usage_events").get().n, 42);
  assert.equal(db.prepare("SELECT request_id FROM ai_request_logs WHERE id = 1").get().request_id, null);
  assert.equal(db.prepare("SELECT request_id FROM ai_usage_events WHERE id = 1").get().request_id, null);

  // Unique partial index guarantees at most one billed event per logical request.
  db.prepare(
    `INSERT INTO ai_usage_events (request_id, event_type, quota_day, total_tokens)
     VALUES ('req-once', 'completion', '2026-12-30', 10)`
  ).run();
  assert.throws(
    () =>
      db
        .prepare(
          `INSERT INTO ai_usage_events (request_id, event_type, quota_day, total_tokens)
           VALUES ('req-once', 'completion', '2026-12-30', 10)`
        )
        .run(),
    /UNIQUE constraint failed/
  );
  assert.equal(
    db
      .prepare(
        `INSERT OR IGNORE INTO ai_usage_events (request_id, event_type, quota_day, total_tokens)
         VALUES ('req-once', 'completion', '2026-12-30', 10)`
      )
      .run().changes,
    0
  );
  assert.equal(getGatewayDiagnostics().chat_enabled, false);
});
