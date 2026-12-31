/**
 * Nexora AI Phase 3 — Admin API → Gateway cache invalidation integration test.
 *
 * Verifies that Owner writes through the real Admin Console HTTP API take
 * effect on the next Gateway call without a restart or waiting for TTL.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase3-cache-"));
process.env.DB_PATH = path.join(tmpDir, "ai.db");
process.env.IP_SALT = "phase3-cache-ip-salt-value-long-enough";
process.env.FORM_SECRET = "phase3-cache-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "q".repeat(64);
process.env.AI_PROVIDER_ALLOWED_HOSTS = "127.0.0.1";
process.env.AI_ALLOW_INSECURE_PROVIDER_HTTP = "true";
process.env.AI_CONFIG_CACHE_TTL_MS = "60000";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const repo = await import("../src/repositories/aiAdmin.js");
const { encryptApiKey } = await import("../src/utils/aiKeyEncryption.js");
const { completeChat } = await import("../src/ai/gateway.js");
const { getAiConfigCacheStats } = await import("../src/ai/configCache.js");

const db = getDb();
const app = createApp();
const sha256 = (v) => crypto.createHash("sha256").update(v).digest("hex");
const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
const token = "phase3-cache-owner-token";
const csrf = "phase3-cache-csrf";
const SECRET = "sk-phase3-cache-SECRET";

let server;
let baseUrl;
let upstream;
let upstreamUrl;

test.before(async () => {
  upstream = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      let body = {};
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {}
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: body.model,
          choices: [{ message: { role: "assistant", content: `from ${body.model}` } }],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        })
      );
    });
  });
  await new Promise((r) => upstream.listen(0, "127.0.0.1", r));
  upstreamUrl = `http://127.0.0.1:${upstream.address().port}/v1`;

  db.prepare(
    `INSERT INTO administrators (username, password_hash, display_name, role, email, must_change_password)
     VALUES ('phase3-owner', 'scrypt$test$hash', 'Owner', 'owner', 'phase3-owner@example.test', 0)`
  ).run();
  db.prepare(
    `INSERT INTO admin_sessions (id, admin_id, csrf_hash, expires_at, max_expires_at, last_seen_at)
     VALUES (?, 1, ?, ?, ?, datetime('now'))`
  ).run(sha256(token), sha256(csrf), future, future);
  db.prepare(
    `INSERT INTO users (email, password_hash, display_name, status)
     VALUES ('phase3-cache-user@example.test', 'scrypt$test$hash', 'User', 'active')`
  ).run();

  const provider = repo.insertProvider({
    name: "njfu-ai-hub",
    display_name: "NJFU AI Hub",
    provider_type: "njfu-ai-hub",
    protocol: "openai-compatible",
    base_url: upstreamUrl,
    enabled: true,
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
    key_hint: "***SECRET",
  });
  const primary = repo.insertModel({
    provider_id: provider.id,
    model_id: "deepseek-flash",
    display_name: "DeepSeek Flash",
    enabled: 1,
  });
  const fallback = repo.insertModel({
    provider_id: provider.id,
    model_id: "glm-5.3",
    display_name: "GLM 5.3",
    enabled: 1,
  });
  repo.upsertDefaultPolicy({
    primary_model_id: primary.id,
    fallback_model_id: fallback.id,
    enabled: true,
    timeout_ms: 3000,
    max_retries: 1,
  });
  repo.upsertSetting({ key: "chat_enabled", value: true, value_type: "boolean" });

  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((r) => server.close(r));
  closeDb();
  await new Promise((r) => upstream.close(r));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function ownerCall(method, urlPath, body) {
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers: {
      Cookie: `nexora_admin=${token}`,
      "x-csrf-token": csrf,
      "content-type": "application/json",
    },
    body: JSON.stringify(body ?? {}),
  });
  return { status: res.status, body: await res.json() };
}

test("Admin API writes immediately invalidate the Gateway config cache", async () => {
  const first = await completeChat({ userId: 1, messages: [{ role: "user", content: "hello" }] });
  assert.equal(first.model.model_id, "deepseek-flash");
  const generationBefore = getAiConfigCacheStats().generation;

  // Owner switches default model to glm-5.3 via the real Admin API.
  const switched = await ownerCall("PUT", "/api/admin/console/ai/settings", {
    default_model_id: 2,
    fallback_model_id: 1,
  });
  assert.equal(switched.status, 200);
  assert.ok(getAiConfigCacheStats().generation > generationBefore);

  const second = await completeChat({ userId: 1, messages: [{ role: "user", content: "hello" }] });
  assert.equal(second.model.model_id, "glm-5.3");

  // Owner disables global AI switch; next Gateway call fails immediately.
  const disabled = await ownerCall("PUT", "/api/admin/console/ai/settings", { chat_enabled: false });
  assert.equal(disabled.status, 200);
  await assert.rejects(
    () => completeChat({ userId: 1, messages: [{ role: "user", content: "hello" }] }),
    (error) => error.code === "AI_PROVIDER_UNAVAILABLE" && error.detail === "ai_globally_disabled"
  );
});
