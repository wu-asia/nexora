/**
 * Nexora Phase 19 — AI Admin Operations & Quota Management integration tests.
 *
 * Isolated temporary SQLite database and a local mock upstream. No real NJFU
 * API request, no production database or credential touched.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase19-"));
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

process.env.DB_PATH = path.join(tmpDir, "ai.db");
process.env.IP_SALT = "phase19-ip-salt-value-long-enough";
process.env.FORM_SECRET = "phase19-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "d".repeat(64);
process.env.AI_PROVIDER_ALLOWED_HOSTS = "127.0.0.1";
process.env.AI_ALLOW_INSECURE_PROVIDER_HTTP = "true";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb, LATEST_VERSION, inspectSchema } = await import("../src/database/index.js");
const { effectiveUserDailyQuota } = await import("../src/repositories/aiGateway.js");
const { completeChat } = await import("../src/ai/gateway.js");
const { encryptApiKey } = await import("../src/utils/aiKeyEncryption.js");

const db = getDb();
const app = createApp();
const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
const OWNER_CSRF = "owner-csrf-phase19";
const ADMIN_CSRF = "admin-csrf-phase19";
const IMP_CSRF = "imp-csrf-phase19";
const TEST_KEY = "sk-test-only-NOT-REAL-1234567890";

let server;
let baseUrl;
let upstream;
let upstreamUrl;
let upstreamCalls = 0;
let ownerToken;
let adminToken;
let impToken;
let ownerId;
let adminId;
let userId;
let providerId;
let modelId;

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
  db.prepare(
    `INSERT INTO admin_sessions
       (id, admin_id, csrf_hash, expires_at, max_expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))`
  ).run(sha256(token), adminIdValue, sha256(csrf), future, future);
}

function seedUser() {
  return Number(
    db
      .prepare(
        `INSERT INTO users (email, password_hash, display_name, status, created_at)
         VALUES (?, ?, ?, 'active', datetime('now'))`
      )
      .run("phase19-user@example.test", "scrypt$test$hash", "Phase19 User").lastInsertRowid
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
    /* keep raw text */
  }
  return { status: res.status, body: json, text };
}

const owner = (method, urlPath, body) =>
  api(method, urlPath, { session: ownerToken, csrf: OWNER_CSRF, body });
const ordinary = (method, urlPath, body) =>
  api(method, urlPath, { session: adminToken, csrf: ADMIN_CSRF, body });

function seedLog({ status, error_code = null, error_category = "none", latency_ms = null,
  prompt_tokens = 0, completion_tokens = 0, total_tokens = 0, streaming = 0,
  created_at = "2026-01-01 12:00:00", request_id = null, user_id = userId }) {
  return Number(
    db
      .prepare(
        `INSERT INTO ai_request_logs
           (request_id, user_id, provider_id, model_id, protocol, status,
            http_status, error_code, error_category, prompt_tokens,
            completion_tokens, total_tokens, latency_ms, streaming, created_at)
         VALUES (?, ?, ?, ?, 'openai-compatible', ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        request_id,
        user_id,
        providerId,
        modelId,
        status,
        error_code,
        error_category,
        prompt_tokens,
        completion_tokens,
        total_tokens,
        latency_ms,
        streaming,
        created_at
      ).lastInsertRowid
  );
}

function seedUsage({ request_id, request_log_id, total_tokens, quota_day = "2026-01-01",
  prompt_tokens = 0, completion_tokens = total_tokens, created_at = "2026-01-01 12:00:00" }) {
  db.prepare(
    `INSERT INTO ai_usage_events
       (request_id, user_id, request_log_id, provider_id, model_id, event_type,
        quota_day, prompt_tokens, completion_tokens, total_tokens, created_at)
     VALUES (?, ?, ?, ?, ?, 'completion', ?, ?, ?, ?, ?)`
  ).run(
    request_id,
    userId,
    request_log_id,
    providerId,
    modelId,
    quota_day,
    prompt_tokens,
    completion_tokens,
    total_tokens,
    created_at
  );
}

test.before(async () => {
  upstream = http.createServer((req, res) => {
    upstreamCalls += 1;
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(JSON.stringify({ data: [{ id: "deepseek-flash" }] }));
    }
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(
      JSON.stringify({
        id: "chatcmpl-phase19",
        object: "chat.completion",
        created: 1,
        model: "deepseek-flash",
        choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
      })
    );
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  upstreamUrl = `http://127.0.0.1:${upstream.address().port}/v1`;

  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  ownerId = seedAdmin({ username: "p19-owner", email: "owner@p19.test", role: "owner" });
  adminId = seedAdmin({ username: "p19-admin", email: "admin@p19.test", role: "admin" });
  userId = seedUser();
  ownerToken = crypto.randomBytes(32).toString("base64url");
  adminToken = crypto.randomBytes(32).toString("base64url");
  impToken = crypto.randomBytes(32).toString("base64url");
  seedSession(ownerToken, ownerId, OWNER_CSRF);
  seedSession(adminToken, adminId, ADMIN_CSRF);
  db.prepare(
    `INSERT INTO admin_impersonations
       (owner_admin_id, target_admin_id, owner_session_id, token_hash, csrf_hash,
        reason, read_only, expires_at, owner_snapshot, target_snapshot)
     VALUES (?, ?, ?, ?, ?, 'phase19-test', 0, ?, '{}', '{}')`
  ).run(ownerId, adminId, sha256(ownerToken), sha256(impToken), sha256(IMP_CSRF), future);

  providerId = Number(
    db
      .prepare(
        `INSERT INTO ai_providers
           (name, display_name, protocol, base_url, status, health_status, enabled, timeout_ms)
         VALUES ('p19-njfu', 'NJFU Test', 'openai-compatible', ?, 'active', 'unknown', 1, 10000)`
      )
      .run(upstreamUrl).lastInsertRowid
  );
  modelId = Number(
    db
      .prepare(
        `INSERT INTO ai_models
           (provider_id, model_id, display_name, enabled, supports_streaming)
         VALUES (?, 'deepseek-flash', 'DeepSeek Flash', 1, 1)`
      )
      .run(providerId).lastInsertRowid
  );
  const encrypted = encryptApiKey(TEST_KEY);
  db.prepare(
    `INSERT INTO ai_provider_secrets
       (provider_id, secret_version, encryption_key_version, algorithm, ciphertext,
        iv, auth_tag, key_hint, status, activated_at)
     VALUES (?, 1, ?, ?, ?, ?, ?, ?, 'active', datetime('now'))`
  ).run(providerId, encrypted.keyVersion, encrypted.algorithm, encrypted.ciphertext, encrypted.iv, encrypted.authTag, "***7890");
  db.prepare(
    `INSERT INTO ai_routing_policies
       (name, primary_model_id, enabled, max_retries, timeout_ms, allow_streaming)
     VALUES ('default', ?, 1, 0, 10000, 1)`
  ).run(modelId);
  db.prepare("INSERT OR REPLACE INTO ai_settings (key, value, value_type) VALUES ('chat_enabled', 'true', 'boolean')").run();
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => upstream.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("migration 017 applies cleanly to v17 with additive tables and indexes", () => {
  assert.equal(LATEST_VERSION, 18);
  const inspection = inspectSchema();
  assert.equal(inspection.ok, true);
  assert.equal(inspection.version, 18);
  assert.equal(inspection.integrity, "ok");
  assert.deepEqual(inspection.missing, []);
  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_ai_user_quota%'")
    .all()
    .map((r) => r.name);
  assert.ok(indexes.includes("idx_ai_user_quota_adjustments_user_created"));
  assert.ok(indexes.includes("idx_ai_user_quota_adjustments_admin_created"));
  // Re-running migration 017 SQL is idempotent.
  const sql = fs.readFileSync("src/database/migrations/017_ai_user_quota_management.sql", "utf8");
  db.exec(sql);
  assert.equal(db.pragma("user_version", { simple: true }), 18);
});

test("new AI operations endpoints enforce Owner-only, CSRF and impersonation boundaries", async () => {
  assert.equal((await api("GET", "/api/admin/console/ai/users")).status, 401);
  assert.equal((await ordinary("GET", "/api/admin/console/ai/users")).status, 403);
  assert.equal((await ordinary("GET", `/api/admin/console/ai/users/${userId}/quota`)).status, 403);
  assert.equal(
    (await ordinary("POST", `/api/admin/console/ai/users/${userId}/quota-adjustments`, {
      field: "daily_tokens_per_user",
      value: 50000,
      reason: "staff attempt",
      idempotency_key: "p19-staff-attempt-0001",
    })).status,
    403
  );
  const impersonated = await api("GET", "/api/admin/console/ai/users", {
    session: ownerToken,
    impersonation: true,
  });
  assert.equal(impersonated.status, 403);
  const badCsrf = await api("POST", `/api/admin/console/ai/users/${userId}/quota-adjustments`, {
    session: ownerToken,
    csrf: "wrong",
    body: { field: "daily_tokens_per_user", value: 50000, reason: "no csrf", idempotency_key: "p19-bad-csrf-0001" },
  });
  assert.equal(badCsrf.status, 403);
  assert.equal(badCsrf.body.error, "csrf_failed");
  assert.equal((await owner("GET", "/api/admin/console/ai/users")).status, 200);
});

test("statistics compute exact P50/P95, UTC period, trend and anomaly taxonomy", async () => {
  const ids = [100, 200, 300, 400, 1000].map((latency, index) =>
    seedLog({
      status: "success",
      latency_ms: latency,
      prompt_tokens: 10,
      completion_tokens: 5,
      total_tokens: 15,
      streaming: index % 2,
      created_at: `2026-01-0${index + 1} 12:00:00`,
      request_id: `p19-ok-${index}`,
    })
  );
  ids.forEach((logId, index) => seedUsage({ request_id: `p19-ok-${index}`, request_log_id: logId, total_tokens: 15, quota_day: `2026-01-0${index + 1}` }));
  seedLog({ status: "cancelled", error_category: "none", latency_ms: 120, created_at: "2026-01-01 12:05:00", request_id: "p19-cancel" });
  seedLog({ status: "timeout", error_code: "AI_REQUEST_TIMEOUT", error_category: "timeout", created_at: "2026-01-01 12:06:00", request_id: "p19-timeout" });
  seedLog({ status: "failed", error_code: "AI_PROVIDER_AUTH_ERROR", error_category: "auth", created_at: "2026-01-01 12:07:00", request_id: "p19-auth" });
  seedLog({ status: "failed", error_code: "AI_QUOTA_EXCEEDED", error_category: "rate_limit", created_at: "2026-01-01 12:08:00", request_id: "p19-quota" });
  seedLog({ status: "success", latency_ms: 50, created_at: "2020-01-01 12:00:00", request_id: "p19-old" });

  const res = await owner("GET", "/api/admin/console/ai/statistics?from=2026-01-01&to=2026-01-05");
  assert.equal(res.status, 200);
  const body = res.body;
  assert.equal(body.period.timezone, "UTC");
  assert.equal(body.period.from, "2026-01-01");
  assert.equal(body.period.to, "2026-01-05 23:59:59");
  assert.equal(body.summary.total_requests, 9);
  assert.equal(body.summary.success_count, 5);
  assert.equal(body.summary.timeout_count, 1);
  assert.equal(body.summary.cancelled_count, 1);
  assert.equal(body.summary.p50_latency_ms, 200);
  assert.equal(body.summary.p95_latency_ms, 1000);
  assert.equal(body.summary.measured_latency_count, 6);
  assert.equal(body.summary.total_tokens, 75);
  assert.equal(body.summary.usage_event_tokens, 75);
  assert.equal(body.summary.token_basis_consistent, true);
  assert.equal(body.trend.length, 5);
  assert.equal(body.trend[0].requests, 5);
  assert.equal(body.trend[0].success_rate, 20);
  const anomaly = Object.fromEntries(body.anomalies.map((a) => [a.key, a]));
  assert.equal(anomaly.user_cancelled.count, 1);
  assert.equal(anomaly.user_cancelled.provider_fault, false);
  assert.equal(anomaly.provider_timeout.provider_fault, true);
  assert.equal(anomaly.provider_timeout.recoverable, true);
  assert.equal(anomaly.auth_failure.recoverable, false);
  assert.equal(anomaly.no_quota.provider_fault, false);

  const preset = await owner("GET", "/api/admin/console/ai/statistics?range=24h");
  assert.equal(preset.status, 200);
  assert.equal(preset.body.period.preset, "24h");
  assert.equal(preset.body.period.timezone, "UTC");
  assert.equal(preset.body.summary.total_requests, 0);
});

test("request logs support precise filters, type labels and never leak conversation content or secrets", async () => {
  db.prepare(
    `INSERT INTO ai_conversations (id, user_id, title, public_id) VALUES (9001, ?, 'PRIVATE_CONVERSATION_TITLE', 'cnv_private_phase19')`
  ).run(userId);
  const logId = seedLog({
    status: "success",
    latency_ms: 222,
    prompt_tokens: 7,
    completion_tokens: 3,
    total_tokens: 10,
    streaming: 1,
    created_at: "2026-01-02 10:00:00",
    request_id: "p19-exact-request-id",
  });
  db.prepare("UPDATE ai_request_logs SET conversation_id = 9001 WHERE id = ?").run(logId);
  seedUsage({ request_id: "p19-exact-request-id", request_log_id: logId, total_tokens: 10, quota_day: "2026-01-02" });

  const exact = await owner("GET", "/api/admin/console/ai/logs?request_id=p19-exact-request-id");
  assert.equal(exact.status, 200);
  assert.equal(exact.body.logs.length, 1);
  assert.equal(exact.body.logs[0].request_type, "streaming");
  assert.equal(exact.body.logs[0].user_ref, `u#${userId}`);
  assert.equal(exact.body.logs[0].error_summary, null);
  assert.equal(exact.body.logs[0].request_id, "p19-exact-request-id");
  // No conversation body, key, cookie or session token can appear in the response.
  assert.equal(exact.text.includes("PRIVATE_CONVERSATION_TITLE"), false);
  assert.equal(exact.text.includes(TEST_KEY), false);
  assert.equal(exact.text.includes("nexora_admin"), false);
  assert.equal(exact.text.includes("csrf"), false);
  assert.equal(exact.text.includes("ciphertext"), false);

  const byUser = await owner("GET", `/api/admin/console/ai/logs?user_id=${userId}&streaming=true&status=success`);
  assert.equal(byUser.status, 200);
  assert.ok(byUser.body.logs.every((l) => l.streaming === 1 && l.status === "success"));
  const byProvider = await owner("GET", `/api/admin/console/ai/logs?provider_id=${providerId}`);
  assert.equal(byProvider.status, 200);
  assert.ok(byProvider.body.logs.length > 0);
});

test("provider health is derived from existing telemetry and makes no automatic API call", async () => {
  const callsBefore = upstreamCalls;
  // Seed recent telemetry inside the 7-day health window.
  for (let i = 0; i < 6; i += 1) {
    seedLog({ status: "success", latency_ms: 100 + i, created_at: "2027-01-01 10:00:00", request_id: `p19-recent-${i}` });
  }
  const res = await owner("GET", "/api/admin/console/ai/health");
  assert.equal(res.status, 200);
  const p = res.body.providers.find((entry) => entry.id === providerId);
  assert.ok(p);
  assert.equal(p.secret_configured, true);
  assert.equal(p.key_hint, "***7890");
  assert.equal(p.config_complete, true);
  assert.equal(p.state, "healthy");
  assert.equal(p.insufficient_data, false);
  assert.equal(p.last_success_at !== null, true);
  assert.equal(p.last_error_category, null);
  assert.equal(persistentIssue(p), false);
  assert.ok(res.body.health_basis.includes("no automatic API calls"));
  assert.equal(upstreamCalls, callsBefore);
});

function persistentIssue(p) {
  return p.persistent_issue;
}

test("quota adjustment records before/after, reason, operator, audit and is idempotent", async () => {
  const eventsBefore = db.prepare("SELECT COUNT(*) AS n FROM ai_usage_events").get().n;
  const auditBefore = db
    .prepare("SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'ai_user_quota_adjusted'")
    .get().n;
  const key = "p19-quota-adjustment-key-0001";
  const res = await owner("POST", `/api/admin/console/ai/users/${userId}/quota-adjustments`, {
    field: "daily_tokens_per_user",
    value: 50000,
    reason: "Owner approved temporary research allowance",
    idempotency_key: key,
  });
  assert.equal(res.status, 201);
  assert.equal(res.body.idempotent_replay, false);
  assert.equal(res.body.adjustment.before_value, 200000);
  assert.equal(res.body.adjustment.after_value, 50000);

  const replay = await owner("POST", `/api/admin/console/ai/users/${userId}/quota-adjustments`, {
    field: "daily_tokens_per_user",
    value: 50000,
    reason: "Owner approved temporary research allowance",
    idempotency_key: key,
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.idempotent_replay, true);
  assert.equal(replay.body.adjustment.id, res.body.adjustment.id);

  const conflict = await owner("POST", `/api/admin/console/ai/users/${userId}/quota-adjustments`, {
    field: "daily_tokens_per_user",
    value: 60000,
    reason: "Different value with same key",
    idempotency_key: key,
  });
  assert.equal(conflict.status, 409);

  const eventsAfter = db.prepare("SELECT COUNT(*) AS n FROM ai_usage_events").get().n;
  assert.equal(eventsAfter, eventsBefore, "quota adjustments must never fabricate usage events");
  const auditAfter = db
    .prepare("SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'ai_user_quota_adjusted'")
    .get().n;
  assert.equal(auditAfter, auditBefore + 1);
  const lastAudit = db
    .prepare("SELECT * FROM admin_audit_log WHERE action = 'ai_user_quota_adjusted' ORDER BY id DESC LIMIT 1")
    .get();
  assert.equal(lastAudit.action, "ai_user_quota_adjusted");
  assert.equal(lastAudit.admin_id, ownerId);
  assert.equal(lastAudit.outcome, "success");
  assert.equal(lastAudit.detail.includes("50000"), true);

  const detail = await owner("GET", `/api/admin/console/ai/users/${userId}/quota`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.allowance.daily_tokens_per_user, 50000);
  assert.equal(detail.body.allowance.is_overridden, true);
  assert.equal(detail.body.adjustments.length, 1);
  assert.equal(detail.body.recent_requests.length > 0, true);
  assert.equal(detail.body.usage_events.length > 0, true);
  assert.equal(detail.text.includes("PRIVATE_CONVERSATION_TITLE"), false);
  assert.equal(detail.text.includes(TEST_KEY), false);
});

test("Gateway reads the Owner-adjusted allowance for real quota enforcement", async () => {
  const res = await owner("POST", `/api/admin/console/ai/users/${userId}/quota-adjustments`, {
    field: "daily_tokens_per_user",
    value: 1000,
    reason: "Enforce a strict test allowance",
    idempotency_key: "p19-quota-adjustment-key-0002",
  });
  assert.equal(res.status, 201);
  const settings = db.prepare("SELECT key, value FROM ai_settings").all();
  const map = Object.fromEntries(settings.map((r) => [r.key, r.value]));
  assert.equal(effectiveUserDailyQuota(userId, {
    daily_tokens_per_user: Number(map.daily_tokens_per_user ?? 200000),
    daily_requests_per_user: Number(map.daily_requests_per_user ?? 20),
  }).daily_tokens_per_user, 1000);

  const today = new Date().toISOString().slice(0, 10);
  db.prepare(
    `INSERT INTO ai_usage_events
       (request_id, user_id, event_type, quota_day, total_tokens, created_at)
     VALUES ('p19-today-full', ?, 'completion', ?, 1000, datetime('now'))`
  ).run(userId, today);
  const callsBefore = upstreamCalls;
  await assert.rejects(
    completeChat({ userId, messages: [{ role: "user", content: "hello" }], requestId: "p19-quota-blocked" }),
    (error) => error.code === "AI_QUOTA_EXCEEDED"
  );
  assert.equal(upstreamCalls, callsBefore, "quota-blocked request must not reach the provider");
});
