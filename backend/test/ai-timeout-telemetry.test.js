/**
 * Nexora AI Phase 11 — timeout tuning and failure-telemetry tests.
 *
 * Regression coverage for the 2026-12-31 production incident (request
 * 06e92a79): the first real NJFU /chat/completions call was killed by the
 * 30s provider timeout, and the failure telemetry recorded no HTTP status
 * and a NULL latency that the Dashboard rendered as "0 ms".
 *
 * Uses an isolated temporary SQLite database and a local mock upstream via
 * the non-production AI_ALLOW_INSECURE_PROVIDER_HTTP opt-in. No real external
 * API call, no production database touch.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase11-"));
process.env.DB_PATH = path.join(tmpDir, "ai.db");
process.env.IP_SALT = "phase11-ip-salt-value-long-enough";
process.env.FORM_SECRET = "phase11-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "r".repeat(64);
process.env.AI_PROVIDER_ALLOWED_HOSTS = "127.0.0.1";
process.env.AI_ALLOW_INSECURE_PROVIDER_HTTP = "true";
process.env.AI_CONFIG_CACHE_TTL_MS = "30000";
process.env.AI_GATEWAY_MAX_RETRIES = "1";
process.env.AI_GATEWAY_TOTAL_TIMEOUT_MS = "8000";
process.env.AI_GATEWAY_CIRCUIT_FAILURE_THRESHOLD = "20";
process.env.AI_GATEWAY_CIRCUIT_COOLDOWN_MS = "1000";
process.env.LOG_LEVEL = "error";

const { getDb, closeDb } = await import("../src/database/index.js");
const repo = await import("../src/repositories/aiAdmin.js");
const chatRepo = await import("../src/repositories/aiChat.js");
const { encryptApiKey } = await import("../src/utils/aiKeyEncryption.js");
const { completeChat } = await import("../src/ai/gateway.js");
const { chat } = await import("../src/services/aiChat.js");
const { AIError } = await import("../src/ai/errors.js");
const { resetCircuitBreakers } = await import("../src/ai/providerManager.js");
const { resetChatConcurrency } = await import("../src/ai/chatConcurrency.js");
const { invalidateAiConfigCache } = await import("../src/ai/configCache.js");

const db = getDb();
const SECRET = "sk-njfu-mock-SECRET-1111";
const MESSAGES = [
  { role: "system", content: "You are a concise assistant." },
  { role: "user", content: "Hello" },
];

let upstream;
let upstreamUrl;
let scenario = { mode: "ok" };
let completionPosts = 0;

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function handleCompletion(req, res, body) {
  completionPosts += 1;
  const mode = typeof scenario === "function" ? scenario(body, req) : scenario.mode;
  if (mode === "timeout") {
    // Longer than the provider timeout (500ms) so aiUrlGuard aborts the call.
    setTimeout(() => {
      if (!res.destroyed) res.end("{}");
    }, 3000);
    return;
  }
  if (mode === "delay") {
    setTimeout(() => {
      if (!res.destroyed) sendJson(res, 200, completionBody(body));
    }, scenario.delayMs ?? 150);
    return;
  }
  return sendJson(res, 200, completionBody(body));
}

function completionBody(body) {
  return {
    id: "chatcmpl-mock",
    object: "chat.completion",
    model: body.model,
    choices: [
      { index: 0, message: { role: "assistant", content: `reply from ${body.model}` }, finish_reason: "stop" },
    ],
    usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 },
  };
}

test.before(async () => {
  upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      let body = null;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        /* GET /models has no body */
      }
      if (req.url === "/v1/models") {
        return sendJson(res, 200, { data: [{ id: "deepseek-flash" }] });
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
     VALUES ('phase11-user@example.test', 'scrypt$test$hash', 'Phase11 User', 'active')`
  ).run();
});

test.after(async () => {
  closeDb();
  if (upstream) await new Promise((resolve) => upstream.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// --- Fixture helpers -------------------------------------------------------

let seededProviderId = null;

function seedProvider() {
  if (seededProviderId) return seededProviderId;
  const provider = repo.insertProvider({
    name: "njfu-phase11",
    display_name: "NJFU Phase11",
    provider_type: "njfu-ai-hub",
    protocol: "openai-compatible",
    base_url: upstreamUrl,
    enabled: true,
    timeout_ms: 1000,
  });
  const encrypted = encryptApiKey(SECRET);
  repo.insertSecret({
    provider_id: provider.id,
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    auth_tag: encrypted.authTag,
    algorithm: encrypted.algorithm,
    key_version: encrypted.keyVersion,
    key_hint: "***1111",
  });
  const model = repo.insertModel({
    provider_id: provider.id,
    model_id: "deepseek-flash",
    display_name: "DeepSeek Flash",
    enabled: true,
  });
  // Single candidate: an ambiguous timeout must NOT be resent speculatively.
  repo.upsertDefaultPolicy({
    primary_model_id: model.id,
    fallback_model_id: null,
    enabled: true,
    timeout_ms: 3000,
    max_retries: 1,
  });
  seededProviderId = provider.id;
  return seededProviderId;
}

function enableChat() {
  repo.upsertSetting({ key: "chat_enabled", value: true, value_type: "boolean" });
  invalidateAiConfigCache();
}

function clearTelemetry() {
  db.prepare("DELETE FROM ai_request_logs").run();
  db.prepare("DELETE FROM ai_usage_events").run();
  db.prepare("DELETE FROM ai_messages").run();
  db.prepare("DELETE FROM ai_conversations").run();
  db.prepare("DELETE FROM ai_chat_quota_reservations").run();
}

function reset() {
  resetCircuitBreakers();
  resetChatConcurrency();
  clearTelemetry();
  completionPosts = 0;
  scenario = { mode: "ok" };
}

// --- Tests -----------------------------------------------------------------

test("01 migration 016 widens the seeded provider call window to 60s", () => {
  const row = db
    .prepare("SELECT value FROM ai_settings WHERE key = 'request_timeout_ms'")
    .get();
  assert.equal(row.value, "60000");
});

test("02 provider slow-but-within-timeout response succeeds with recorded latency", async () => {
  seedProvider();
  enableChat();
  reset();
  scenario = { mode: "delay", delayMs: 150 };

  const response = await completeChat({
    userId: 1,
    messages: MESSAGES,
    max_output_tokens: 256,
    requestId: "req-slow-ok",
  });
  assert.equal(response.ok, true);
  assert.equal(response.content, "reply from deepseek-flash");
  assert.ok(response.latency_ms >= 150, `expected latency >= 150ms, got ${response.latency_ms}`);

  const log = db.prepare("SELECT * FROM ai_request_logs WHERE request_id = 'req-slow-ok'").get();
  assert.equal(log.status, "success");
  assert.ok(log.latency_ms >= 150, `expected log latency >= 150ms, got ${log.latency_ms}`);
  assert.equal(log.http_status, 200);
  const usage = db.prepare("SELECT * FROM ai_usage_events WHERE request_id = 'req-slow-ok'").get();
  assert.equal(usage.event_type, "completion");
  assert.equal(usage.total_tokens, 30);
});

test("03 upstream no-response: failed attempt records real elapsed latency, stays ambiguous and is not resent", async () => {
  seedProvider();
  enableChat();
  reset();
  scenario = { mode: "timeout" };

  await assert.rejects(
    completeChat({
      userId: 1,
      messages: MESSAGES,
      max_output_tokens: 256,
      requestId: "req-timeout-1",
    }),
    (error) => {
      assert.ok(error instanceof AIError);
      assert.equal(error.code, "AI_REQUEST_TIMEOUT");
      assert.equal(error.ambiguous, true);
      assert.equal(error.attempts.length, 1);
      assert.ok(error.attempts[0].latency_ms >= 800, `expected attempt latency >= 800ms, got ${error.attempts[0].latency_ms}`);
      return true;
    }
  );

  // Exactly one upstream POST was attempted (ambiguous failure on the only
  // candidate is never resent speculatively).
  assert.equal(completionPosts, 1);

  const log = db.prepare("SELECT * FROM ai_request_logs WHERE request_id = 'req-timeout-1'").get();
  assert.equal(log.status, "timeout");
  assert.equal(log.error_code, "AI_REQUEST_TIMEOUT");
  assert.equal(log.error_category, "timeout");
  // The core telemetry fix: no more NULL latency on failures.
  assert.ok(log.latency_ms >= 800, `expected log latency >= 800ms, got ${log.latency_ms}`);
  // No HTTP response ever arrived, so http_status stays NULL (rendered "—").
  assert.equal(log.http_status, null);

  const usage = db.prepare("SELECT * FROM ai_usage_events WHERE request_id = 'req-timeout-1'").get();
  assert.equal(usage.event_type, "error");
  assert.equal(usage.total_tokens, 0);
  assert.equal(usage.estimated_cost_micros, 0);
});

test("04 service-level chat failure links the failed assistant message to its request log", async () => {
  seedProvider();
  enableChat();
  reset();
  scenario = { mode: "timeout" };

  await assert.rejects(
    chat({ user: { id: 1 }, payload: { message: "Hello there" } }),
    (error) => {
      assert.equal(error.code, "AI_REQUEST_TIMEOUT");
      assert.equal(error.status, 504);
      return true;
    }
  );

  const assistant = db
    .prepare("SELECT * FROM ai_messages WHERE role = 'assistant' ORDER BY id DESC LIMIT 1")
    .get();
  assert.equal(assistant.status, "failed");
  assert.equal(assistant.error_code, "AI_REQUEST_TIMEOUT");
  assert.equal(assistant.content, "");
  // Telemetry fix: the failed turn now points at its gateway attempt log.
  assert.ok(assistant.request_log_id != null, "failed assistant message must link request_log_id");
  const linkedLog = db
    .prepare("SELECT * FROM ai_request_logs WHERE id = ?")
    .get(assistant.request_log_id);
  assert.ok(linkedLog, "linked request log must exist");
  assert.equal(linkedLog.request_id, assistant.request_id);
  assert.equal(linkedLog.error_code, "AI_REQUEST_TIMEOUT");
  assert.ok(linkedLog.latency_ms >= 800, `expected linked log latency >= 800ms, got ${linkedLog.latency_ms}`);

  const reservation = db
    .prepare("SELECT * FROM ai_chat_quota_reservations ORDER BY id DESC LIMIT 1")
    .get();
  assert.equal(reservation.status, "failed");
  assert.equal(reservation.release_reason, "AI_REQUEST_TIMEOUT");
});

test("05 user message stays completed while the assistant turn fails", async () => {
  seedProvider();
  enableChat();
  reset();
  scenario = { mode: "timeout" };

  await assert.rejects(chat({ user: { id: 1 }, payload: { message: "Hi again" } }), () => true);

  const conversationId = db
    .prepare("SELECT MAX(id) AS id FROM ai_conversations")
    .get().id;
  const roles = db
    .prepare("SELECT role, status FROM ai_messages WHERE conversation_id = ? ORDER BY id")
    .all(conversationId);
  const userMessage = roles.find((m) => m.role === "user");
  assert.equal(userMessage.status, "completed");
  assert.equal(roles.find((m) => m.role === "assistant").status, "failed");
});

test("06 same logical requestId can never double-charge the usage ledger", async () => {
  seedProvider();
  enableChat();
  reset();
  scenario = { mode: "ok" };

  for (let i = 0; i < 2; i += 1) {
    const response = await completeChat({
      userId: 1,
      messages: MESSAGES,
      max_output_tokens: 256,
      requestId: "req-idem-1",
    });
    assert.equal(response.ok, true);
  }

  assert.equal(completionPosts, 2);
  const logs = db.prepare("SELECT * FROM ai_request_logs WHERE request_id = 'req-idem-1'").all();
  assert.equal(logs.length, 2);
  const usage = db.prepare("SELECT * FROM ai_usage_events WHERE request_id = 'req-idem-1'").all();
  assert.equal(usage.length, 1, "unique partial index must keep exactly one usage event per request");
});
