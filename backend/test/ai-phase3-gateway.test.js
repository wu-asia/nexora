/**
 * Nexora AI Phase 3 — Gateway / Routing Engine / Adapter integration tests.
 *
 * Uses an isolated temporary SQLite database and a local mock upstream via the
 * non-production AI_ALLOW_INSECURE_PROVIDER_HTTP opt-in. No real external API
 * call, no plaintext key in logs, no production database touch.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase3-"));
process.env.DB_PATH = path.join(tmpDir, "ai.db");
process.env.IP_SALT = "phase3-ip-salt-value-long-enough";
process.env.FORM_SECRET = "phase3-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "p".repeat(64);
process.env.AI_PROVIDER_ALLOWED_HOSTS = "127.0.0.1";
process.env.AI_ALLOW_INSECURE_PROVIDER_HTTP = "true";
process.env.AI_CONFIG_CACHE_TTL_MS = "30000";
process.env.AI_GATEWAY_MAX_RETRIES = "1";
process.env.AI_GATEWAY_TOTAL_TIMEOUT_MS = "8000";
process.env.AI_GATEWAY_CIRCUIT_FAILURE_THRESHOLD = "2";
process.env.AI_GATEWAY_CIRCUIT_COOLDOWN_MS = "1000";
process.env.LOG_LEVEL = "error";

const { getDb, closeDb } = await import("../src/database/index.js");
const { config } = await import("../src/config/index.js");
const repo = await import("../src/repositories/aiAdmin.js");
const gatewayRepo = await import("../src/repositories/aiGateway.js");
const { encryptApiKey } = await import("../src/utils/aiKeyEncryption.js");
const { completeChat, getGatewayDiagnostics } = await import("../src/ai/gateway.js");
const { AIError, AI_ERROR_CODES } = await import("../src/ai/errors.js");
const { getAdapter } = await import("../src/ai/adapters/index.js");
const { getAiConfigCacheStats } = await import("../src/ai/configCache.js");
const { resetCircuitBreakers, getCircuitStates } = await import("../src/ai/providerManager.js");

const db = getDb();
const SECRET = "sk-njfu-mock-SECRET-9876";
const MESSAGES = [
  { role: "system", content: "You are a concise assistant." },
  { role: "user", content: "Hello" },
  { role: "assistant", content: "Hi!" },
  { role: "user", content: "Summarize this." },
];

let upstream;
let upstreamUrl;
let scenario = { mode: "ok" };
let requestLog = [];

function setScenario(next) {
  scenario = next;
  requestLog = [];
}

function sendJson(res, status, payload, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(payload));
}

function handleCompletion(req, res, body) {
  const mode = typeof scenario === "function" ? scenario(body, req) : scenario.mode;
  if (mode === "timeout") {
    // Longer than the provider timeout (2000ms) so aiUrlGuard aborts the call.
    setTimeout(() => {
      if (!res.destroyed) res.end("{}");
    }, 3000);
    return;
  }
  if (mode === "401") {
    return sendJson(res, 401, { error: { code: "invalid_api_key", message: "bad key" } });
  }
  if (mode === "403") {
    return sendJson(res, 403, { error: { code: "forbidden", message: "denied" } });
  }
  if (mode === "429_recoverable") {
    return sendJson(res, 429, { error: { code: "rate_limit_exceeded" } }, { "Retry-After": "5" });
  }
  if (mode === "429_hard") {
    return sendJson(res, 429, { error: { code: "too_many_requests" } });
  }
  if (mode === "500") {
    return sendJson(res, 500, { error: { code: "internal_server_error", message: "db stack trace" } });
  }
  if (mode === "503") {
    return sendJson(res, 503, { error: { code: "provider_overloaded" } });
  }
  if (mode === "model_unavailable") {
    return sendJson(res, 404, { error: { code: "model_not_found" } });
  }
  if (mode === "quota") {
    return sendJson(res, 402, { error: { code: "insufficient_quota" } });
  }
  if (mode === "content_policy") {
    return sendJson(res, 400, { error: { code: "content_policy_rejected" } });
  }
  if (mode === "invalid_json") {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end("{not-json");
  }
  if (mode === "bad_format") {
    return sendJson(res, 200, { id: "chatcmpl-1", choices: [] });
  }
  if (mode === "missing_content") {
    return sendJson(res, 200, { id: "chatcmpl-1", choices: [{ message: {}, finish_reason: "stop" }] });
  }
  return sendJson(res, 200, {
    id: "chatcmpl-mock",
    object: "chat.completion",
    model: body.model,
    choices: [{ index: 0, message: { role: "assistant", content: `reply from ${body.model}` }, finish_reason: "stop" }],
    usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 },
  });
}

test.before(async () => {
  upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body = null;
      try {
        body = JSON.parse(raw);
      } catch {
        /* GET /models has no body */
      }
      requestLog.push({
        url: req.url,
        method: req.method,
        body,
        headers: req.headers,
      });
      if (req.url === "/v1/models") {
        if (typeof scenario === "object" && scenario.modelsStatus === 401) {
          return sendJson(res, 401, { error: "invalid_api_key" });
        }
        return sendJson(res, 200, {
          data: [{ id: "deepseek-flash" }, { id: "glm-5.3" }],
        });
      }
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        return handleCompletion(req, res, body);
      }
      return sendJson(res, 404, { error: "not_found" });
    });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  upstreamUrl = `http://127.0.0.1:${upstream.address().port}/v1`;

  db.prepare(
    `INSERT INTO users (email, password_hash, display_name, status)
     VALUES ('gateway-user@example.test', 'scrypt$test$hash', 'Gateway User', 'active')`
  ).run();
});

test.beforeEach(() => {
  resetCircuitBreakers();
  clearCalls();
  setScenario({ mode: "ok" });
});

test.after(async () => {
  closeDb();
  if (upstream) await new Promise((resolve) => upstream.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// --- Fixture helpers -------------------------------------------------------

function seedProviderAndModels({ providerEnabled = true, modelEnabled = true } = {}) {
  let provider = repo.findProviderByName("njfu-ai-hub");
  if (!provider) {
    provider = repo.insertProvider({
      name: "njfu-ai-hub",
      display_name: "NJFU AI Hub",
      provider_type: "njfu-ai-hub",
      protocol: "openai-compatible",
      base_url: upstreamUrl,
      enabled: providerEnabled,
      timeout_ms: 2000,
    });
    const encrypted = encryptApiKey(SECRET);
    repo.insertSecret({
      provider_id: provider.id,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      auth_tag: encrypted.authTag,
      algorithm: encrypted.algorithm,
      key_version: encrypted.keyVersion,
      key_hint: "***9876",
    });
    repo.insertModel({
      provider_id: provider.id,
      model_id: "deepseek-flash",
      display_name: "DeepSeek Flash",
      enabled: modelEnabled,
    });
    repo.insertModel({
      provider_id: provider.id,
      model_id: "glm-5.3",
      display_name: "GLM 5.3",
      enabled: modelEnabled,
    });
  }
  repo.updateProvider(provider.id, {
    enabled: providerEnabled ? 1 : 0,
    status: providerEnabled ? "active" : "inactive",
  });
  const primary = repo.findModelByProviderAndId(provider.id, "deepseek-flash");
  const fallback = repo.findModelByProviderAndId(provider.id, "glm-5.3");
  repo.updateModel(primary.id, { enabled: modelEnabled ? 1 : 0 });
  repo.updateModel(fallback.id, { enabled: modelEnabled ? 1 : 0 });
  repo.upsertDefaultPolicy({
    primary_model_id: primary.id,
    fallback_model_id: fallback.id,
    enabled: true,
    timeout_ms: 3000,
    max_retries: 1,
  });
  repo.upsertSetting({ key: "chat_enabled", value: true, value_type: "boolean" });
  repo.upsertSetting({ key: "daily_requests_per_user", value: 20, value_type: "integer" });
  return { provider, primary, fallback };
}

async function callGateway(overrides = {}) {
  return completeChat({
    userId: 1,
    messages: MESSAGES,
    max_output_tokens: 256,
    requestId: `req-${Math.random().toString(36).slice(2)}`,
    ...overrides,
  });
}

async function expectAIError(promise, code, extra = {}) {
  try {
    await promise;
    assert.fail(`Expected AIError ${code}`);
  } catch (error) {
    assert.ok(error instanceof AIError, `Expected AIError, got ${error}`);
    assert.equal(error.code, code);
    assert.equal(error.toPublicJSON().code, code);
    assert.ok(AI_ERROR_CODES.includes(code));
    for (const [key, value] of Object.entries(extra)) {
      assert.equal(error[key], value, `${key} mismatch`);
    }
    return error;
  }
}

function clearCalls() {
  db.prepare("DELETE FROM ai_request_logs").run();
  db.prepare("DELETE FROM ai_usage_events").run();
}

// --- Tests -----------------------------------------------------------------

test("01 unified error taxonomy has all required codes and hides upstream details", () => {
  assert.deepEqual([...AI_ERROR_CODES].sort(), [
    "AI_INTERNAL_ERROR",
    "AI_INVALID_REQUEST",
    "AI_MODEL_UNAVAILABLE",
    "AI_PROVIDER_AUTH_ERROR",
    "AI_PROVIDER_UNAVAILABLE",
    "AI_QUOTA_EXCEEDED",
    "AI_RATE_LIMITED",
    "AI_REQUEST_TIMEOUT",
  ]);
  const err = new AIError("AI_PROVIDER_AUTH_ERROR", { detail: `leak ${SECRET}` });
  const pub = JSON.stringify(err.toPublicJSON());
  assert.ok(!pub.includes(SECRET));
  assert.ok(!pub.includes("leak"));
});

test("02 happy path: conservative payload, multi-turn context, usage, telemetry and idempotency", async () => {
  const { primary } = seedProviderAndModels();
  clearCalls();
  setScenario({ mode: "ok" });

  const response = await callGateway({ requestId: "req-happy-1" });
  assert.equal(response.ok, true);
  assert.equal(response.content, "reply from deepseek-flash");
  assert.equal(response.model.id, primary.id);
  assert.equal(response.model.is_fallback, false);
  assert.deepEqual(response.usage, { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 });
  assert.equal(response.attempts.length, 1);
  assert.equal(response.latency_ms >= 0, true);

  const completionCall = requestLog.find((r) => r.url === "/v1/chat/completions");
  assert.ok(completionCall);
  assert.deepEqual(Object.keys(completionCall.body).sort(), ["max_tokens", "messages", "model"]);
  assert.equal(completionCall.body.max_tokens, 256);
  assert.equal(completionCall.body.messages.length, 4);
  assert.deepEqual(completionCall.body.messages[0], MESSAGES[0]);
  assert.equal(completionCall.headers.authorization, `Bearer ${SECRET}`);
  assert.equal(completionCall.headers["idempotency-key"], "req-happy-1");
  assert.equal(completionCall.headers["x-request-id"], "req-happy-1");
  assert.equal(completionCall.body.stream, undefined);
  assert.equal(completionCall.body.temperature, undefined);

  const logs = db.prepare("SELECT * FROM ai_request_logs WHERE request_id = 'req-happy-1'").all();
  assert.equal(logs.length, 1);
  assert.equal(logs[0].status, "success");
  assert.equal(logs[0].total_tokens, 30);
  const usage = db.prepare("SELECT * FROM ai_usage_events WHERE request_id = 'req-happy-1'").all();
  assert.equal(usage.length, 1);
  assert.equal(usage[0].total_tokens, 30);
});

test("03 timeout on default model fails over to fallback and records ambiguous outcome", async () => {
  seedProviderAndModels();
  clearCalls();
  let primaryTimedOut = false;
  setScenario((body) => {
    if (body.model === "deepseek-flash" && !primaryTimedOut) {
      primaryTimedOut = true;
      return "timeout";
    }
    return "ok";
  });

  const response = await callGateway({ requestId: "req-timeout-fallback" });
  assert.equal(response.content, "reply from glm-5.3");
  assert.equal(response.model.model_id, "glm-5.3");
  assert.equal(response.model.is_fallback, true);
  assert.equal(response.attempts.length, 2);
  assert.equal(response.attempts[0].error_code, "AI_REQUEST_TIMEOUT");
  assert.equal(response.attempts[0].ambiguous_outcome, true);
  assert.equal(response.attempts[1].status, "success");
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_usage_events WHERE request_id = 'req-timeout-fallback'").get().n,
    1
  );
});

test("04 401 does not fail over and never leaks the upstream error or key", async () => {
  seedProviderAndModels();
  clearCalls();
  setScenario({ mode: "401" });
  const error = await expectAIError(callGateway(), "AI_PROVIDER_AUTH_ERROR", { retryable: false });
  assert.equal(error.attempts.length, 1);
  assert.equal(error.toPublicJSON().message.includes("bad key"), false);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_request_logs").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_usage_events").get().n, 1);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_request_logs WHERE error_code LIKE '%SECRET%'").get().n, 0);
});

test("05 explicitly recoverable 429 (Retry-After) fails over; non-recoverable 429 does not", async () => {
  seedProviderAndModels();
  clearCalls();
  setScenario((body) => (body.model === "deepseek-flash" ? "429_recoverable" : "ok"));
  const response = await callGateway({ requestId: "req-429-recoverable" });
  assert.equal(response.model.model_id, "glm-5.3");
  assert.equal(response.attempts[0].error_code, "AI_RATE_LIMITED");
  assert.equal(response.attempts[0].ambiguous_outcome, false);

  clearCalls();
  resetCircuitBreakers();
  setScenario({ mode: "429_hard" });
  const error = await expectAIError(callGateway(), "AI_RATE_LIMITED", { retryable: false });
  assert.equal(error.attempts.length, 1);
});

test("06 unexpected 500 is not in the failover allowlist", async () => {
  seedProviderAndModels();
  clearCalls();
  setScenario({ mode: "500" });
  const error = await expectAIError(callGateway(), "AI_PROVIDER_UNAVAILABLE", { retryable: false });
  assert.equal(error.attempts.length, 1);
  assert.equal(error.toPublicJSON().message.includes("db stack trace"), false);
});

test("07 503 on default model fails over to fallback", async () => {
  seedProviderAndModels();
  clearCalls();
  setScenario((body) => (body.model === "deepseek-flash" ? "503" : "ok"));
  const response = await callGateway({ requestId: "req-503-fallback" });
  assert.equal(response.content, "reply from glm-5.3");
  assert.equal(response.attempts.length, 2);
  assert.equal(response.attempts[0].http_status, 503);
});

test("08 invalid JSON and malformed response formats are unified AI_INTERNAL_ERROR", async () => {
  seedProviderAndModels();
  for (const mode of ["invalid_json", "bad_format", "missing_content"]) {
    clearCalls();
    resetCircuitBreakers();
    setScenario({ mode });
    const error = await expectAIError(callGateway(), "AI_INTERNAL_ERROR", { retryable: false });
    assert.equal(error.attempts.length, 1);
    assert.equal(error.attempts[0].error_category, "internal");
  }
});

test("09 default and fallback both fail: two attempts logged, one usage event", async () => {
  seedProviderAndModels();
  clearCalls();
  setScenario({ mode: "503" });
  const error = await expectAIError(callGateway({ requestId: "req-both-fail" }), "AI_PROVIDER_UNAVAILABLE");
  assert.equal(error.attempts.length, 2);
  assert.equal(error.attempts[0].error_code, "AI_PROVIDER_UNAVAILABLE");
  assert.equal(error.attempts[1].error_code, "AI_PROVIDER_UNAVAILABLE");
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_request_logs WHERE request_id = 'req-both-fail'").get().n,
    2
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_usage_events WHERE request_id = 'req-both-fail'").get().n,
    1
  );
});

test("10 provider disabled blocks all scheduling with zero upstream calls", async () => {
  seedProviderAndModels({ providerEnabled: false });
  clearCalls();
  setScenario({ mode: "ok" });
  await expectAIError(callGateway(), "AI_MODEL_UNAVAILABLE", { retryable: false });
  assert.equal(requestLog.length, 0);
  repo.updateProvider(1, { enabled: 1, status: "active" });
});

test("11 model disabled immediately removes it from scheduling via cache invalidation", async () => {
  seedProviderAndModels();
  clearCalls();
  setScenario({ mode: "ok" });
  const beforeGeneration = getAiConfigCacheStats().generation;
  repo.updateModel(1, { enabled: 0 });
  assert.ok(getAiConfigCacheStats().generation > beforeGeneration);
  const response = await callGateway({ requestId: "req-disabled-primary" });
  assert.equal(response.model.model_id, "glm-5.3");
  assert.equal(response.attempts.length, 1);
  assert.equal(requestLog.length, 1);
  assert.equal(requestLog[0].body.model, "glm-5.3");
  repo.updateModel(1, { enabled: 1 });
});

test("12 all models disabled blocks scheduling", async () => {
  seedProviderAndModels({ modelEnabled: false });
  clearCalls();
  setScenario({ mode: "ok" });
  await expectAIError(callGateway(), "AI_MODEL_UNAVAILABLE", { retryable: false });
  assert.equal(requestLog.length, 0);
  repo.updateModel(1, { enabled: 1 });
  repo.updateModel(2, { enabled: 1 });
});

test("13 quota exhaustion and content policy rejection never fail over", async () => {
  seedProviderAndModels();
  clearCalls();
  setScenario({ mode: "quota" });
  const quotaError = await expectAIError(callGateway(), "AI_QUOTA_EXCEEDED", { retryable: false });
  assert.equal(quotaError.attempts.length, 1);

  clearCalls();
  resetCircuitBreakers();
  setScenario({ mode: "content_policy" });
  const policyError = await expectAIError(callGateway(), "AI_INVALID_REQUEST", { retryable: false });
  assert.equal(policyError.attempts.length, 1);
});

test("14 circuit breaker opens after threshold, blocks calls, and recovers via probe", async () => {
  seedProviderAndModels();
  clearCalls();
  resetCircuitBreakers();
  setScenario({ mode: "503" });
  await expectAIError(callGateway(), "AI_PROVIDER_UNAVAILABLE");
  assert.equal(getCircuitStates()[1].state, "open");
  const callsWhenOpen = requestLog.length;

  // Circuit open: gateway rejects before any outbound request.
  await expectAIError(callGateway(), "AI_PROVIDER_UNAVAILABLE");
  assert.equal(requestLog.length, callsWhenOpen);

  // Cooldown expires: half-open recovery probe hits /models, succeeds, closes.
  await new Promise((resolve) => setTimeout(resolve, config.aiGatewayCircuitCooldownMs + 100));
  setScenario({ mode: "ok" });
  const response = await callGateway({ requestId: "req-after-probe" });
  assert.equal(response.ok, true);
  assert.equal(getCircuitStates()[1].state, "closed");
  assert.ok(requestLog.some((r) => r.url === "/v1/models"));
});

test("15 user quota is enforced and adapter whitelist / Anthropic stub are respected", async () => {
  seedProviderAndModels();
  clearCalls();
  resetCircuitBreakers();
  setScenario({ mode: "ok" });
  repo.upsertSetting({ key: "daily_requests_per_user", value: 1, value_type: "integer" });
  const ok = await callGateway({ requestId: "req-quota-1" });
  assert.equal(ok.ok, true);
  await expectAIError(callGateway({ requestId: "req-quota-2" }), "AI_QUOTA_EXCEEDED", { retryable: false });
  repo.upsertSetting({ key: "daily_requests_per_user", value: 20, value_type: "integer" });

  const adapter = getAdapter("openai-compatible");
  const payload = adapter.buildPayload({
    model: { model_id: "deepseek-flash" },
    messages: MESSAGES,
    maxOutputTokens: 128,
  });
  assert.deepEqual(Object.keys(payload).sort(), ["max_tokens", "messages", "model"]);
  const anthropic = getAdapter("anthropic-compatible");
  await assert.rejects(() => anthropic.complete({}), (error) => {
    assert.ok(error instanceof AIError);
    assert.equal(error.code, "AI_INTERNAL_ERROR");
    return true;
  });
});

test("16 request_id duplicate-billing unique index and gateway diagnostics", async () => {
  seedProviderAndModels();
  clearCalls();
  setScenario({ mode: "ok" });
  await callGateway({ requestId: "req-dedupe-1" });
  const inserted = gatewayRepo.insertUsageEvent({
    request_id: "req-dedupe-1",
    user_id: 1,
    quota_day: new Date().toISOString().slice(0, 10),
    total_tokens: 999,
  });
  assert.equal(inserted, false);
  assert.equal(
    db.prepare("SELECT SUM(total_tokens) AS n FROM ai_usage_events WHERE request_id = 'req-dedupe-1'").get().n,
    30
  );
  const diag = getGatewayDiagnostics();
  assert.equal(diag.chat_enabled, true);
  assert.equal(diag.scheduling_enabled, true);
  assert.ok(diag.cache.generation > 0);
  assert.ok(!JSON.stringify(diag).includes(SECRET));
});
