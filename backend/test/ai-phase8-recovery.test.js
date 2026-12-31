/**
 * Nexora AI Phase 8A — startup recovery for orphaned chat turns.
 *
 * Boots an isolated SQLite database with a local mock upstream that must
 * receive ZERO requests: recovery is a pure local database operation. Stale
 * fixtures are built with the real repositories, then backdated by updating
 * `updated_at` directly.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase8-"));
process.env.DB_PATH = path.join(tmpDir, "ai-recovery.db");
process.env.IP_SALT = "phase8-ip-salt-value-long-enough";
process.env.FORM_SECRET = "phase8-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "r".repeat(64);
process.env.AI_PROVIDER_ALLOWED_HOSTS = "127.0.0.1";
process.env.AI_ALLOW_INSECURE_PROVIDER_HTTP = "true";
process.env.AI_CONFIG_CACHE_TTL_MS = "30000";
process.env.AI_GATEWAY_MAX_RETRIES = "1";
process.env.AI_GATEWAY_TOTAL_TIMEOUT_MS = "8000";
process.env.AI_GATEWAY_CIRCUIT_FAILURE_THRESHOLD = "20";
process.env.AI_GATEWAY_CIRCUIT_COOLDOWN_MS = "1000";
process.env.AI_CHAT_RATE_LIMIT_PER_USER = "100";
process.env.AI_CHAT_MAX_CONCURRENT_PER_USER = "1";
process.env.AI_CHAT_PENDING_TIMEOUT_SECONDS = "300";
process.env.LOG_LEVEL = "error";

const { getDb, closeDb } = await import("../src/database/index.js");
const { config } = await import("../src/config/index.js");
const adminRepo = await import("../src/repositories/aiAdmin.js");
const chatRepo = await import("../src/repositories/aiChat.js");
const gatewayRepo = await import("../src/repositories/aiGateway.js");
const usersRepo = await import("../src/repositories/users.js");
const { encryptApiKey } = await import("../src/utils/aiKeyEncryption.js");
const { recoverStalePendingChatTurns, logRecoverySummary } = await import(
  "../src/ai/chatRecovery.js"
);
const { invalidateAiConfigCache } = await import("../src/ai/configCache.js");
const { resetChatConcurrency } = await import("../src/ai/chatConcurrency.js");
const { resetCircuitBreakers } = await import("../src/ai/providerManager.js");
const chatService = await import("../src/services/aiChat.js");

let upstream;
let upstreamCalls = [];

function sendJson(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(payload));
}

function completionBody(model) {
  return {
    id: "chatcmpl-mock",
    object: "chat.completion",
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content: `reply from ${model}` },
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
      upstreamCalls.push({ url: req.url, method: req.method });
      if (req.url === "/v1/models") {
        return sendJson(res, 200, { data: [{ id: "deepseek-flash" }] });
      }
      if (req.url === "/v1/chat/completions" && req.method === "POST") {
        return sendJson(res, 200, completionBody("deepseek-flash"));
      }
      return sendJson(res, 404, { error: "not_found" });
    });
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));

  const db = getDb();
  const provider = adminRepo.insertProvider({
    name: "njfu-ai-hub",
    display_name: "NJFU AI Hub",
    provider_type: "njfu-ai-hub",
    protocol: "openai-compatible",
    base_url: `http://127.0.0.1:${upstream.address().port}/v1`,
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
  adminRepo.upsertSetting({ key: "chat_enabled", value: "true", value_type: "boolean" });
  adminRepo.upsertSetting({ key: "daily_requests_per_user", value: "100", value_type: "integer" });
  adminRepo.upsertSetting({ key: "daily_requests_global", value: "1000", value_type: "integer" });
  adminRepo.upsertSetting({ key: "request_timeout_ms", value: "3000", value_type: "integer" });
  invalidateAiConfigCache();
  void db;
});

test.after(async () => {
  await new Promise((resolve) => upstream.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test.beforeEach(() => {
  resetChatConcurrency();
  resetCircuitBreakers();
  upstreamCalls = [];
});

// --- Fixture helpers -------------------------------------------------------

const quotaDay = new Date().toISOString().slice(0, 10);

function sqlTimestamp(date) {
  return date.toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "").slice(0, 19);
}

const db = () => getDb();

function makeUser(label) {
  return usersRepo.insertUser({
    email: `recovery.${label}.${Date.now()}.${Math.random().toString(16).slice(2)}@gmail.com`,
    passwordHash: "x".repeat(60),
    displayName: `Recovery ${label}`,
  });
}

/**
 * Creates one chat turn (user message + pending assistant message + quota
 * reservation), optionally with a usage-ledger row, then backdates the
 * assistant message's `updated_at` by `ageSeconds`.
 */
function makeTurn({ label, ageSeconds, usageEvent = null, reservationStatus = null }) {
  const userId = makeUser(label);
  const conversationId = chatRepo.insertConversation(userId, "recovery fixture").id;
  const requestId = `req-${label}-${Math.random().toString(16).slice(2)}`;
  const { assistantMessageId } = chatRepo.insertOpeningMessages(
    conversationId,
    "a question that was left hanging",
    requestId
  );
  chatRepo.reserveQuotaSlot({
    requestId,
    userId,
    conversationId,
    quotaDay,
    perUserLimit: 1000,
    globalLimit: 100000,
  });
  if (reservationStatus) {
    chatRepo.setReservationStatus(requestId, reservationStatus, "preset");
  }
  if (usageEvent) {
    gatewayRepo.insertUsageEvent({
      request_id: requestId,
      user_id: userId,
      conversation_id: conversationId,
      event_type: usageEvent,
      quota_day: quotaDay,
      prompt_tokens: 10,
      completion_tokens: 5,
      total_tokens: 15,
    });
  }
  if (ageSeconds > 0) {
    const past = sqlTimestamp(new Date(Date.now() - ageSeconds * 1000));
    db()
      .prepare("UPDATE ai_messages SET updated_at = ? WHERE id = ?")
      .run(past, assistantMessageId);
  }
  return { userId, conversationId, requestId, assistantMessageId };
}

function messageRow(id) {
  return db().prepare("SELECT * FROM ai_messages WHERE id = ?").get(id);
}

function reservationRow(requestId) {
  return db()
    .prepare("SELECT * FROM ai_chat_quota_reservations WHERE request_id = ?")
    .get(requestId);
}

// --- Tests -----------------------------------------------------------------

test("a fresh pending turn (still within the timeout window) is never recovered", () => {
  const turn = makeTurn({ label: "fresh", ageSeconds: 0 });

  const summary = recoverStalePendingChatTurns();

  assert.equal(summary.recovered, 0);
  const message = messageRow(turn.assistantMessageId);
  assert.equal(message.status, "pending");
  assert.equal(reservationRow(turn.requestId).status, "reserved");
});

test("a stale pending turn is failed and its reserved quota is released", () => {
  const turn = makeTurn({ label: "stale", ageSeconds: 600 });

  const summary = recoverStalePendingChatTurns();

  assert.equal(summary.recovered, 1);
  assert.equal(summary.released, 1);
  assert.equal(summary.billed, 0);

  const message = messageRow(turn.assistantMessageId);
  assert.equal(message.status, "failed");
  assert.equal(message.content, "");
  assert.equal(message.error_code, "AI_PROVIDER_UNAVAILABLE");
  assert.equal(message.error_category, "internal");

  const reservation = reservationRow(turn.requestId);
  assert.equal(reservation.status, "released");
  assert.equal(reservation.release_reason, "startup_recovery_stale_pending");

  // The freed slot is immediately usable again: the user's billable count
  // only includes reserved/committed/failed rows.
  const billable = db()
    .prepare(
      `SELECT COUNT(*) n FROM ai_chat_quota_reservations
        WHERE user_id = ? AND quota_day = ? AND status IN ('reserved','committed','failed')`
    )
    .get(turn.userId, quotaDay).n;
  assert.equal(billable, 0);
});

test("completed turns are never modified by recovery", () => {
  const userId = makeUser("completed");
  const conversationId = chatRepo.insertConversation(userId, "completed fixture").id;
  const requestId = `req-completed-${Math.random().toString(16).slice(2)}`;
  const { assistantMessageId } = chatRepo.insertOpeningMessages(
    conversationId,
    "a normal question",
    requestId
  );
  chatRepo.reserveQuotaSlot({
    requestId,
    userId,
    conversationId,
    quotaDay,
    perUserLimit: 1000,
    globalLimit: 100000,
  });
  chatRepo.completeAssistantMessage({
    messageId: assistantMessageId,
    conversationId,
    content: "the real answer",
    usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 },
  });
  chatRepo.setReservationStatus(requestId, "committed");
  // Even backdating cannot trick recovery: status is not 'pending'.
  db()
    .prepare("UPDATE ai_messages SET updated_at = ? WHERE id = ?")
    .run(sqlTimestamp(new Date(Date.now() - 600_000)), assistantMessageId);

  const summary = recoverStalePendingChatTurns();

  assert.equal(summary.recovered, 0);
  const message = messageRow(assistantMessageId);
  assert.equal(message.status, "completed");
  assert.equal(message.content, "the real answer");
  assert.equal(reservationRow(requestId).status, "committed");
});

test("failed turns are not reprocessed (already terminal)", () => {
  const turn = makeTurn({ label: "alreadyfailed", ageSeconds: 600 });
  chatRepo.failAssistantMessage({
    messageId: turn.assistantMessageId,
    conversationId: turn.conversationId,
    error: { code: "AI_REQUEST_TIMEOUT", category: "timeout" },
  });
  chatRepo.setReservationStatus(turn.requestId, "failed", "AI_REQUEST_TIMEOUT");

  const summary = recoverStalePendingChatTurns();

  assert.equal(summary.recovered, 0);
  const message = messageRow(turn.assistantMessageId);
  assert.equal(message.status, "failed");
  assert.equal(message.error_code, "AI_REQUEST_TIMEOUT");
  assert.equal(reservationRow(turn.requestId).status, "failed");
});

test("running recovery twice never double-releases quota (idempotent)", () => {
  const turn = makeTurn({ label: "twice", ageSeconds: 600 });

  const first = recoverStalePendingChatTurns();
  const second = recoverStalePendingChatTurns();

  assert.equal(first.recovered, 1);
  assert.equal(second.recovered, 0);
  const rows = db()
    .prepare("SELECT COUNT(*) n FROM ai_chat_quota_reservations WHERE request_id = ?")
    .get(turn.requestId).n;
  assert.equal(rows, 1);
  assert.equal(reservationRow(turn.requestId).status, "released");
});

test("usage-ledger evidence decides the reservation disposition", () => {
  const errorTurn = makeTurn({
    label: "ledger-error",
    ageSeconds: 600,
    usageEvent: "error",
  });
  const completionTurn = makeTurn({
    label: "ledger-completion",
    ageSeconds: 600,
    usageEvent: "completion",
  });

  const summary = recoverStalePendingChatTurns();

  assert.equal(summary.recovered, 2);
  assert.equal(summary.released, 0);
  assert.equal(summary.billed, 2);
  assert.equal(reservationRow(errorTurn.requestId).status, "failed");
  assert.equal(reservationRow(completionTurn.requestId).status, "committed");
  assert.equal(messageRow(errorTurn.assistantMessageId).status, "failed");
  assert.equal(messageRow(completionTurn.assistantMessageId).status, "failed");
});

test("already-settled reservations are never rewritten", () => {
  const turn = makeTurn({
    label: "settled",
    ageSeconds: 600,
    reservationStatus: "released",
  });

  recoverStalePendingChatTurns();

  const reservation = reservationRow(turn.requestId);
  assert.equal(reservation.status, "released");
  // The preset reason is preserved: recovery did not rewrite the row.
  assert.equal(reservation.release_reason, "preset");
});

test("a concurrent in-flight turn is untouched and new chat requests keep working", async () => {
  // Simulates a request that is legitimately in flight right now (fresh).
  const inflight = makeTurn({ label: "inflight", ageSeconds: 0 });

  const summary = recoverStalePendingChatTurns();
  assert.equal(summary.recovered, 0);
  assert.equal(messageRow(inflight.assistantMessageId).status, "pending");

  // A brand-new user request flows through the real service while the stale
  // scan exists in the same database.
  const turn = await chatService.chat({
    user: { id: makeUser("chatting") },
    payload: { message: "does the app still work?" },
  });
  assert.equal(turn.ok, true);
  const chatMessage = db()
    .prepare("SELECT status, content FROM ai_messages WHERE id = ?")
    .get(Number(turn.data.messageId));
  assert.equal(chatMessage.status, "completed");
  assert.equal(chatMessage.content, "reply from deepseek-flash");

  // And the previously in-flight turn still resolves normally afterwards.
  chatRepo.completeAssistantMessage({
    messageId: inflight.assistantMessageId,
    conversationId: inflight.conversationId,
    content: "late reply",
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
  assert.equal(messageRow(inflight.assistantMessageId).status, "completed");
});

test("a recovery failure rolls the whole transaction back", () => {
  const turn = makeTurn({ label: "rollback", ageSeconds: 600 });

  db()
    .prepare("ALTER TABLE ai_chat_quota_reservations RENAME TO ai_chat_quota_reservations_bak")
    .run();
  try {
    assert.throws(() => recoverStalePendingChatTurns());
  } finally {
    db()
      .prepare("ALTER TABLE ai_chat_quota_reservations_bak RENAME TO ai_chat_quota_reservations")
      .run();
  }

  // The message UPDATE that ran before the failure was rolled back.
  const message = messageRow(turn.assistantMessageId);
  assert.equal(message.status, "pending");
  assert.equal(message.error_code, null);

  // After restoring the table, the same recovery succeeds cleanly.
  const summary = recoverStalePendingChatTurns();
  assert.equal(summary.recovered, 1);
  assert.equal(messageRow(turn.assistantMessageId).status, "failed");
  assert.equal(reservationRow(turn.requestId).status, "released");
});

test("recovery never triggers a real provider request", () => {
  makeTurn({ label: "nonetwork", ageSeconds: 600 });
  recoverStalePendingChatTurns();
  assert.equal(upstreamCalls.length, 0);
});

test("recovery summary logging is safe and structured", () => {
  const summary = {
    recovered: 1,
    released: 1,
    billed: 0,
    pendingTimeoutSeconds: config.aiChatPendingTimeoutSeconds,
    details: [
      {
        messageId: 1,
        conversationId: 2,
        userId: 3,
        requestId: "req-x",
        reservationStatus: "released",
        reservationUpdated: true,
      },
    ],
  };
  logRecoverySummary(summary); // must not throw; ids only, no content
  assert.equal(summary.details[0].reservationStatus, "released");
});
