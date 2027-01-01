/**
 * User-facing AI chat orchestration (Phase 4).
 *
 * The business layer calls completeChat() from the AI Gateway and nothing
 * else: no adapter import, no provider URL, no API key, no model choice.
 * Client input is restricted to { conversationId, message }, so a user can
 * never force a provider, a credential, or an unenabled model.
 *
 * Consistency contract for a turn:
 *   - the user message is stored as `completed`;
 *   - the assistant reply is stored as `pending` BEFORE the provider call;
 *   - success -> `completed` with content/model/provider/token stats;
 *   - any failure -> `failed` with an explicit error code, empty content and
 *     NO successful-looking empty reply.
 * All of these happen through transactions / explicit status updates.
 */

import { randomUUID } from "node:crypto";
import { config } from "../config/index.js";
import { transaction } from "../database/index.js";
import { AppError, notFoundError, validationError } from "../utils/errors.js";
import { AIError } from "../ai/errors.js";
import { completeChat } from "../ai/gateway.js";
import { readSettings } from "../ai/modelManager.js";
import { getGatewaySnapshot } from "../ai/snapshot.js";
import { acquireChatSlot, releaseChatSlot } from "../ai/chatConcurrency.js";
import * as repo from "../repositories/aiChat.js";

/** Only these two fields are accepted; anything else is a routing override. */
const ALLOWED_FIELDS = new Set(["conversationId", "message"]);

/**
 * Quota rule for failed requests:
 *  - pre-provider / client-side / throttling failures RELEASE the reservation;
 *  - provider-side failures (timeout, 5xx, auth, internal) keep it as
 *    `failed`, because the upstream may already have received the request
 *    and the Phase 3 usage ledger also records an `error` event.
 */
const RELEASE_ON_ERROR = new Set([
  "AI_INVALID_REQUEST",
  "AI_QUOTA_EXCEEDED",
  "AI_RATE_LIMITED",
]);

const TITLE_MAX = 80;

function estimateTokens(text) {
  // Same conservative ~2 chars/token estimator as the Gateway's
  // normalizeChatInput(), so the two context checks agree.
  return Math.ceil(String(text ?? "").length / 2);
}

function clampInt(raw, fallback, min, max) {
  if (raw === undefined || raw === null || raw === "") return fallback;
  const value = Number.parseInt(String(raw), 10);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

function publicMessage(row) {
  return {
    messageId: String(row.id),
    role: row.role,
    content: row.content,
    status: row.status,
    model: row.model_name ?? null,
    provider: row.provider_name ?? null,
    promptTokens: row.prompt_tokens,
    completionTokens: row.completion_tokens,
    totalTokens: row.total_tokens,
    latencyMs: row.latency_ms,
    errorCode: row.error_code ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function publicConversation(row) {
  return {
    conversationId: row.public_id,
    title: row.title,
    status: row.status,
    messageCount: row.message_count,
    totalTokens: row.total_tokens,
    model: row.model_name ?? null,
    lastMessageAt: row.last_message_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function quotaDayOf(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

function secondsUntilUtcMidnight(now = new Date()) {
  const next = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1
  );
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

function quotaError(message) {
  const error = new AppError("ai_quota_exceeded", { status: 429, message });
  error.retryAfterSeconds = secondsUntilUtcMidnight();
  return error;
}

function assertPayloadShape(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw validationError({ message: "Enter a message." });
  }
  const extra = Object.keys(payload).filter((key) => !ALLOWED_FIELDS.has(key));
  if (extra.length > 0) {
    // Explicitly blocks provider URLs, API keys, model overrides and streaming.
    throw new AppError("validation_failed", {
      status: 400,
      message: "Unsupported request fields.",
      fields: { [extra[0]]: "This field cannot be set by the client." },
    });
  }
}

function normalizeMessage(raw) {
  if (typeof raw !== "string") {
    throw validationError({ message: "Enter a message." });
  }
  const message = raw.trim();
  if (message.length === 0) {
    throw validationError({ message: "Enter a message." });
  }
  if (message.length > config.aiChatMaxMessageChars) {
    throw validationError({
      message: `Your message is too long (limit ${config.aiChatMaxMessageChars} characters).`,
    });
  }
  return message;
}

function resolveConversation(userId, rawConversationId) {
  if (rawConversationId === undefined || rawConversationId === null || rawConversationId === "") {
    return null; // first turn: create after the quota reservation
  }
  if (!repo.isPublicId(rawConversationId)) throw notFoundError("Conversation not found.");
  const conversation = repo.findConversation(userId, rawConversationId);
  if (!conversation) throw notFoundError("Conversation not found.");
  return conversation;
}

/**
 * Builds bounded, time-ordered context from the user's own conversation only.
 * Oldest eligible messages are dropped first (explicit truncation, no
 * auto-summary in this version). System prompt and the current user turn are
 * always reserved and never truncated away.
 */
export function buildContext({ conversationId, message, settings }) {
  const systemPrompt = config.aiChatSystemPrompt;
  const systemTokens = estimateTokens(systemPrompt);
  const currentTokens = estimateTokens(message);
  const available = settings.default_context_length - systemTokens - currentTokens - 16;
  const candidates = conversationId
    ? repo.recentHistory(conversationId, config.aiChatMaxContextMessages)
    : [];

  const chosen = [];
  let usedTokens = 0;
  // Walk newest -> oldest, keep the most recent bounded window.
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const row = candidates[index];
    const cost = estimateTokens(row.content);
    if (usedTokens + cost > available || chosen.length >= config.aiChatMaxContextMessages) {
      break;
    }
    usedTokens += cost;
    chosen.push({ role: row.role, content: row.content });
  }
  chosen.reverse(); // chronological order for the provider
  return {
    messages: [
      { role: "system", content: systemPrompt },
      ...chosen,
      { role: "user", content: message },
    ],
    historyMessages: chosen.length,
    droppedMessages: candidates.length - chosen.length,
    truncated: candidates.length > chosen.length,
    estimatedPromptTokens: systemTokens + currentTokens + usedTokens,
  };
}

function toAppError(error) {
  const aiError = error instanceof AIError ? error : new AIError("AI_INTERNAL_ERROR");
  const appError = new AppError(aiError.code, {
    status: aiError.httpStatus,
    message: aiError.userMessage,
  });
  if (aiError.retryAfterSeconds) {
    appError.retryAfterSeconds = aiError.retryAfterSeconds;
  }
  return { aiError, appError };
}

/** The user + pending assistant pair is written in one transaction. */
function openTurn({ userId, conversation, message, requestId, title }) {
  return transaction(() => {
    if (!conversation) {
      const created = repo.insertConversation(userId, title);
      const ids = repo.insertOpeningMessages(created.id, message, requestId);
      return { conversation: created, assistantMessageId: ids.assistantMessageId };
    }
    const ids = repo.insertOpeningMessages(conversation.id, message, requestId);
    return { conversation, assistantMessageId: ids.assistantMessageId };
  });
}

/**
 * One chat turn. Returns the unified success envelope
 * { ok: true, data: { conversationId, messageId, content, model } }.
 */
export async function chat({ user, payload, ipHash = null }) {
  const startedAt = Date.now();
  assertPayloadShape(payload);
  const message = normalizeMessage(payload.message);
  const existing = resolveConversation(user.id, payload.conversationId);

  const snapshot = getGatewaySnapshot();
  const settings = readSettings(snapshot);
  if (!settings.chat_enabled) {
    throw new AppError("ai_chat_disabled", {
      status: 503,
      message: "AI chat is currently disabled.",
    });
  }

  if (!acquireChatSlot(user.id)) {
    throw new AppError("ai_chat_concurrent_limit", {
      status: 429,
      message: "You already have an AI request in progress. Please wait for it to finish.",
    });
  }

  const requestId = randomUUID();
  const quotaDay = quotaDayOf();
  const reservation = repo.reserveQuotaSlot({
    requestId,
    userId: user.id,
    conversationId: existing?.id ?? null,
    quotaDay,
    perUserLimit: settings.daily_requests_per_user,
    globalLimit: settings.daily_requests_global,
  });
  if (!reservation.ok) {
    releaseChatSlot(user.id);
    if (reservation.reason === "global_quota") {
      throw new AppError("ai_global_quota_exceeded", {
        status: 503,
        message: "The AI service has reached today's global limit. Please try again tomorrow.",
      });
    }
    throw quotaError("Your AI usage limit has been reached. Please try again later.");
  }

  let conversation = existing;
  let assistantMessageId = null;
  try {
    const context = buildContext({
      conversationId: conversation?.id ?? null,
      message,
      settings,
    });
    const opened = openTurn({
      userId: user.id,
      conversation,
      message,
      requestId,
      title: message.replace(/\s+/g, " ").slice(0, TITLE_MAX),
    });
    conversation = opened.conversation;
    assistantMessageId = opened.assistantMessageId;
    repo.linkReservationToConversation(requestId, conversation.id);
    const preparedAt = Date.now();

    const outcome = await completeChat({
      userId: user.id,
      conversationId: conversation.id,
      messages: context.messages,
      max_output_tokens: settings.max_output_tokens,
      requestId,
      ipHash,
      quotaDay,
    });

    const persistStartedAt = Date.now();
    repo.completeAssistantMessage({
      messageId: assistantMessageId,
      conversationId: conversation.id,
      content: outcome.content,
      modelRowId: outcome.model?.id ?? null,
      providerId: outcome.model?.provider_id ?? null,
      requestLogId: repo.findRequestLogId(requestId),
      usage: outcome.usage,
      latencyMs: outcome.latency_ms,
      policyId: snapshot.policy?.id ?? null,
    });
    repo.setReservationStatus(requestId, "committed");
    const persistMs = Date.now() - persistStartedAt;

    return {
      ok: true,
      data: {
        conversationId: conversation.public_id,
        messageId: String(assistantMessageId),
        content: outcome.content,
        model: outcome.model?.model_id ?? null,
        // Stage timings for the client (non-secret, no schema persistence):
        // total covers settings/quota/context/persist around the upstream call.
        timing: {
          prepare_ms: preparedAt - startedAt,
          upstream_ms: outcome.timing?.upstream_ms ?? outcome.latency_ms ?? null,
          connect_ms: outcome.timing?.connect_ms ?? null,
          ttfb_ms: outcome.timing?.ttfb_ms ?? null,
          persist_ms: persistMs,
          total_ms: Date.now() - startedAt,
        },
      },
    };
  } catch (error) {
    const { aiError, appError } = toAppError(error);
    if (assistantMessageId) {
      try {
        repo.failAssistantMessage({
          messageId: assistantMessageId,
          conversationId: conversation.id,
          error: aiError,
          // Telemetry fix (Phase 11): link the failed turn to its gateway
          // attempt logs so the Dashboard can show the real HTTP/latency row.
          requestLogId: repo.findRequestLogId(requestId),
        });
      } catch {
        /* never replace the original error */
      }
    }
    if (RELEASE_ON_ERROR.has(aiError.code)) {
      repo.setReservationStatus(requestId, "released", aiError.code);
    } else {
      repo.setReservationStatus(requestId, "failed", aiError.code);
    }
    throw appError;
  } finally {
    releaseChatSlot(user.id);
  }
}

export function listConversations({ userId, query = {} }) {
  const limit = clampInt(query.limit, config.aiChatConversationListLimit, 1, config.aiChatConversationListLimit);
  const rows = repo.listConversations(userId, limit);
  return { ok: true, conversations: rows.map(publicConversation), total: rows.length };
}

export function getConversation({ userId, publicId }) {
  if (!repo.isPublicId(publicId)) throw notFoundError("Conversation not found.");
  const row = repo.findConversationProjection(userId, publicId);
  if (!row) throw notFoundError("Conversation not found.");
  return { ok: true, conversation: publicConversation(row) };
}

export function deleteConversation({ userId, publicId }) {
  if (!repo.isPublicId(publicId)) throw notFoundError("Conversation not found.");
  const deleted = repo.deleteConversation(userId, publicId);
  if (!deleted) throw notFoundError("Conversation not found.");
  return { ok: true };
}

export function listMessages({ userId, publicId, query = {} }) {
  if (!repo.isPublicId(publicId)) throw notFoundError("Conversation not found.");
  const conversation = repo.findConversation(userId, publicId);
  if (!conversation) throw notFoundError("Conversation not found.");
  const limit = clampInt(query.limit, config.aiChatMessageListLimit, 1, config.aiChatMessageListLimit);
  const offset = clampInt(query.offset, 0, 0, 100000);
  const rows = repo.listMessages(conversation.id, limit, offset);
  return {
    ok: true,
    conversationId: publicId,
    messages: rows.map(publicMessage),
    total: repo.countConversationMessages(conversation.id),
    limit,
    offset,
  };
}
