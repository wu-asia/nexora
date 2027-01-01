/**
 * Route-level SSE regression — guards the HTTP semantics of the streaming
 * endpoint over a REAL socket connection.
 *
 * Regression (2027-01-01 production finding): `req.on("close")` aborts healthy
 * streams on Node >= 15, because IncomingMessage 'close' fires when the
 * request *body* finishes parsing — not only on socket termination. The route
 * must observe `res.on("close")` with a `writableEnded` guard instead. Both
 * behaviours are pinned here over a live HTTP server (service-level tests
 * cannot catch this).
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-sse-route-"));
process.env.DB_PATH = path.join(tmpDir, "sse-route.db");
process.env.IP_SALT = "sse-route-ip-salt-value-long-enough";
process.env.FORM_SECRET = "sse-route-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "r".repeat(64);
process.env.AI_PROVIDER_ALLOWED_HOSTS = "127.0.0.1";
process.env.AI_ALLOW_INSECURE_PROVIDER_HTTP = "true";
process.env.AI_CONFIG_CACHE_TTL_MS = "30000";
process.env.AI_GATEWAY_MAX_RETRIES = "0";
process.env.AI_GATEWAY_TOTAL_TIMEOUT_MS = "15000";
process.env.AI_CHAT_RATE_LIMIT_PER_USER = "100";
process.env.AI_CHAT_RATE_LIMIT_WINDOW_SECONDS = "60";
process.env.AI_CHAT_MAX_CONCURRENT_PER_USER = "2";
process.env.RESEND_API_KEY = "re_test_key_not_a_real_secret";
process.env.RESEND_FROM_EMAIL = "Nexora <no-reply@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";
process.env.USER_CODE_SEND_RATE_LIMIT_PER_IP = "1000";
process.env.USER_CODE_VERIFY_RATE_LIMIT_PER_IP = "1000";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_IP = "1000";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_EMAIL = "1000";
process.env.AI_CHAT_STREAM_ENABLED = "true";
process.env.AI_STREAM_IDLE_TIMEOUT_MS = "8000";
process.env.AI_OPENAI_ALLOWED_PARAMS = "model,messages,max_tokens,stream";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/aiAdmin.js");
const { encryptApiKey } = await import("../src/utils/aiKeyEncryption.js");
const { invalidateAiConfigCache } = await import("../src/ai/configCache.js");

const app = createApp();
let server;
let baseUrl;
let upstream;
let upstreamCalls = 0;
/** Mode per upstream call: "ok" streams to completion; "held" keeps the stream open. */
let upstreamMode = "ok";

const chunkFrame = (delta, extra = {}) =>
  `data: ${JSON.stringify({
    id: "chatcmpl-route",
    object: "chat.completion.chunk",
    model: "deepseek-flash",
    choices: delta === undefined ? [] : [{ index: 0, delta, finish_reason: extra.finish ?? null }],
    ...(extra.usage ? { usage: extra.usage } : {}),
  })}\n\n`;

function startUpstream() {
  upstream = http.createServer((req, res) => {
    let body = [];
    req.on("data", (c) => body.push(c));
    req.on("end", () => {
      upstreamCalls += 1;
      const parsed = JSON.parse(Buffer.concat(body).toString("utf-8"));
      if (parsed.stream !== true) {
        res.writeHead(200, { "content-type": "application/json" });
        return res.end("{}");
      }
      if (upstreamMode === "ok") {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(chunkFrame({ role: "assistant", content: "" }));
        res.write(chunkFrame({ content: "streamed-" }));
        setTimeout(() => {
          if (res.destroyed) return;
          res.write(chunkFrame({ content: "answer" }));
          res.write(chunkFrame(undefined, { finish: "stop" }));
          res.write("data: [DONE]\n\n");
          res.end();
        }, 400);
      } else {
        // Held open: never writes after the first two frames.
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.write(chunkFrame({ role: "assistant", content: "" }));
        res.write(chunkFrame({ content: "partial" }));
      }
    });
  });
  return new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
}

test.before(async () => {
  await startUpstream();
  server = server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const db = getDb();
  db.prepare(
    "INSERT INTO users (email, password_hash, display_name, status, email_verified_at) VALUES (?, 'x', 'SSE Route User', 'active', datetime('now'))"
  ).run("sse-route@example.test");
  const user = db.prepare("SELECT id FROM users WHERE email = 'sse-route@example.test'").get();

  const provider = adminRepo.insertProvider({
    name: "njfu-route",
    display_name: "NJFU Route",
    provider_type: "njfu-ai-hub",
    protocol: "openai-compatible",
    base_url: `http://127.0.0.1:${upstream.address().port}/v1`,
    enabled: 1,
    timeout_ms: 10000,
  });
  const encrypted = encryptApiKey("sk-route-test-not-a-real-secret");
  adminRepo.insertSecret({
    provider_id: provider.id,
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    auth_tag: encrypted.authTag,
    algorithm: encrypted.algorithm,
    key_version: encrypted.keyVersion,
    key_hint: "***route",
  });
  const primary = adminRepo.insertModel({
    provider_id: provider.id,
    model_id: "deepseek-flash",
    display_name: "DeepSeek Flash Route",
    enabled: 1,
  });
  adminRepo.upsertDefaultPolicy({
    primary_model_id: primary.id,
    fallback_model_id: null,
    enabled: true,
    timeout_ms: 10000,
    max_retries: 0,
  });
  db.prepare(
    "INSERT OR REPLACE INTO ai_settings (key, value, value_type, updated_at) VALUES ('chat_enabled', 'true', 'boolean', datetime('now'))"
  ).run();
  invalidateAiConfigCache();

  // Session: sha256(token) primary key, sha256(csrf) hash — same as login.
  const crypto = await import("node:crypto");
  const token = crypto.randomBytes(32).toString("hex");
  const csrf = crypto.randomBytes(24).toString("hex");
  db.prepare(
    `INSERT INTO user_sessions (id, user_id, expires_at, max_expires_at, ip_hash, user_agent, csrf_hash)
     VALUES (?, ?, datetime('now','+1 hour'), datetime('now','+1 hour'), NULL, 'sse-route-test', ?)`
  ).run(crypto.createHash("sha256").update(token).digest("hex"), user.id, crypto.createHash("sha256").update(csrf).digest("hex"));
  globalThis.__routeTestAuth = { cookie: `nexora_user=${token}`, csrf };
});

test.after(async () => {
  server?.close();
  upstream?.close();
  await new Promise((r) => setTimeout(r, 120));
  closeDb();
});

function ssePost(body, { signal } = {}) {
  return fetch(`${baseUrl}/api/ai/chat/stream`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: globalThis.__routeTestAuth.cookie,
      "X-CSRF-Token": globalThis.__routeTestAuth.csrf,
    },
    body: JSON.stringify(body),
    signal,
  });
}

async function readSse(res, { stopAfterEvents } = {}) {
  const events = [];
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  const reader = res.body.getReader();
  let done = false;
  while (!done) {
    const { done: d, value } = await reader.read();
    if (d) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const type = /^event: (.+)$/m.exec(frame)?.[1] ?? "unknown";
      const dataLine = /^data: (.+)$/m.exec(frame)?.[1];
      let data = {};
      try {
        data = JSON.parse(dataLine ?? "{}");
      } catch {
        data = { raw: dataLine };
      }
      events.push({ type, data });
      if (stopAfterEvents && events.length >= stopAfterEvents) {
        await reader.cancel().catch(() => {});
        return { events, cancelled: true };
      }
    }
  }
  return { events, cancelled: false };
}

test("01 route streams to completion over a real socket (no premature cancel)", async () => {
  upstreamMode = "ok";
  upstreamCalls = 0;
  const res = await ssePost({ message: "route full stream" });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /text\/event-stream/);
  const { events, cancelled } = await readSse(res);
  assert.equal(cancelled, false, "client read must not be cut short");
  const types = events.map((e) => e.type);
  assert.deepEqual(types, ["message_start", "first_delta", "content_delta", "content_delta", "message_complete", "done"]);
  assert.equal(events[events.length - 2].data.truncated, false);
  assert.equal(upstreamCalls, 1, "exactly one upstream call");
});

test("02 real mid-stream disconnect aborts upstream and persists cancelled state", async () => {
  upstreamMode = "held";
  upstreamCalls = 0;
  const res = await ssePost({ message: "route disconnect" });
  assert.equal(res.status, 200);
  const { events, cancelled } = await readSse(res, { stopAfterEvents: 2 });
  assert.ok(cancelled, "client cancelled the read after 2 events");

  // Wait for the server to observe the disconnect and settle state.
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(events[0].type, "message_start");
  const requestId = events[0].data.request_id;
  assert.ok(requestId);

  const db = getDb();
  const message = db
    .prepare("SELECT status, error_code FROM ai_messages WHERE request_id = ? AND role = 'assistant'")
    .get(requestId);
  assert.equal(message.status, "cancelled", "assistant message must be terminal-cancelled");
  const reservation = db
    .prepare("SELECT status, release_reason FROM ai_chat_quota_reservations WHERE request_id = ?")
    .get(requestId);
  assert.equal(reservation.status, "released");
  assert.equal(reservation.release_reason, "client_cancelled");
});

test("03 upstream body 'close' (end of request) does NOT cancel a healthy stream", async () => {
  // Pinned explicitly: request body parsing completion (Node >= 15 'close' on
  // IncomingMessage) must not abort. Test 01 covers the happy path, but this
  // assertion names the exact regression so a revert fails here, loudly.
  upstreamMode = "ok";
  const res = await ssePost({ message: "body close regression" });
  const { events } = await readSse(res);
  const last = events[events.length - 1];
  assert.equal(last.type, "done");
  assert.equal(last.data.cancelled, false, "stream must end in done.cancelled=false, not cancellation");
});
