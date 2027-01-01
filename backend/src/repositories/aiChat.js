/**
 * User chat content + atomic quota reservation data access (Phase 4).
 *
 * Every conversation/message lookup carries `user_id` in the WHERE clause:
 * ownership is enforced by SQL, never by a client-supplied id or a hidden UI
 * button. Provider/model ids are internal integers and are never projected to
 * clients in place of the opaque public conversation id.
 */

import { randomBytes } from "node:crypto";
import { getDb, transaction } from "../database/index.js";

const nowSql = () =>
  new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "").slice(0, 19);

export function newPublicId() {
  return `cnv_${randomBytes(12).toString("hex")}`;
}

const PUBLIC_ID_PATTERN = /^cnv_[0-9a-f]{24}$/;
export function isPublicId(value) {
  return typeof value === "string" && PUBLIC_ID_PATTERN.test(value);
}

// --- Conversations ---------------------------------------------------------

export function findConversation(userId, publicId) {
  return getDb()
    .prepare("SELECT * FROM ai_conversations WHERE user_id = ? AND public_id = ?")
    .get(userId, publicId);
}

export function insertConversation(userId, title) {
  const info = getDb()
    .prepare(
      `INSERT INTO ai_conversations (user_id, public_id, title, status, last_message_at)
       VALUES (?, ?, ?, 'active', ?)`
    )
    .run(userId, newPublicId(), title, nowSql());
  return findConversationById(Number(info.lastInsertRowid));
}

export function findConversationById(id) {
  return getDb().prepare("SELECT * FROM ai_conversations WHERE id = ?").get(id);
}

const CONVERSATION_COLUMNS = `
  c.public_id, c.title, c.status, c.message_count, c.total_tokens,
  c.last_message_at, c.created_at, c.updated_at,
  m.model_id AS model_name
`;

export function findConversationProjection(userId, publicId) {
  return getDb()
    .prepare(
      `SELECT ${CONVERSATION_COLUMNS}
         FROM ai_conversations c
         LEFT JOIN ai_models m ON m.id = c.model_id
        WHERE c.user_id = ? AND c.public_id = ?`
    )
    .get(userId, publicId);
}

export function listConversations(userId, limit) {
  return getDb()
    .prepare(
      `SELECT ${CONVERSATION_COLUMNS}
         FROM ai_conversations c
         LEFT JOIN ai_models m ON m.id = c.model_id
        WHERE c.user_id = ?
        ORDER BY c.updated_at DESC, c.id DESC
        LIMIT ?`
    )
    .all(userId, limit);
}

/**
 * Deletes a conversation and its messages explicitly inside one transaction
 * (the ON DELETE CASCADE constraint is a second line of defence). Telemetry and
 * usage rows keep their statistics with conversation_id nulled by the FK.
 */
export function deleteConversation(userId, publicId) {
  return transaction(() => {
    const conversation = findConversation(userId, publicId);
    if (!conversation) return false;
    const db = getDb();
    db.prepare("DELETE FROM ai_messages WHERE conversation_id = ?").run(conversation.id);
    db.prepare("DELETE FROM ai_conversations WHERE id = ? AND user_id = ?").run(
      conversation.id,
      userId
    );
    return true;
  });
}

// --- Messages --------------------------------------------------------------

function insertMessageRow({ conversationId, role, content, status, requestId }) {
  const info = getDb()
    .prepare(
      `INSERT INTO ai_messages
         (conversation_id, role, content, status, request_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(conversationId, role, content, status, requestId ?? null, nowSql(), nowSql());
  return Number(info.lastInsertRowid);
}

/** Opening pair: a completed user message and a pending assistant message. */
export function insertOpeningMessages(conversationId, message, requestId) {
  const db = getDb();
  const userMessageId = insertMessageRow({
    conversationId,
    role: "user",
    content: message,
    status: "completed",
    requestId,
  });
  const assistantMessageId = insertMessageRow({
    conversationId,
    role: "assistant",
    content: "",
    status: "pending",
    requestId,
  });
  db.prepare(
    `UPDATE ai_conversations
        SET message_count = message_count + 2,
            last_message_at = ?, updated_at = ?
      WHERE id = ?`
  ).run(nowSql(), nowSql(), conversationId);
  return { userMessageId, assistantMessageId };
}

/**
 * Bounded, owned history for context construction. Only completed user and
 * assistant turns are eligible: pending/failed messages must never be replayed
 * to the provider as if they had succeeded.
 */
export function recentHistory(conversationId, maxMessages) {
  const rows = getDb()
    .prepare(
      `SELECT id, role, content
         FROM ai_messages
        WHERE conversation_id = ?
          AND status = 'completed'
          AND role IN ('user', 'assistant')
          AND content <> ''
        ORDER BY id DESC
        LIMIT ?`
    )
    .all(conversationId, maxMessages);
  return rows.reverse();
}

export function countConversationMessages(conversationId) {
  return getDb()
    .prepare("SELECT COUNT(*) AS n FROM ai_messages WHERE conversation_id = ?")
    .get(conversationId).n;
}

const MESSAGE_COLUMNS = `
  am.id, am.role, am.content, am.status, am.request_id,
  am.prompt_tokens, am.completion_tokens, am.total_tokens,
  am.latency_ms, am.error_code, am.error_category,
  am.created_at, am.updated_at,
  m.model_id AS model_name, p.name AS provider_name
`;

export function listMessages(conversationId, limit, offset = 0) {
  return getDb()
    .prepare(
      `SELECT ${MESSAGE_COLUMNS}
         FROM ai_messages am
         LEFT JOIN ai_models m ON m.id = am.model_id
         LEFT JOIN ai_providers p ON p.id = am.provider_id
        WHERE am.conversation_id = ?
        ORDER BY am.id ASC
        LIMIT ? OFFSET ?`
    )
    .all(conversationId, limit, offset);
}

export function findRequestLogId(requestId) {
  const row = getDb()
    .prepare(
      "SELECT id FROM ai_request_logs WHERE request_id = ? ORDER BY id DESC LIMIT 1"
    )
    .get(requestId);
  return row?.id ?? null;
}

/** Usage event (if any) recorded for one logical request by the Gateway. */
export function findUsageEventByRequest(requestId) {
  return (
    getDb()
      .prepare(
        `SELECT total_tokens, prompt_tokens, completion_tokens, usage_source, event_type
           FROM ai_usage_events WHERE request_id = ? LIMIT 1`
      )
      .get(requestId) ?? null
  );
}

/** Success: fill the pending assistant message and roll the conversation totals. */
export function completeAssistantMessage({
  messageId,
  conversationId,
  content,
  modelRowId,
  providerId,
  requestLogId,
  usage,
  latencyMs,
  policyId,
  errorCode = null,
}) {
  return transaction(() => {
    const db = getDb();
    db.prepare(
      `UPDATE ai_messages
          SET content = ?, status = 'completed', model_id = ?, provider_id = ?,
              request_log_id = ?, prompt_tokens = ?, completion_tokens = ?,
              total_tokens = ?, latency_ms = ?, error_code = ?, updated_at = ?
        WHERE id = ? AND status = 'pending'`
    ).run(
      content,
      modelRowId ?? null,
      providerId ?? null,
      requestLogId ?? null,
      usage?.prompt_tokens ?? 0,
      usage?.completion_tokens ?? 0,
      usage?.total_tokens ?? 0,
      latencyMs ?? null,
      errorCode,
      nowSql(),
      messageId
    );
    db.prepare(
      `UPDATE ai_conversations
          SET model_id = ?, policy_id = COALESCE(?, policy_id),
              total_tokens = total_tokens + ?, updated_at = ?
        WHERE id = ?`
    ).run(
      modelRowId ?? null,
      policyId ?? null,
      usage?.total_tokens ?? 0,
      nowSql(),
      conversationId
    );
  });
}

/** Failure: never leave a completed-but-empty assistant reply behind. */
export function failAssistantMessage({ messageId, conversationId, error, requestLogId = null }) {
  return transaction(() => {
    const db = getDb();
    db.prepare(
      `UPDATE ai_messages
          SET content = '', status = 'failed', error_code = ?, error_category = ?,
              request_log_id = ?, updated_at = ?
        WHERE id = ? AND status = 'pending'`
    ).run(
      error?.code ?? "AI_INTERNAL_ERROR",
      error?.category ?? "internal",
      requestLogId ?? null,
      nowSql(),
      messageId
    );
    db.prepare("UPDATE ai_conversations SET updated_at = ? WHERE id = ?").run(
      nowSql(),
      conversationId
    );
  });
}

/**
 * Explicit user cancellation: the pending assistant message becomes
 * `cancelled` (empty content, AI_CLIENT_CANCELLED) rather than `failed`, so
 * user-initiated stops never pollute upstream-failure telemetry.
 */
export function cancelAssistantMessage({ messageId, conversationId, requestLogId = null }) {
  return transaction(() => {
    const db = getDb();
    db.prepare(
      `UPDATE ai_messages
          SET content = '', status = 'cancelled', error_code = 'AI_CLIENT_CANCELLED',
              request_log_id = ?, updated_at = ?
        WHERE id = ? AND status = 'pending'`
    ).run(requestLogId ?? null, nowSql(), messageId);
    db.prepare("UPDATE ai_conversations SET updated_at = ? WHERE id = ?").run(
      nowSql(),
      conversationId
    );
  });
}

// --- Atomic quota reservations --------------------------------------------

const BILLABLE_RESERVATIONS = "('reserved', 'committed', 'failed')";

function countUserReservations(userId, quotaDay) {
  return getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM ai_chat_quota_reservations
        WHERE user_id = ? AND quota_day = ? AND status IN ${BILLABLE_RESERVATIONS}`
    )
    .get(userId, quotaDay).n;
}

function countGlobalReservations(quotaDay) {
  return getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM ai_chat_quota_reservations
        WHERE quota_day = ? AND status IN ${BILLABLE_RESERVATIONS}`
    )
    .get(quotaDay).n;
}

/**
 * The daily request quota check and the reservation INSERT share ONE SQLite
 * transaction, so two concurrent requests can never both pass the same count.
 * Returns { ok:false, reason:'user_quota'|'global_quota', retryAfterSeconds }
 * or { ok:true } — the service decides the public error shape.
 */
export function reserveQuotaSlot({
  requestId,
  userId,
  conversationId,
  quotaDay,
  perUserLimit,
  globalLimit,
}) {
  return transaction(() => {
    if (countUserReservations(userId, quotaDay) >= perUserLimit) {
      return { ok: false, reason: "user_quota" };
    }
    if (countGlobalReservations(quotaDay) >= globalLimit) {
      return { ok: false, reason: "global_quota" };
    }
    getDb()
      .prepare(
        `INSERT INTO ai_chat_quota_reservations
           (request_id, user_id, conversation_id, quota_day, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'reserved', ?, ?)`
      )
      .run(requestId, userId, conversationId ?? null, quotaDay, nowSql(), nowSql());
    return { ok: true };
  });
}

export function setReservationStatus(requestId, status, reason = null) {
  return getDb()
    .prepare(
      `UPDATE ai_chat_quota_reservations
          SET status = ?, release_reason = ?, updated_at = ?
        WHERE request_id = ?`
    )
    .run(status, reason, nowSql(), requestId).changes;
}

export function linkReservationToConversation(requestId, conversationId) {
  return getDb()
    .prepare(
      "UPDATE ai_chat_quota_reservations SET conversation_id = ? WHERE request_id = ?"
    )
    .run(conversationId, requestId).changes;
}

// --- Streaming recovery status (Phase 16) ----------------------------------

/** The assistant message tied to one logical request, ownership-checked. */
export function findAssistantMessageByRequestId(userId, requestId) {
  return getDb()
    .prepare(
      `SELECT am.id, am.status, am.content, am.error_code
         FROM ai_messages am
         JOIN ai_conversations c ON c.id = am.conversation_id
        WHERE am.request_id = ? AND c.user_id = ? AND am.role = 'assistant'
        ORDER BY am.id DESC LIMIT 1`
    )
    .get(requestId, userId);
}

export function findReservationByRequestId(userId, requestId) {
  return getDb()
    .prepare(
      "SELECT request_id, status, release_reason, quota_day FROM ai_chat_quota_reservations WHERE request_id = ? AND user_id = ?"
    )
    .get(requestId, userId);
}
