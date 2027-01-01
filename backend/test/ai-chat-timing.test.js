/**
 * Section 12.1 — stage timing tests for the chat request chain.
 *
 * Verifies the non-secret timing telemetry surfaced to the client:
 *   prepare_ms  settings/quota/context/persist-before-upstream
 *   upstream_ms the full provider HTTP call (connect + TLS + TTFB + body)
 *   connect_ms  TCP (+TLS) connect window inside the upstream call
 *   ttfb_ms     time to first response header byte
 *   persist_ms  assistant completion + reservation settlement
 *   total_ms    wall clock of the whole turn
 *
 * Uses a local mock upstream and an isolated temp database. No real API.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-chat-timing-"));
process.env.DB_PATH = path.join(tmpDir, "ai.db");
process.env.IP_SALT = "chat-timing-ip-salt-value-long-enough";
process.env.FORM_SECRET = "chat-timing-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "r".repeat(64);
process.env.AI_PROVIDER_ALLOWED_HOSTS = "127.0.0.1";
process.env.AI_ALLOW_INSECURE_PROVIDER_HTTP = "true";
process.env.AI_CONFIG_CACHE_TTL_MS = "30000";
process.env.AI_GATEWAY_MAX_RETRIES = "0";
process.env.AI_GATEWAY_TOTAL_TIMEOUT_MS = "8000";
process.env.AI_GATEWAY_CIRCUIT_FAILURE_THRESHOLD = "20";
process.env.AI_GATEWAY_CIRCUIT_COOLDOWN_MS = "1000";
process.env.LOG_LEVEL = "error";

const { getDb, closeDb } = await import("../src/database/index.js");
const repo = await import("../src/repositories/aiAdmin.js");
const { chat } = await import("../src/services/aiChat.js");
const { safeProviderFetch } = await import("../src/utils/aiUrlGuard.js");
const { encryptApiKey } = await import("../src/utils/aiKeyEncryption.js");
const { invalidateAiConfigCache } = await import("../src/ai/configCache.js");

const db = getDb();
const SECRET = "sk-njfu-mock-SECRET-3333";
let delayMs = 120;

const upstream = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    if (req.url === "/v1/models") {
      return res.end(JSON.stringify({ data: [{ id: "deepseek-flash" }] }));
    }
    setTimeout(() => {
      if (res.destroyed) return;
      let model = "deepseek-flash";
      try {
        model = JSON.parse(Buffer.concat(chunks).toString("utf8")).model;
      } catch { /* ignore */ }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        id: "chatcmpl-timing",
        object: "chat.completion",
        model,
        choices: [{ index: 0, message: { role: "assistant", content: "timed reply" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
      }));
    }, delayMs);
  });
});

test.before(async () => {
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${upstream.address().port}/v1`;

  db.prepare(
    `INSERT INTO users (email, password_hash, display_name, status)
     VALUES ('timing-user@example.test', 'scrypt$test$hash', 'Timing User', 'active')`
  ).run();

  const provider = repo.insertProvider({
    name: "njfu-timing",
    display_name: "NJFU Timing",
    provider_type: "njfu-ai-hub",
    protocol: "openai-compatible",
    base_url: baseUrl,
    enabled: true,
    timeout_ms: 3000,
  });
  const encrypted = encryptApiKey(SECRET);
  repo.insertSecret({
    provider_id: provider.id,
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    auth_tag: encrypted.authTag,
    algorithm: encrypted.algorithm,
    key_version: encrypted.keyVersion,
    key_hint: "***3333",
  });
  const model = repo.insertModel({
    provider_id: provider.id,
    model_id: "deepseek-flash",
    display_name: "DeepSeek Flash",
    enabled: true,
  });
  repo.upsertDefaultPolicy({
    primary_model_id: model.id,
    fallback_model_id: null,
    enabled: true,
    timeout_ms: 5000,
    max_retries: 0,
  });
  repo.upsertSetting({ key: "chat_enabled", value: true, value_type: "boolean" });
  invalidateAiConfigCache();
});

test.after(async () => {
  closeDb();
  await new Promise((resolve) => upstream.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("safeProviderFetch reports connect and TTFB stage timings", async () => {
  const result = await safeProviderFetch(`${upstream.address().port === undefined ? "" : "http://127.0.0.1:" + upstream.address().port + "/v1"}/models`, {
    allowedHosts: ["127.0.0.1"],
    allowInsecure: true,
    forceIpv4: true,
    timeoutMs: 2000,
  });
  assert.equal(result.ok, true);
  assert.equal(typeof result.connectMs, "number");
  assert.ok(result.connectMs >= 0, `connectMs must be >= 0, got ${result.connectMs}`);
  assert.ok(result.ttfbMs >= result.connectMs, `ttfbMs (${result.ttfbMs}) must be >= connectMs (${result.connectMs})`);
  assert.ok(result.latencyMs >= result.ttfbMs, "total latency must include TTFB");
});

test("chat() returns distinguishable stage timings for one turn", async () => {
  const result = await chat({
    user: { id: 1 },
    payload: { message: "How fast are you?" },
  });

  assert.equal(result.ok, true);
  assert.equal(result.data.content, "timed reply");
  const timing = result.data.timing;
  assert.ok(timing, "success envelope must carry the timing block");

  assert.equal(typeof timing.prepare_ms, "number");
  assert.ok(timing.prepare_ms >= 0);
  assert.ok(timing.upstream_ms >= delayMs, `upstream_ms (${timing.upstream_ms}) must cover the ${delayMs}ms upstream delay`);
  assert.ok(timing.connect_ms >= 0);
  assert.ok(timing.ttfb_ms >= timing.connect_ms, "TTFB must follow the connect");
  assert.ok(timing.ttfb_ms <= timing.upstream_ms, "TTFB must be part of the upstream call");
  assert.ok(timing.persist_ms >= 0);
  assert.ok(
    timing.total_ms >= timing.upstream_ms + timing.persist_ms,
    `total (${timing.total_ms}) must cover upstream (${timing.upstream_ms}) + persist (${timing.persist_ms})`
  );

  // The timing block contains no sensitive material.
  const json = JSON.stringify(timing);
  assert.ok(!json.includes(SECRET));
  assert.ok(!/sk-/.test(json));
});

test("stage timings distinguish a slow upstream from backend overhead", async () => {
  delayMs = 400;
  const result = await chat({
    user: { id: 1 },
    payload: { message: "Take your time" },
  });
  const timing = result.data.timing;
  // Upstream dominates; backend preparation/persist stay small for this
  // tiny conversation, proving the stages are measured separately.
  assert.ok(timing.upstream_ms >= 400, `upstream must be >= 400ms, got ${timing.upstream_ms}`);
  assert.ok(timing.prepare_ms < timing.upstream_ms, `prepare (${timing.prepare_ms}) must be separable from upstream`);
  assert.ok(timing.persist_ms < timing.upstream_ms, `persist (${timing.persist_ms}) must be separable from upstream`);
});
