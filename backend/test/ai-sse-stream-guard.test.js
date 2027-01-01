/**
 * Phase 16 — streaming capability guard tests.
 *
 * Verifies the two explicit switches without any network activity:
 *   1. adapter.streamComplete refuses to assemble stream:true unless "stream"
 *      is whitelisted in AI_OPENAI_ALLOWED_PARAMS (the Phase 15 finding: the
 *      whitelist is a capability switch, not a passive filter).
 *   2. gateway.completeChatStream refuses when AI_CHAT_STREAM_ENABLED=false.
 *
 * This file runs in its own node --test process, so the environment (both
 * switches OFF) cannot leak into the integration suite.
 *
 * Run: node --test test/ai-sse-stream-guard.test.js
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-sse-guard-"));
process.env.DB_PATH = path.join(tmpDir, "ai.db");
process.env.IP_SALT = "sse-guard-ip-salt-value-long-enough";
process.env.FORM_SECRET = "sse-guard-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "g".repeat(64);
process.env.AI_CONFIG_CACHE_TTL_MS = "30000";
process.env.AI_OPENAI_ALLOWED_PARAMS = "model,messages,max_tokens"; // NO stream
process.env.AI_CHAT_STREAM_ENABLED = "false";
process.env.LOG_LEVEL = "error";

const { config } = await import("../src/config/index.js");
const adapterModule = await import("../src/ai/adapters/openaiCompatible.js");
const gateway = await import("../src/ai/gateway.js");

test("config confirms both switches are off in this environment", () => {
  assert.equal(config.aiChatStreamEnabled, false);
  assert.equal(config.aiOpenAiAllowedParams.includes("stream"), false);
});

test("streamComplete refuses before any network activity when stream is not whitelisted", async () => {
  await assert.rejects(
    () =>
      adapterModule.openAiCompatibleAdapter.streamComplete({
        prepared: { provider: { base_url: "http://127.0.0.1:1/v1" }, headers: {}, networkOptions: {} },
        model: { model_id: "deepseek-flash" },
        messages: [{ role: "user", content: "hi" }],
        requestId: "guard-test",
      }),
    (error) => error.code === "AI_INTERNAL_ERROR" && error.detail === "streaming_not_allowed_by_whitelist"
  );
});

test("completeChatStream refuses when the chat streaming flag is disabled", async () => {
  await assert.rejects(
    () => gateway.completeChatStream({ messages: [{ role: "user", content: "hi" }] }),
    (error) => error.code === "AI_INVALID_REQUEST" && error.detail === "streaming_disabled"
  );
});
