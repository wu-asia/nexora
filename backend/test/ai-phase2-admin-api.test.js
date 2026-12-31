/**
 * Nexora AI Phase 2 — Owner-only Admin API integration tests.
 *
 * Isolated temporary database and a local mock upstream server (enabled only
 * through the non-production AI_ALLOW_INSECURE_PROVIDER_HTTP opt-in). No real
 * external API call, no production database touch.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase2-"));
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

process.env.DB_PATH = path.join(tmpDir, "ai.db");
process.env.IP_SALT = "phase2-ip-salt-value-long-enough";
process.env.FORM_SECRET = "phase2-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "c".repeat(64);
process.env.AI_PROVIDER_ALLOWED_HOSTS = "127.0.0.1";
process.env.AI_ALLOW_INSECURE_PROVIDER_HTTP = "true";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");

const db = getDb();
const app = createApp();
let server;
let baseUrl;
let upstream;
let upstreamUrl;
let ownerToken;
let adminToken;
let impToken;
let ownerId;
let adminId;

const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
const OWNER_CSRF = "owner-csrf-token-phase2";
const ADMIN_CSRF = "admin-csrf-token-phase2";
const IMP_CSRF = "imp-csrf-token-phase2";
const SECRET_1 = "sk-live-SUPERSECRET-9876";
const SECRET_2 = "sk-live-ROTATED-4321";

function seedAdmin({ username, email, role }) {
  return Number(
    db
      .prepare(
        `INSERT INTO administrators
           (username, password_hash, display_name, role, email, must_change_password, created_at)
         VALUES (?, ?, ?, ?, ?, 0, datetime('now'))`
      )
      .run(username, "scrypt$test$hash", username, role, email).lastInsertRowid
  );
}

function seedSession(token, adminIdValue, csrf) {
  const id = sha256(token);
  db.prepare(
    `INSERT INTO admin_sessions
       (id, admin_id, csrf_hash, expires_at, max_expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))`
  ).run(id, adminIdValue, sha256(csrf), future, future);
}

function seedImpersonation() {
  db.prepare(
    `INSERT INTO admin_impersonations
       (owner_admin_id, target_admin_id, owner_session_id, token_hash, csrf_hash,
        reason, read_only, expires_at, owner_snapshot, target_snapshot)
     VALUES (?, ?, ?, ?, ?, 'phase2-test', 0, ?, '{}', '{}')`
  ).run(
    ownerId,
    adminId,
    sha256(ownerToken),
    sha256(impToken),
    sha256(IMP_CSRF),
    future
  );
}

async function api(method, urlPath, { session, csrf, body, impersonation = false } = {}) {
  const headers = {};
  if (session) headers.Cookie = `nexora_admin=${session}`;
  if (impersonation) headers.Cookie += `; nexora_impersonation=${impToken}`;
  if (csrf) headers["x-csrf-token"] = csrf;
  const hasBody = !["GET", "HEAD", "OPTIONS"].includes(method);
  if (hasBody) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: hasBody ? JSON.stringify(body ?? {}) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* keep raw text for assertions */
  }
  return { status: res.status, body: json, text };
}

const owner = (method, urlPath, body) =>
  api(method, urlPath, { session: ownerToken, csrf: OWNER_CSRF, body });
const ordinary = (method, urlPath, body) =>
  api(method, urlPath, { session: adminToken, csrf: ADMIN_CSRF, body });

test.before(async () => {
  // Mock upstream: only the valid key is accepted; /models advertises the two
  // first-phase Nexora models; /private-redirect simulates SSRF via redirect.
  upstream = http.createServer((req, res) => {
    const authorized =
      req.headers.authorization === `Bearer ${SECRET_1}` ||
      req.headers["x-api-key"] === SECRET_1;
    if (req.url === "/v1/private-redirect") {
      res.writeHead(302, { Location: "http://169.254.169.254/latest/meta-data/" });
      return res.end();
    }
    if (req.url === "/v1/models") {
      if (!authorized) {
        res.writeHead(401, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: "invalid_api_key" }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({ data: [{ id: "deepseek-flash" }, { id: "glm-5.3" }] })
      );
    }
    res.writeHead(404);
    return res.end();
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  upstreamUrl = `http://127.0.0.1:${upstream.address().port}/v1`;

  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  ownerId = seedAdmin({ username: "phase2-owner", email: "owner@phase2.test", role: "owner" });
  adminId = seedAdmin({ username: "phase2-admin", email: "admin@phase2.test", role: "admin" });
  ownerToken = crypto.randomBytes(32).toString("base64url");
  adminToken = crypto.randomBytes(32).toString("base64url");
  impToken = crypto.randomBytes(32).toString("base64url");
  seedSession(ownerToken, ownerId, OWNER_CSRF);
  seedSession(adminToken, adminId, ADMIN_CSRF);
  seedImpersonation();
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => upstream.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("authentication, CSRF and role boundaries are inherited from Admin Console", async () => {
  const anon = await api("GET", "/api/admin/console/ai/providers");
  assert.equal(anon.status, 401);

  const ordinaryGet = await ordinary("GET", "/api/admin/console/ai/providers");
  assert.equal(ordinaryGet.status, 403);

  const ordinarySettings = await ordinary("GET", "/api/admin/console/ai/settings");
  assert.equal(ordinarySettings.status, 403);

  const badCsrf = await api("POST", "/api/admin/console/ai/providers", {
    session: ownerToken,
    csrf: "wrong-csrf",
    body: { name: "x" },
  });
  assert.equal(badCsrf.status, 403);
  assert.equal(badCsrf.body.error, "csrf_failed");

  const ok = await owner("GET", "/api/admin/console/ai/providers");
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.providers, []);
});

test("Provider CRUD enforces host allowlist, SSRF guard and required fields", async () => {
  const blocked = await owner("POST", "/api/admin/console/ai/providers", {
    name: "evil-host",
    provider_type: "njfu-ai-hub",
    protocol: "openai-compatible",
    base_url: "https://evil.example.com/v1",
  });
  assert.equal(blocked.status, 400);
  assert.equal(blocked.body.error, "ai_provider_url_blocked");

  const badType = await owner("POST", "/api/admin/console/ai/providers", {
    name: "bad-type",
    provider_type: "unknown-provider",
    protocol: "openai-compatible",
    base_url: upstreamUrl,
  });
  assert.equal(badType.status, 400);

  const created = await owner("POST", "/api/admin/console/ai/providers", {
    name: "njfu-ai-hub",
    display_name: "NJFU AI Hub",
    provider_type: "njfu-ai-hub",
    protocol: "openai-compatible",
    base_url: upstreamUrl,
    enabled: false,
    timeout_ms: 12000,
  });
  assert.equal(created.status, 201);
  const provider = created.body.provider;
  for (const field of [
    "id", "name", "provider_type", "base_url", "protocol", "enabled",
    "timeout_ms", "created_at", "updated_at",
  ]) {
    assert.ok(field in provider, `missing provider field ${field}`);
  }
  assert.equal(provider.name, "njfu-ai-hub");
  assert.equal(provider.provider_type, "njfu-ai-hub");
  assert.equal(provider.protocol, "openai-compatible");
  assert.equal(provider.enabled, false);
  assert.equal(provider.timeout_ms, 12000);
  assert.equal(provider.secret, null);

  const duplicate = await owner("POST", "/api/admin/console/ai/providers", {
    name: "njfu-ai-hub",
    protocol: "openai-compatible",
    base_url: upstreamUrl,
  });
  assert.equal(duplicate.status, 409);

  const updated = await owner("PUT", `/api/admin/console/ai/providers/${provider.id}`, {
    enabled: true,
    timeout_ms: 15000,
    display_name: "NJFU AI Hub Primary",
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.provider.enabled, true);
  assert.equal(updated.body.provider.status, "active");
  assert.equal(updated.body.provider.timeout_ms, 15000);

  const list = await owner("GET", "/api/admin/console/ai/providers");
  assert.equal(list.body.providers.length, 1);
  assert.equal(list.body.providers[0].display_name, "NJFU AI Hub Primary");

  // Store provider id on the test context via a global for subsequent tests.
  globalThis.__phase2ProviderId = provider.id;
});

test("API keys are encrypted at rest, masked on read, rotatable and audited without plaintext", async () => {
  const id = globalThis.__phase2ProviderId;
  const set = await owner("POST", `/api/admin/console/ai/providers/${id}/secret`, {
    api_key: SECRET_1,
  });
  assert.equal(set.status, 200);
  assert.equal(set.body.secret.key_hint, "***9876");
  assert.equal(set.body.secret.secret_version, 1);
  const setText = JSON.stringify(set.body);
  assert.ok(!setText.includes(SECRET_1), "response must never contain plaintext key");
  assert.ok(!setText.includes("ciphertext"));

  const row = db.prepare("SELECT * FROM ai_provider_secrets WHERE provider_id = ? AND status = 'active'").get(id);
  assert.notEqual(row.ciphertext, SECRET_1);
  assert.ok(!row.ciphertext.includes(SECRET_1));
  assert.ok(row.auth_tag.length > 0);

  const providerView = await owner("GET", "/api/admin/console/ai/providers");
  assert.equal(providerView.body.providers[0].secret.key_hint, "***9876");
  assert.ok(!providerView.text.includes(SECRET_1));

  const rotated = await owner("POST", `/api/admin/console/ai/providers/${id}/secret`, {
    api_key: SECRET_2,
  });
  assert.equal(rotated.status, 200);
  assert.equal(rotated.body.secret.key_hint, "***4321");
  assert.equal(rotated.body.secret.secret_version, 2);
  const active = db.prepare("SELECT * FROM ai_provider_secrets WHERE provider_id = ? AND status = 'active'").get(id);
  assert.equal(active.secret_version, 2);
  const retired = db.prepare("SELECT * FROM ai_provider_secrets WHERE provider_id = ? AND status = 'retired'").get(id);
  assert.equal(retired.ciphertext, "");

  const removed = await owner("DELETE", `/api/admin/console/ai/providers/${id}/secret`);
  assert.equal(removed.status, 200);
  assert.equal(removed.body.secret.configured, false);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_provider_secrets WHERE provider_id = ? AND status = 'active'").get(id).n,
    0
  );

  // Restore the first key so connection tests can succeed.
  await owner("POST", `/api/admin/console/ai/providers/${id}/secret`, { api_key: SECRET_1 });

  const auditRes = await owner("GET", "/api/admin/console/audit?limit=100");
  assert.equal(auditRes.status, 200);
  assert.ok(!auditRes.text.includes(SECRET_1), "audit log must never contain plaintext key");
  assert.ok(!auditRes.text.includes(SECRET_2));
  const actions = auditRes.body.entries.map((e) => e.action);
  assert.ok(actions.includes("ai_provider_secret_updated"));
  assert.ok(actions.includes("ai_provider_secret_deleted"));
});

test("Provider connection test verifies upstream and never exposes the key", async () => {
  const id = globalThis.__phase2ProviderId;
  const ok = await owner("POST", `/api/admin/console/ai/providers/${id}/test`);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.reachable, true);
  assert.equal(ok.body.http_status, 200);
  assert.equal(ok.body.health_status, "healthy");
  assert.ok(!ok.text.includes(SECRET_1));

  await owner("POST", `/api/admin/console/ai/providers/${id}/secret`, { api_key: "sk-wrong-key-0000" });
  const bad = await owner("POST", `/api/admin/console/ai/providers/${id}/test`);
  assert.equal(bad.status, 200);
  assert.equal(bad.body.reachable, false);
  assert.equal(bad.body.http_status, 401);
  assert.equal(bad.body.health_status, "degraded");
  assert.ok(!bad.text.includes("sk-wrong-key-0000"));

  await owner("POST", `/api/admin/console/ai/providers/${id}/secret`, { api_key: SECRET_1 });
});

test("Model registration enforces the first-phase whitelist (deepseek-flash only) with connection testing", async () => {
  const providerId = globalThis.__phase2ProviderId;
  const unsupported = await owner("POST", "/api/admin/console/ai/models", {
    provider_id: providerId,
    model_id: "not-in-phase2",
  });
  assert.equal(unsupported.status, 400);

  // glm-5.3 is NOT part of the confirmed first-phase catalogue (hub console,
  // 2026-12-31): the registration API must reject it outright.
  const glmRejected = await owner("POST", "/api/admin/console/ai/models", {
    provider_id: providerId,
    model_id: "glm-5.3",
    enabled: false,
  });
  assert.equal(glmRejected.status, 400);
  assert.equal(glmRejected.body.error, "model_not_supported");

  const first = await owner("POST", "/api/admin/console/ai/models", {
    provider_id: providerId,
    model_id: "deepseek-flash",
    display_name: "DeepSeek Flash",
    enabled: false,
    supports_streaming: true,
    context_window: 32768,
    max_output_tokens: 2048,
  });
  assert.equal(first.status, 201);
  assert.equal(first.body.model.enabled, false);
  assert.equal(first.body.model.provider_id, providerId);
  globalThis.__deepseekId = first.body.model.id;

  // A second schedulable model is still needed as a routing/fallback fixture
  // for later phases; it is seeded directly into the store (bypassing the
  // API whitelist, which is test-fixture-only and not a supported path).
  globalThis.__glmId = Number(
    db
      .prepare(
        `INSERT INTO ai_models (provider_id, model_id, display_name, enabled, supports_streaming)
         VALUES (?, 'glm-5.3', 'glm-5.3', 0, 0)`
      )
      .run(providerId).lastInsertRowid
  );

  const dup = await owner("POST", "/api/admin/console/ai/models", {
    provider_id: providerId,
    model_id: "deepseek-flash",
  });
  assert.equal(dup.status, 409);

  const probe = await owner("POST", `/api/admin/console/ai/models/${globalThis.__deepseekId}/test`);
  assert.equal(probe.status, 200);
  assert.equal(probe.body.reachable, true);
  assert.equal(probe.body.model_available, true);

  const enabled = await owner("PUT", `/api/admin/console/ai/models/${globalThis.__deepseekId}`, {
    enabled: true,
  });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.body.model.enabled, true);
  await owner("PUT", `/api/admin/console/ai/models/${globalThis.__glmId}`, { enabled: true });

  const list = await owner("GET", "/api/admin/console/ai/models");
  assert.equal(list.body.models.length, 2);
  assert.deepEqual(
    list.body.models.map((m) => m.model_id).sort(),
    ["deepseek-flash", "glm-5.3"]
  );
});

test("Scheduling settings apply live; disabled models never participate in scheduling", async () => {
  const deepseekId = globalThis.__deepseekId;
  const glmId = globalThis.__glmId;

  await owner("PUT", `/api/admin/console/ai/models/${glmId}`, { enabled: false });
  const disabledCandidate = await owner("PUT", "/api/admin/console/ai/settings", {
    default_model_id: glmId,
  });
  assert.equal(disabledCandidate.status, 400);
  await owner("PUT", `/api/admin/console/ai/models/${glmId}`, { enabled: true });

  const updated = await owner("PUT", "/api/admin/console/ai/settings", {
    default_model_id: deepseekId,
    fallback_model_id: glmId,
    auto_fallback_enabled: true,
    request_timeout_ms: 20000,
    max_output_tokens: 1024,
    chat_enabled: true,
    daily_requests_per_user: 10,
    daily_tokens_per_user: 100000,
    default_context_length: 4096,
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.settings.chat_enabled, true);
  assert.equal(updated.body.settings.default_model_id, deepseekId);
  assert.equal(updated.body.settings.default_context_length, 4096);
  assert.equal(updated.body.changes.chat_enabled.after, true);

  const current = await owner("GET", "/api/admin/console/ai/settings");
  assert.equal(current.body.resolved.scheduling_enabled, true);
  assert.equal(current.body.resolved.effective_default_model_id, deepseekId);
  assert.equal(current.body.resolved.effective_fallback_model_id, glmId);

  // Disabling the default model removes it from scheduling immediately.
  await owner("PUT", `/api/admin/console/ai/models/${deepseekId}`, { enabled: false });
  const afterDisable = await owner("GET", "/api/admin/console/ai/settings");
  assert.equal(afterDisable.body.resolved.effective_default_model_id, glmId);
  assert.equal(afterDisable.body.resolved.used_fallback_as_default, true);
  assert.equal(afterDisable.body.resolved.scheduling_enabled, true);

  // Disabling both leaves no schedulable model.
  await owner("PUT", `/api/admin/console/ai/models/${glmId}`, { enabled: false });
  const bothDisabled = await owner("GET", "/api/admin/console/ai/settings");
  assert.equal(bothDisabled.body.resolved.scheduling_enabled, false);
  assert.equal(bothDisabled.body.resolved.effective_default_model_id, null);
  assert.equal(bothDisabled.body.resolved.effective_fallback_model_id, null);

  // Restore for the deletion tests.
  await owner("PUT", `/api/admin/console/ai/models/${deepseekId}`, { enabled: true });
  await owner("PUT", `/api/admin/console/ai/models/${glmId}`, { enabled: true });

  const auditRes = await owner("GET", "/api/admin/console/audit?limit=100");
  const actions = auditRes.body.entries.map((e) => e.action);
  assert.ok(actions.includes("ai_default_model_changed"));
  assert.ok(actions.includes("ai_fallback_model_changed"));
  assert.ok(actions.includes("ai_global_enabled"));
  assert.ok(actions.includes("ai_settings_updated"));
});

test("Deleting an in-use provider is blocked; clean provider can be deleted", async () => {
  const id = globalThis.__phase2ProviderId;
  const blocked = await owner("DELETE", `/api/admin/console/ai/providers/${id}`);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.error, "provider_in_use");

  // Clear dependencies in order.
  assert.equal((await owner("PUT", "/api/admin/console/ai/settings", {
    default_model_id: null,
    fallback_model_id: null,
    chat_enabled: false,
  })).status, 200);
  assert.equal((await owner("DELETE", `/api/admin/console/ai/models/${globalThis.__deepseekId}`)).status, 200);
  assert.equal((await owner("DELETE", `/api/admin/console/ai/models/${globalThis.__glmId}`)).status, 200);
  assert.equal((await owner("DELETE", `/api/admin/console/ai/providers/${id}/secret`)).status, 200);
  assert.equal((await owner("PUT", `/api/admin/console/ai/providers/${id}`, { enabled: false })).status, 200);
  assert.equal((await owner("DELETE", `/api/admin/console/ai/providers/${id}`)).status, 200);

  const fresh = await owner("POST", "/api/admin/console/ai/providers", {
    name: "temp-provider",
    protocol: "anthropic-compatible",
    base_url: upstreamUrl,
  });
  assert.equal(fresh.status, 201);
  const deleted = await owner("DELETE", `/api/admin/console/ai/providers/${fresh.body.provider.id}`);
  assert.equal(deleted.status, 200);
  assert.equal(deleted.body.deleted, true);

  const auditRes = await owner("GET", "/api/admin/console/audit?limit=100");
  const actions = auditRes.body.entries.map((e) => e.action);
  assert.ok(actions.includes("ai_provider_created"));
  assert.ok(actions.includes("ai_provider_updated"));
  assert.ok(actions.includes("ai_provider_deleted"));
  assert.ok(actions.includes("ai_global_disabled"));
});

test("Impersonation sessions cannot execute Owner-only AI operations", async () => {
  const read = await api("GET", "/api/admin/console/ai/providers", {
    session: ownerToken,
    impersonation: true,
  });
  assert.equal(read.status, 403);

  const write = await api("POST", "/api/admin/console/ai/providers", {
    session: ownerToken,
    csrf: IMP_CSRF,
    impersonation: true,
    body: { name: "imp-provider", protocol: "openai-compatible", base_url: upstreamUrl },
  });
  assert.equal(write.status, 403);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_providers WHERE name = 'imp-provider'").get().n,
    0
  );
});

test("Logs, statistics and health support filters and never expose secrets or tokens", async () => {
  db.prepare(
    `INSERT INTO users (email, password_hash, display_name, status, email_verified_at)
     VALUES ('phase2-user@example.test', 'scrypt$test$hash', 'Phase2 User', 'active', datetime('now'))`
  ).run();
  const insertLog = db.prepare(
    `INSERT INTO ai_request_logs
       (user_id, provider_id, model_id, protocol, status, http_status,
        error_code, error_category, prompt_tokens, completion_tokens,
        total_tokens, latency_ms, created_at)
     VALUES (1, NULL, NULL, 'openai-compatible', ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  insertLog.run("success", 200, null, "none", 100, 50, 150, 220, "2026-12-30 10:01:00");
  insertLog.run("failed", 401, "invalid_api_key", "auth", 20, 0, 20, 90, "2026-12-30 10:02:00");
  insertLog.run("timeout", 504, "upstream_timeout", "timeout", 30, 0, 30, 30000, "2026-12-30 10:03:00");
  db.prepare(
    `INSERT INTO ai_usage_events
       (user_id, event_type, quota_day, prompt_tokens, completion_tokens,
        total_tokens, estimated_cost_micros, created_at)
     VALUES (1, 'completion', '2026-12-30', 100, 50, 150, 42, '2026-12-30 10:01:00')`
  ).run();

  const logs = await owner("GET", "/api/admin/console/ai/logs?status=failed&page=1&page_size=1");
  assert.equal(logs.status, 200);
  assert.equal(logs.body.pagination.total, 1);
  assert.equal(logs.body.logs.length, 1);
  assert.equal(logs.body.logs[0].error_category, "auth");
  for (const log of logs.body.logs) {
    assert.ok(!("api_key" in log), "logs must never expose an api_key field");
    assert.ok(!("apiKey" in log), "logs must never expose an apiKey field");
  }
  for (const forbidden of ["authorization", "csrf", "session", "ciphertext", SECRET_1]) {
    assert.ok(!logs.text.toLowerCase().includes(forbidden), `logs leaked ${forbidden}`);
  }

  const range = await owner("GET", "/api/admin/console/ai/logs?from=2026-12-30&to=2026-12-30 10:02:59");
  assert.equal(range.body.pagination.total, 2);

  const stats = await owner("GET", "/api/admin/console/ai/statistics");
  assert.equal(stats.status, 200);
  assert.equal(stats.body.summary.total_requests, 3);
  assert.equal(stats.body.summary.success_count, 1);
  assert.equal(stats.body.summary.failed_count, 1);
  assert.equal(stats.body.summary.timeout_count, 1);
  assert.equal(stats.body.summary.total_tokens, 200);
  assert.equal(stats.body.summary.active_users, 1);
  assert.equal(stats.body.by_error_category.length, 3);
  assert.equal(stats.body.by_day.length, 1);
  assert.ok(!stats.text.includes(SECRET_1));

  const health = await owner("GET", "/api/admin/console/ai/health");
  assert.equal(health.status, 200);
  assert.equal(health.body.encryption_configured, true);
  assert.equal(health.body.status, "disabled");
  assert.ok(!health.text.includes(SECRET_1));
});
