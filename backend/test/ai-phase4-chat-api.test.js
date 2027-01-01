/**
 * Nexora AI Phase 4 — user chat API integration tests.
 *
 * Boots the real Express app on an isolated SQLite database with a local mock
 * upstream (non-production AI_ALLOW_INSECURE_PROVIDER_HTTP opt-in). User mail is
 * stubbed by intercepting the configured Resend base URL. No real provider
 * API call, no plaintext key in Git/logs, no production data touched.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase4-"));
process.env.DB_PATH = path.join(tmpDir, "ai-chat.db");
process.env.IP_SALT = "phase4-ip-salt-value-long-enough";
process.env.FORM_SECRET = "phase4-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "q".repeat(64);
process.env.AI_PROVIDER_ALLOWED_HOSTS = "127.0.0.1";
process.env.AI_ALLOW_INSECURE_PROVIDER_HTTP = "true";
process.env.AI_CONFIG_CACHE_TTL_MS = "30000";
process.env.AI_GATEWAY_MAX_RETRIES = "1";
process.env.AI_GATEWAY_TOTAL_TIMEOUT_MS = "8000";
process.env.AI_GATEWAY_CIRCUIT_FAILURE_THRESHOLD = "20";
process.env.AI_GATEWAY_CIRCUIT_COOLDOWN_MS = "1000";
process.env.AI_CHAT_RATE_LIMIT_PER_USER = "100";
process.env.AI_CHAT_RATE_LIMIT_WINDOW_SECONDS = "60";
process.env.AI_CHAT_MAX_MESSAGE_CHARS = "4000";
process.env.AI_CHAT_MAX_CONTEXT_MESSAGES = "20";
process.env.AI_CHAT_MAX_CONCURRENT_PER_USER = "1";
process.env.RESEND_API_KEY = "re_test_key_not_a_real_secret";
process.env.RESEND_FROM_EMAIL = "Nexora <no-reply@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";
process.env.USER_CODE_SEND_RATE_LIMIT_PER_IP = "1000";
process.env.USER_CODE_VERIFY_RATE_LIMIT_PER_IP = "1000";
process.env.USER_CODE_DAILY_LIMIT = "100";
process.env.USER_CODE_RESEND_COOLDOWN_SECONDS = "0";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_IP = "1000";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_EMAIL = "1000";
process.env.MIN_SUBMIT_SECONDS = "0";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb, LATEST_VERSION } = await import("../src/database/index.js");
const { config } = await import("../src/config/index.js");
const adminRepo = await import("../src/repositories/aiAdmin.js");
const chatRepo = await import("../src/repositories/aiChat.js");
const { encryptApiKey } = await import("../src/utils/aiKeyEncryption.js");
const { resetCircuitBreakers } = await import("../src/ai/providerManager.js");
const { resetChatConcurrency } = await import("../src/ai/chatConcurrency.js");
const { invalidateAiConfigCache } = await import("../src/ai/configCache.js");

const app = createApp();
let server;
let baseUrl;
let upstream;
let upstreamUrl;
const sent = [];
let upstreamCalls = [];
let scenario = { mode: "ok" };

const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith("https://resend.test/")) {
    return originalFetch(url, options);
  }
  let body = {};
  try {
    body = JSON.parse(options.body);
  } catch {
    body = {};
  }
  sent.push(body);
  return new Response(JSON.stringify({ id: "test-message-id" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function handleCompletion(req, res, body) {
  const mode = typeof scenario === "function" ? scenario(body, req) : scenario.mode;
  if (mode === "timeout") {
    setTimeout(() => {
      if (!res.destroyed) res.end("{}");
    }, 3000);
    return;
  }
  if (mode === "delay") {
    setTimeout(() => {
      if (!res.destroyed) sendJson(res, 200, completionBody(body));
    }, scenario.delayMs ?? 350);
    return;
  }
  if (mode === "500") {
    return sendJson(res, 500, { error: { code: "internal_server_error", message: "db stack trace" } });
  }
  if (mode === "503") {
    return sendJson(res, 503, { error: { code: "provider_overloaded" } });
  }
  return sendJson(res, 200, completionBody(body));
}

function completionBody(body) {
  return {
    id: "chatcmpl-mock",
    object: "chat.completion",
    model: body.model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: `reply from ${body.model}` },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 21, completion_tokens: 9, total_tokens: 30 },
  };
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
      upstreamCalls.push({ url: req.url, method: req.method, body, headers: req.headers });
      if (req.url === "/v1/models") {
        return sendJson(res, 200, { data: [{ id: "deepseek-flash" }, { id: "glm-5.3" }] });
      }
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        return handleCompletion(req, res, body);
      }
      return sendJson(res, 404, { error: "not_found" });
    });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  upstreamUrl = `http://127.0.0.1:${upstream.address().port}/v1`;

  seedAiConfiguration();

  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
  await new Promise((resolve) => upstream.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test.beforeEach(() => {
  resetCircuitBreakers();
  resetChatConcurrency();
  upstreamCalls = [];
  scenario = { mode: "ok" };
  setSetting("chat_enabled", true, "boolean");
  setSetting("daily_requests_per_user", 100, "integer");
  setSetting("daily_requests_global", 1000, "integer");
  setSetting("default_context_length", 8192, "integer");
  setSetting("request_timeout_ms", 3000, "integer");
  setSetting("max_output_tokens", 2048, "integer");
  invalidateAiConfigCache();
});

// --- Fixture helpers -------------------------------------------------------

function setSetting(key, value, value_type = "integer") {
  adminRepo.upsertSetting({ key, value, value_type });
}

function seedAiConfiguration() {
  const provider = adminRepo.insertProvider({
    name: "njfu-ai-hub",
    display_name: "NJFU AI Hub",
    provider_type: "njfu-ai-hub",
    protocol: "openai-compatible",
    base_url: upstreamUrl,
    enabled: true,
    timeout_ms: 1000,
  });
  const encrypted = encryptApiKey("sk-njfu-mock-SECRET-9876");
  adminRepo.insertSecret({
    provider_id: provider.id,
    ciphertext: encrypted.ciphertext,
    iv: encrypted.iv,
    auth_tag: encrypted.authTag,
    algorithm: encrypted.algorithm,
    key_version: encrypted.keyVersion,
    key_hint: "***9876",
  });
  const primary = adminRepo.insertModel({
    provider_id: provider.id,
    model_id: "deepseek-flash",
    display_name: "DeepSeek Flash",
    enabled: 1,
  });
  const fallback = adminRepo.insertModel({
    provider_id: provider.id,
    model_id: "glm-5.3",
    display_name: "GLM 5.3",
    enabled: 1,
  });
  adminRepo.upsertDefaultPolicy({
    primary_model_id: primary.id,
    fallback_model_id: fallback.id,
    enabled: true,
    timeout_ms: 3000,
    max_retries: 1,
  });
  setSetting("chat_enabled", true, "boolean");
  setSetting("daily_requests_per_user", 100, "integer");
  setSetting("daily_requests_global", 1000, "integer");
  setSetting("default_context_length", 8192, "integer");
  setSetting("request_timeout_ms", 3000, "integer");
  setSetting("max_output_tokens", 2048, "integer");
}

function request(method, pathname, { body, cookie, csrf, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders["Content-Type"] = "application/json";
  if (cookie) finalHeaders.Cookie = cookie;
  if (csrf) finalHeaders["X-CSRF-Token"] = csrf;
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const post = (p, body, opts = {}) => request("POST", p, { ...opts, body });
const get = (p, opts = {}) => request("GET", p, opts);
const del = (p, opts = {}) => request("DELETE", p, opts);

function cookieFrom(res) {
  const raw = res.headers.get("set-cookie");
  if (!raw) return "";
  const pair = raw.split(";")[0];
  return pair.startsWith("nexora_user=") ? pair : "";
}

function lastCodeFor(email) {
  for (let i = sent.length - 1; i >= 0; i -= 1) {
    const entry = sent[i];
    if (Array.isArray(entry.to) && entry.to.includes(email)) {
      const match = /code is: (\d{6})/.exec(entry.text || "");
      if (match) return match[1];
    }
  }
  return null;
}

let emailCounter = 0;
function freshEmail(label = "user") {
  emailCounter += 1;
  return `nexora.${label}.${emailCounter}@gmail.com`;
}

const PASSWORD = "CorrectHorse42!";

async function createVerifiedUser(label = "user") {
  const email = freshEmail(label);
  let res = await post("/api/auth/register", {
    email,
    password: PASSWORD,
    displayName: "Test Person",
  });
  assert.equal(res.status, 201);
  res = await post("/api/auth/verify-email", { email, code: lastCodeFor(email) });
  assert.equal(res.status, 200);
  res = await post("/api/auth/login", { email, password: PASSWORD });
  assert.equal(res.status, 200);
  const body = await res.json();
  return {
    email,
    id: body.user.id,
    cookie: cookieFrom(res),
    csrf: body.csrfToken,
  };
}

const { createUserSession } = await import("../src/services/userAuth.js");
const { userSessionCookie } = await import("../src/middleware/userSession.js");
const usersRepo = await import("../src/repositories/users.js");

async function createUnverifiedUserWithSession(label = "unverified") {
  const email = freshEmail(label);
  const res = await post("/api/auth/register", {
    email,
    password: PASSWORD,
    displayName: "Pending Person",
  });
  assert.equal(res.status, 201);
  const row = usersRepo.findUserByEmail(email);
  const session = createUserSession(row);
  return { id: row.id, email, cookie: userSessionCookie(session.token, 3600).split(";")[0], csrf: session.csrfToken };
}

function chat(user, message, conversationId = null, extra = {}) {
  return post(
    "/api/ai/chat",
    { conversationId, message, ...extra },
    { cookie: user.cookie, csrf: user.csrf }
  );
}

function reservationCount(userId) {
  if (userId === undefined) {
    return getDb().prepare("SELECT COUNT(*) AS n FROM ai_chat_quota_reservations").get().n;
  }
  return getDb()
    .prepare("SELECT COUNT(*) AS n FROM ai_chat_quota_reservations WHERE user_id = ?")
    .get(userId).n;
}

function messagesOf(conversationId) {
  return getDb()
    .prepare("SELECT * FROM ai_messages WHERE conversation_id = ? ORDER BY id ASC")
    .all(conversationId);
}

function lastCompletionPayload() {
  const call = [...upstreamCalls]
    .reverse()
    .find((entry) => entry.url === "/v1/chat/completions" && entry.method === "POST");
  return call?.body ?? null;
}

// --- Tests -----------------------------------------------------------------

test("migration 015 is applied and the AI module stays structurally sound", () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 18);
  assert.equal(db.pragma("user_version", { simple: true }), 18);
  assert.ok(db.pragma("table_info(ai_conversations)").map((c) => c.name).includes("public_id"));
  assert.ok(db.pragma("table_info(ai_messages)").map((c) => c.name).includes("request_id"));
  // 9 baseline settings + quota_timezone + support_prompt_enabled (migration 018)
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_settings").get().n, 11);
});

test("authentication: unauthenticated, guest, unverified, suspended and CSRF/Origin", async () => {
  // Unauthenticated / guest: no user cookie at all.
  assert.equal((await get("/api/ai/conversations")).status, 401);
  assert.equal((await post("/api/ai/chat", { conversationId: null, message: "hi" })).status, 401);

  // A guest's admin-cookie value (or any other cookie jar) is not a user session.
  const adminCookieRes = await get("/api/ai/conversations", {
    cookie: "nexora_admin=totally-not-a-user-session",
  });
  assert.equal(adminCookieRes.status, 401);

  // Verified user but no CSRF token on a write.
  const user = await createVerifiedUser("auth");
  let res = await post("/api/ai/chat", { conversationId: null, message: "hi" }, { cookie: user.cookie });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "csrf_failed");

  // Disallowed Origin is rejected on GET as well as on writes.
  res = await get("/api/ai/conversations", {
    cookie: user.cookie,
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "csrf_failed");

  // Unverified account that somehow holds a session is refused server-side.
  const pending = await createUnverifiedUserWithSession();
  res = await chat(pending, "hello");
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "ai_chat_not_allowed");

  // Suspended account: the inherited session check rejects it immediately.
  getDb().prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(user.id);
  res = await get("/api/ai/conversations", { cookie: user.cookie });
  assert.equal(res.status, 401);
  getDb().prepare("UPDATE users SET status = 'active' WHERE id = ?").run(user.id);
});

test("first chat creates an owned conversation and persists both messages", async () => {
  const user = await createVerifiedUser("first");
  const res = await chat(user, "你好，请介绍一下 Nexora");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.match(body.data.conversationId, /^cnv_[0-9a-f]{24}$/);
  assert.match(body.data.messageId, /^\d+$/);
  assert.equal(body.data.model, "deepseek-flash");
  assert.ok(body.data.content.startsWith("reply from deepseek-flash"));

  const db = getDb();
  const conversation = chatRepo.findConversation(user.id, body.data.conversationId);
  assert.ok(conversation);
  assert.equal(conversation.user_id, user.id);
  assert.equal(conversation.message_count, 2);

  const messages = messagesOf(conversation.id);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].role, "user");
  assert.equal(messages[0].content, "你好，请介绍一下 Nexora");
  assert.equal(messages[0].status, "completed");
  assert.equal(messages[1].role, "assistant");
  assert.equal(messages[1].status, "completed");
  assert.equal(messages[1].content, body.data.content);
  assert.ok(messages[1].model_id);
  assert.ok(messages[1].provider_id);
  assert.ok(messages[1].request_log_id);
  assert.equal(messages[1].total_tokens, 30);
  assert.equal(messages[1].request_id, messages[0].request_id);

  assert.equal(
    db.prepare("SELECT status FROM ai_chat_quota_reservations WHERE request_id = ?").get(messages[0].request_id).status,
    "committed"
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_usage_events WHERE request_id = ?").get(messages[0].request_id).n,
    1
  );

  // Only conservative OpenAI-compatible params are sent; no client override.
  const payload = lastCompletionPayload();
  assert.deepEqual(Object.keys(payload).sort(), ["max_tokens", "messages", "model"]);
  assert.equal(payload.model, "deepseek-flash");
  assert.equal(payload.messages[0].role, "system");
  assert.equal(payload.messages.at(-1).content, "你好，请介绍一下 Nexora");
  assert.ok(!JSON.stringify(payload).includes("sk-njfu-mock"));
  assert.ok(upstreamCalls.every((call) => call.url !== "/v1/chat/completions?apiKey=1"));
});

test("client cannot supply provider URL, key, model override or streaming flags", async () => {
  const user = await createVerifiedUser("override");
  for (const extra of [
    { model: "glm-5.3" },
    { provider: "njfu-ai-hub" },
    { apiKey: "sk-attack" },
    { baseUrl: "http://169.254.169.254" },
    { stream: true },
  ]) {
    const res = await chat(user, "attempt an override", null, extra);
    assert.equal(res.status, 400, `extra ${JSON.stringify(extra)} should be rejected`);
    assert.equal((await res.json()).error, "validation_failed");
  }
  assert.equal(reservationCount(user.id), 0);
});

test("multi-turn context, conversation list/detail/messages and token stats", async () => {
  const user = await createVerifiedUser("multiturn");
  let res = await chat(user, "first question");
  const conversationId = (await res.json()).data.conversationId;

  res = await chat(user, "second question", conversationId);
  assert.equal(res.status, 200);
  const second = await res.json();
  assert.equal(second.data.conversationId, conversationId);

  const payload = lastCompletionPayload();
  assert.equal(payload.messages.length, 4, "system + 2 history turns + current user turn");
  assert.deepEqual(
    payload.messages.map((m) => m.role),
    ["system", "user", "assistant", "user"]
  );
  assert.deepEqual(
    payload.messages.slice(1, -1).map((m) => m.content),
    ["first question", "reply from deepseek-flash"]
  );

  res = await get("/api/ai/conversations", { cookie: user.cookie });
  assert.equal(res.status, 200);
  const list = await res.json();
  assert.equal(list.ok, true);
  assert.equal(list.total, 1);
  assert.equal(list.conversations[0].conversationId, conversationId);
  assert.equal(list.conversations[0].messageCount, 4);
  assert.equal(list.conversations[0].model, "deepseek-flash");

  res = await get(`/api/ai/conversations/${conversationId}`, { cookie: user.cookie });
  assert.equal((await res.json()).conversation.conversationId, conversationId);

  res = await get(`/api/ai/conversations/${conversationId}/messages`, { cookie: user.cookie });
  assert.equal(res.status, 200);
  const messagesBody = await res.json();
  assert.equal(messagesBody.total, 4);
  assert.equal(messagesBody.messages.length, 4);
  assert.deepEqual(
    messagesBody.messages.map((m) => m.status),
    ["completed", "completed", "completed", "completed"]
  );
  assert.equal(messagesBody.messages[1].totalTokens, 30);
  const text = JSON.stringify(messagesBody);
  for (const secret of ["csrf", "session", "api_key", "sk-njfu-mock"]) {
    assert.ok(!text.includes(secret), `messages leaked ${secret}`);
  }
});

test("transactional delete removes content, keeps telemetry and refuses old ids", async () => {
  const user = await createVerifiedUser("delete");
  let res = await chat(user, "delete me");
  const conversationId = (await res.json()).data.conversationId;
  const conversation = chatRepo.findConversation(user.id, conversationId);

  // DELETE is a write: CSRF is mandatory.
  res = await del(`/api/ai/conversations/${conversationId}`, { cookie: user.cookie });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "csrf_failed");

  res = await del(`/api/ai/conversations/${conversationId}`, {
    cookie: user.cookie,
    csrf: user.csrf,
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  assert.equal(chatRepo.findConversation(user.id, conversationId), undefined);
  assert.equal(messagesOf(conversation.id).length, 0);
  assert.equal((await get("/api/ai/conversations", { cookie: user.cookie })).status, 200);
  assert.equal((await get(`/api/ai/conversations/${conversationId}`, { cookie: user.cookie })).status, 404);
  assert.equal(
    (await get(`/api/ai/conversations/${conversationId}/messages`, { cookie: user.cookie })).status,
    404
  );
  res = await chat(user, "reuse deleted id", conversationId);
  assert.equal(res.status, 404);

  // Statistics survive with the content link nulled (FK ON DELETE SET NULL).
  const logs = getDb()
    .prepare("SELECT COUNT(*) AS n FROM ai_request_logs WHERE conversation_id IS NULL")
    .get().n;
  assert.ok(logs >= 1);
});

test("strict user data isolation: no cross-user read, delete, message read or forged id", async () => {
  const alice = await createVerifiedUser("alice");
  const bob = await createVerifiedUser("bob");
  const first = await chat(alice, "alice private question");
  const conversationId = (await first.json()).data.conversationId;
  const numericId = String(chatRepo.findConversation(alice.id, conversationId).id);

  const bobListResponse = await get("/api/ai/conversations", { cookie: bob.cookie });
  assert.equal(bobListResponse.status, 200);
  assert.equal((await bobListResponse.json()).total, 0);

  for (const pathname of [
    `/api/ai/conversations/${conversationId}`,
    `/api/ai/conversations/${conversationId}/messages`,
    `/api/ai/conversations/${numericId}`,
    `/api/ai/conversations/cnv_${"f".repeat(24)}`,
  ]) {
    const res = await get(pathname, { cookie: bob.cookie });
    assert.equal(res.status, 404, `${pathname} should be hidden`);
  }

  let res = await del(`/api/ai/conversations/${conversationId}`, {
    cookie: bob.cookie,
    csrf: bob.csrf,
  });
  assert.equal(res.status, 404);
  res = await chat(bob, "try to inject", conversationId);
  assert.equal(res.status, 404);
  res = await chat(bob, "numeric id injection", numericId);
  assert.equal(res.status, 404);
  assert.ok(chatRepo.findConversation(alice.id, conversationId));
});

test("context is explicitly truncated and oversized input is rejected", async () => {
  const user = await createVerifiedUser("context");
  let res = await chat(user, "t1 " + "x".repeat(160));
  const conversationId = (await res.json()).data.conversationId;
  await chat(user, "t2 " + "y".repeat(160), conversationId);
  await chat(user, "t3 " + "z".repeat(160), conversationId);

  // Shrink the admin-controlled context budget: oldest history is dropped.
  // The budget is expressed relative to the (long) support system prompt so
  // the prompt still fits while only the newest turn can be carried.
  const systemTokens = Math.ceil(config.aiChatSystemPrompt.length / 2);
  setSetting("default_context_length", systemTokens + 140, "integer");
  res = await chat(user, "t4 short", conversationId);
  assert.equal(res.status, 200);
  const payload = lastCompletionPayload();
  assert.ok(payload.messages.length < 8, "history must be bounded");
  assert.equal(payload.messages[0].role, "system");
  assert.equal(payload.messages.at(-1).content, "t4 short");
  const roles = payload.messages.map((m) => m.role);
  assert.ok(!roles.includes("tool"));
  assert.ok(!JSON.stringify(payload).includes("x".repeat(160)), "oldest turn must be dropped");
  assert.ok(JSON.stringify(payload).includes("z".repeat(160)), "newest turn must be kept");

  // Message length cap.
  res = await chat(user, "a".repeat(config.aiChatMaxMessageChars + 1));
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "validation_failed");
  setSetting("default_context_length", 8192, "integer");
});

test("global AI switch blocks chat without creating a reservation", async () => {
  const user = await createVerifiedUser("switch");
  setSetting("chat_enabled", false, "boolean");
  const before = reservationCount(user.id);
  const res = await chat(user, "should be blocked");
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "ai_chat_disabled");
  assert.equal(reservationCount(user.id), before);
});

test("request timeout marks the assistant message failed and never returns an empty success", async () => {
  const user = await createVerifiedUser("timeout");
  scenario = { mode: "timeout" };
  const res = await chat(user, "slow request");
  assert.equal(res.status, 504);
  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, "AI_REQUEST_TIMEOUT");
  assert.ok(!JSON.stringify(body).includes("stack"));
  assert.ok(!JSON.stringify(body).includes("sk-njfu-mock"));

  const conversation = chatRepo.listConversations(user.id, 10)[0];
  const messages = messagesOf(chatRepo.findConversation(user.id, conversation.public_id).id);
  assert.equal(messages.length, 2);
  assert.equal(messages[0].status, "completed");
  assert.equal(messages[1].status, "failed");
  assert.equal(messages[1].content, "");
  assert.equal(messages[1].error_code, "AI_REQUEST_TIMEOUT");
  assert.equal(
    getDb().prepare("SELECT status FROM ai_chat_quota_reservations WHERE request_id = ?").get(messages[0].request_id).status,
    "failed"
  );
  assert.equal((await get(`/api/ai/conversations/${conversation.public_id}/messages`, { cookie: user.cookie })).status, 200);
});

test("provider failure is mapped to a safe unified error and failed state", async () => {
  const user = await createVerifiedUser("providerfail");
  scenario = { mode: "500" };
  const res = await chat(user, "provider down");
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.error, "AI_PROVIDER_UNAVAILABLE");
  assert.equal(body.message, "The AI service is temporarily unavailable. Please try again later.");
  assert.ok(!JSON.stringify(body).includes("db stack trace"));

  const conversation = chatRepo.listConversations(user.id, 10)[0];
  const messages = messagesOf(chatRepo.findConversation(user.id, conversation.public_id).id);
  assert.equal(messages[1].status, "failed");
  assert.equal(messages[1].content, "");
  assert.equal(messages[1].error_code, "AI_PROVIDER_UNAVAILABLE");
});

test("per-user and global daily quotas are enforced atomically", async () => {
  const user = await createVerifiedUser("quota");
  setSetting("daily_requests_per_user", 2, "integer");
  assert.equal((await chat(user, "quota 1")).status, 200);
  assert.equal((await chat(user, "quota 2")).status, 200);
  const before = reservationCount(user.id);
  const limited = await chat(user, "quota 3");
  assert.equal(limited.status, 429);
  const limitedBody = await limited.json();
  assert.equal(limitedBody.error, "ai_quota_exceeded");
  assert.ok(limitedBody.retryAfterSeconds > 0);
  assert.equal(reservationCount(user.id), before, "rejected request must not consume a slot");

  // Global cap: set it exactly to the current billable reservation count.
  const day = new Date().toISOString().slice(0, 10);
  const globalCount = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM ai_chat_quota_reservations
        WHERE quota_day = ? AND status IN ('reserved','committed','failed')`
    )
    .get(day).n;
  setSetting("daily_requests_per_user", 100, "integer");
  setSetting("daily_requests_global", globalCount, "integer");
  const blocked = await chat(await createVerifiedUser("globalquota"), "global cap");
  assert.equal(blocked.status, 503);
  assert.equal((await blocked.json()).error, "ai_global_quota_exceeded");
});

test("concurrent requests are bounded and cannot over-issue quota", async () => {
  const user = await createVerifiedUser("concurrent");
  scenario = { mode: "delay", delayMs: 400 };
  const before = reservationCount(user.id);
  const [first, second] = await Promise.all([
    chat(user, "parallel one"),
    chat(user, "parallel two"),
  ]);
  const statuses = [first.status, second.status].sort();
  assert.deepEqual(statuses, [200, 429]);
  const rejected = first.status === 429 ? await first.json() : await second.json();
  assert.equal(rejected.error, "ai_chat_concurrent_limit");
  assert.equal(reservationCount(user.id), before + 1);
  assert.equal(upstreamCalls.filter((call) => call.url === "/v1/chat/completions").length, 1);
});
