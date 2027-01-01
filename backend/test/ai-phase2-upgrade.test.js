/**
 * Nexora AI Phase 2 — migration 012 -> 013 upgrade test.
 *
 * Builds a v12 database with existing provider, model and settings rows, then
 * boots the app to verify migration 013 is additive and preserves all data.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/database/migrations"
);
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase2-upgrade-"));
const legacyPath = path.join(tmpDir, "legacy-v12.db");

const { openDatabase } = await import("../src/database/driver/index.js");
const legacy = openDatabase(legacyPath, "auto");
legacy.pragma("foreign_keys = ON");
for (const file of [
  "001_init.sql", "002_feedback.sql", "003_email_verification.sql",
  "004_admin_console.sql", "005_username_unique.sql", "006_user_accounts.sql",
  "007_email_domain_allowlist.sql", "008_admin_lifecycle.sql",
  "009_admin_permissions.sql", "010_admin_audit_sessions.sql",
  "011_admin_impersonation.sql", "012_ai_foundation.sql",
]) {
  legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
}
legacy.pragma("user_version = 12");

const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
const token = crypto.randomBytes(32).toString("base64url");
const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
const csrf = "upgrade-csrf";
const csrfHash = crypto.createHash("sha256").update(csrf).digest("hex");

legacy
  .prepare(
    `INSERT INTO administrators
       (username, password_hash, display_name, role, email, must_change_password)
     VALUES ('v12-owner', 'scrypt$test$hash', 'V12 Owner', 'owner', 'v12-owner@example.test', 0)`
  )
  .run();
legacy
  .prepare(
    `INSERT INTO admin_sessions (id, admin_id, csrf_hash, expires_at, max_expires_at)
     VALUES (?, 1, ?, ?, ?)`
  )
  .run(tokenHash, csrfHash, future, future);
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
legacy.close();

process.env.DB_PATH = legacyPath;
process.env.IP_SALT = "phase2-upgrade-ip-salt-value";
process.env.FORM_SECRET = "phase2-upgrade-form-secret-value";
process.env.AI_KEY_ENCRYPTION_SECRET = "d".repeat(64);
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

test("v12 upgrades to v13 additively with provider defaults and new settings", async () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 18);
  assert.equal(db.pragma("user_version", { simple: true }), 18);
  assert.deepEqual(inspectSchema().missing, []);
  assert.equal(inspectSchema().ok, true);

  const provider = db.prepare("SELECT * FROM ai_providers WHERE id = 1").get();
  assert.equal(provider.name, "njfu-ai-hub");
  assert.equal(provider.base_url, "https://acm.njfu.edu.cn/aihub/api/v1");
  assert.equal(provider.provider_type, "njfu-ai-hub");
  assert.equal(provider.enabled, 0);
  assert.equal(provider.timeout_ms, 15000);

  const settings = Object.fromEntries(
    db.prepare("SELECT key, value FROM ai_settings").all().map((r) => [r.key, r.value])
  );
  assert.equal(settings.chat_enabled, "false");
  // Migration 016 (timeout tuning) raises the seeded default from 30000.
  assert.equal(settings.request_timeout_ms, "60000");
  assert.equal(settings.auto_fallback_enabled, "true");
  assert.equal(settings.default_context_length, "8192");

  // Existing model and Owner session survive the upgrade.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_models").get().n, 1);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM admin_permission_grants WHERE permission_key LIKE 'ai.%'").get().n,
    0
  );
  const res = await fetch(`${baseUrl}/api/admin/console/ai/providers`, {
    headers: { Cookie: `nexora_admin=${token}` },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.providers.length, 1);
  assert.equal(body.providers[0].provider_type, "njfu-ai-hub");
  assert.equal(body.providers[0].enabled, false);
  assert.equal(body.providers[0].timeout_ms, 15000);
});
