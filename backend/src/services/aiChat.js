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
import { completeChat, completeChatStream } from "../ai/gateway.js";
import { readSettings } from "../ai/modelManager.js";
import { getGatewaySnapshot } from "../ai/snapshot.js";
import { acquireChatSlot, releaseChatSlot } from "../ai/chatConcurrency.js";
import * as quota from "../ai/quota.js";
import {
  buildReferenceMessage,
  planSupportResponse,
  publicPlan,
  resolveSystemPrompt,
} from "../ai/knowledge.js";
import * as gatewayRepo from "../repositories/aiGateway.js";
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

/** Maps a quota admission refusal to a stable, user-safe error envelope. */
function quotaFailure(reason, reservation, userId, settings) {
  const retryAfter = reservation?.time?.secondsUntilReset ?? null;
  let error;
  switch (reason) {
    case "user_disabled":
      error = new AppError("ai_user_disabled", {
        status: 403,
        message:
          "Your access to the Nexora AI assistant has been disabled. Please contact support.",
      });
      break;
    case "token_debt": {
      error = new AppError("ai_token_debt", {
        status: 429,
        message:
          "Your AI usage is paused while a previous token overage is repaid from your daily allowance.",
      });
      error.retryAfterSeconds = retryAfter;
      const allowance = Math.max(1, Number(reservation?.tokenStatus?.allowance ?? 1));
      const debt = Math.max(1, Number(reservation?.tokenStatus?.debt ?? 1));
      error.debtRecovery = {
        debt_tokens: debt,
        days_until_clear: Math.max(1, Math.ceil(debt / allowance)),
      };
      break;
    }
    case "token_quota":
      error = new AppError("ai_quota_tokens", {
        status: 429,
        message:
          "You have used today's AI token allowance. Please try again after the daily reset.",
      });
      error.retryAfterSeconds = retryAfter;
      break;
    case "global_quota":
      error = new AppError("ai_global_quota_exceeded", {
        status: 503,
        message: "The AI service has reached today's global limit. Please try again tomorrow.",
      });
      break;
    default:
      error = new AppError("ai_quota_exceeded", {
        status: 429,
        message: "Your AI usage limit has been reached. Please try again later.",
      });
      error.retryAfterSeconds = retryAfter;
      break;
  }
  error.quota = safeQuotaStatus(userId, settings);
  return error;
}

/** Server-authoritative quota snapshot; never throws into the request path. */
function safeQuotaStatus(userId, settings) {
  try {
    return quota.getUserQuotaStatus(userId, { settings });
  } catch {
    return null;
  }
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
export function buildContext({ conversationId, message, settings, references = null }) {
  const systemPrompt = resolveSystemPrompt();
  const referenceMessage =
    Array.isArray(references) && references.length > 0
      ? buildReferenceMessage(references)
      : null;
  const systemTokens = estimateTokens(systemPrompt);
  const referenceTokens = referenceMessage ? estimateTokens(referenceMessage) : 0;
  const currentTokens = estimateTokens(message);
  const available =
    settings.default_context_length - systemTokens - referenceTokens - currentTokens - 16;
  const historyCap = Math.max(
    0,
    config.aiChatMaxContextMessages - (referenceMessage ? 1 : 0)
  );
  const candidates = conversationId
    ? repo.recentHistory(conversationId, config.aiChatMaxContextMessages)
    : [];

  const chosen = [];
  let usedTokens = 0;
  // Walk newest -> oldest, keep the most recent bounded window.
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    const row = candidates[index];
    const cost = estimateTokens(row.content);
    if (usedTokens + cost > available || chosen.length >= historyCap) {
      break;
    }
    usedTokens += cost;
    chosen.push({ role: row.role, content: row.content });
  }
  chosen.reverse(); // chronological order for the provider
  return {
    messages: [
      { role: "system", content: systemPrompt },
      // Retrieved knowledge is passed as labelled, untrusted reference data —
      // never as a system message, so it can never override the instructions.
      ...(referenceMessage ? [{ role: "user", content: referenceMessage }] : []),
      ...chosen,
      { role: "user", content: message },
    ],
    historyMessages: chosen.length,
    droppedMessages: candidates.length - chosen.length,
    truncated: candidates.length > chosen.length,
    references: Array.isArray(references)
      ? references.map((hit) => ({ slug: hit.slug, title: hit.title }))
      : [],
    estimatedPromptTokens:
      systemTokens + referenceTokens + currentTokens + usedTokens,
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
  let reservation;
  try {
    // Single atomic admission: policy -> request bucket -> token debt/balance
    // -> global cap -> reservation row with the policy snapshot + quota day.
    reservation = quota.reserveQuotaSlot({
      requestId,
      userId: user.id,
      conversationId: existing?.id ?? null,
      settings,
    });
  } catch (error) {
    releaseChatSlot(user.id);
    throw error;
  }
  if (!reservation.ok) {
    releaseChatSlot(user.id);
    throw quotaFailure(reservation.reason, reservation, user.id, settings);
  }
  const quotaDay = reservation.quotaDay;

  let conversation = existing;
  let assistantMessageId = null;
  try {
    const plan = planSupportResponse(message);
    const context =
      plan.action === "generate"
        ? buildContext({
            conversationId: conversation?.id ?? null,
            message,
            settings,
            references: plan.references,
          })
        : null;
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

    // Deterministic support responses (out of scope / human handoff /
    // no verified knowledge) are persisted like any other turn but never
    // reach the provider and consume zero tokens. The request still counts
    // once against the request bucket, exactly like any other message.
    if (plan.action === "reply") {
      repo.completeAssistantMessage({
        messageId: assistantMessageId,
        conversationId: conversation.id,
        content: plan.reply,
        modelRowId: null,
        providerId: null,
        requestLogId: null,
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        latencyMs: 0,
        policyId: snapshot.policy?.id ?? null,
      });
      quota.settleReservation(requestId, {
        status: "committed",
        usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
        usageSource: "deterministic",
      });
      return {
        ok: true,
        data: {
          conversationId: conversation.public_id,
          messageId: String(assistantMessageId),
          content: plan.reply,
          model: null,
          support: publicPlan(plan),
          quota: safeQuotaStatus(user.id, settings),
          timing: {
            prepare_ms: preparedAt - startedAt,
            upstream_ms: 0,
            connect_ms: null,
            ttfb_ms: null,
            persist_ms: Date.now() - preparedAt,
            total_ms: Date.now() - startedAt,
          },
        },
      };
    }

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
    quota.settleReservation(requestId, {
      status: "committed",
      usage: outcome.usage,
      usageSource: outcome.usage_source ?? "provider",
    });
    const persistMs = Date.now() - persistStartedAt;

    return {
      ok: true,
      data: {
        conversationId: conversation.public_id,
        messageId: String(assistantMessageId),
        content: outcome.content,
        model: outcome.model?.model_id ?? null,
        support: publicPlan(plan),
        quota: safeQuotaStatus(user.id, settings),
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
    // The gateway records the usage event for the failed attempt (provider
    // usage if known, otherwise a labelled estimate). Charge whatever the
    // ledger says was actually consumed so a failure can never hide consumption.
    const usageEvent = repo.findUsageEventByRequest(requestId);
    const settledUsage = usageEvent
      ? {
          prompt_tokens: usageEvent.prompt_tokens ?? 0,
          completion_tokens: usageEvent.completion_tokens ?? 0,
          total_tokens: usageEvent.total_tokens ?? 0,
        }
      : null;
    const usageSource = usageEvent?.usage_source ?? null;
    if (RELEASE_ON_ERROR.has(aiError.code)) {
      quota.settleReservation(requestId, {
        status: "released",
        reason: aiError.code,
        usage: settledUsage,
        usageSource: usageSource ?? aiError.code,
      });
    } else {
      quota.settleReservation(requestId, {
        status: "failed",
        reason: aiError.code,
        usage: settledUsage,
        usageSource,
      });
    }
    if (appError.code === "ai_quota_exceeded" || appError.code === "AI_QUOTA_EXCEEDED") {
      appError.quota = safeQuotaStatus(user.id, settings);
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

// --- Streaming chat (Phase 16) ----------------------------------------------

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TRUNCATED_CODE = "AI_STREAM_TRUNCATED";

/**
 * One streaming chat turn. Mirrors chat() exactly for quota reservation,
 * turn opening and terminal persistence — the only difference is that
 * assistant deltas are forwarded live through onEvent({type,data}) instead
 * of arriving as one JSON envelope.
 *
 * Terminal-state handling (Feasibility Report §4 scenarios):
 *   - complete          -> persist + committed + usage event (via Gateway)
 *   - client cancel     -> failed empty message + released reservation
 *   - ambiguous, partial content -> message completed with
 *     AI_STREAM_TRUNCATED marker, reservation left pending for the
 *     Phase 8A recovery sweep
 *   - ambiguous, no content -> failed empty message, reservation left pending
 *   - clean failure     -> identical to chat()
 */
export async function chatStream({ user, payload, ipHash = null, signal = null, onEvent = null }) {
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
  let reservation;
  try {
    reservation = quota.reserveQuotaSlot({
      requestId,
      userId: user.id,
      conversationId: existing?.id ?? null,
      settings,
    });
  } catch (error) {
    releaseChatSlot(user.id);
    throw error;
  }
  if (!reservation.ok) {
    releaseChatSlot(user.id);
    throw quotaFailure(reservation.reason, reservation, user.id, settings);
  }
  const quotaDay = reservation.quotaDay;

  let conversation = existing;
  let assistantMessageId = null;
  const ZERO_USAGE = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
  try {
    const plan = planSupportResponse(message);
    const context =
      plan.action === "generate"
        ? buildContext({
            conversationId: conversation?.id ?? null,
            message,
            settings,
            references: plan.references,
          })
        : null;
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

    onEvent?.({
      type: "message_start",
      data: {
        request_id: requestId,
        conversation_id: conversation.public_id,
        message_id: String(assistantMessageId),
      },
    });

    if (plan.action === "reply") {
      repo.completeAssistantMessage({
        messageId: assistantMessageId,
        conversationId: conversation.id,
        content: plan.reply,
        modelRowId: null,
        providerId: null,
        requestLogId: null,
        usage: ZERO_USAGE,
        latencyMs: 0,
        policyId: snapshot.policy?.id ?? null,
      });
      quota.settleReservation(requestId, {
        status: "committed",
        usage: ZERO_USAGE,
        usageSource: "deterministic",
      });
      onEvent?.({
        type: "message_complete",
        data: {
          message_id: String(assistantMessageId),
          conversation_id: conversation.public_id,
          finish_reason: "stop",
          usage: ZERO_USAGE,
          support: publicPlan(plan),
          timing: {
            prepare_ms: preparedAt - startedAt,
            upstream_ms: 0,
            connect_ms: null,
            ttfb_ms: null,
            first_delta_ms: null,
            persist_ms: Date.now() - preparedAt,
            total_ms: Date.now() - startedAt,
          },
          truncated: false,
        },
      });
      return { ok: true, request_id: requestId };
    }

    const outcome = await completeChatStream(
      {
        userId: user.id,
        conversationId: conversation.id,
        messages: context.messages,
        max_output_tokens: settings.max_output_tokens,
        requestId,
        ipHash,
        quotaDay,
      },
      {
        signal,
        onDelta: (text) => onEvent?.({ type: "content_delta", data: { text } }),
        onFirstDelta: () => onEvent?.({ type: "first_delta", data: {} }),
      }
    );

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
    quota.settleReservation(requestId, {
      status: "committed",
      usage: outcome.usage,
      usageSource: outcome.usage_source ?? "provider",
    });
    const persistMs = Date.now() - persistStartedAt;

    onEvent?.({
      type: "message_complete",
      data: {
        message_id: String(assistantMessageId),
        conversation_id: conversation.public_id,
        finish_reason: outcome.finish_reason,
        usage: outcome.usage,
        support: publicPlan(plan),
        timing: {
          prepare_ms: preparedAt - startedAt,
          upstream_ms: outcome.timing?.upstream_ms ?? outcome.latency_ms ?? null,
          connect_ms: outcome.timing?.connect_ms ?? null,
          ttfb_ms: outcome.timing?.ttfb_ms ?? null,
          first_delta_ms: outcome.timing?.first_delta_ms ?? null,
          persist_ms: persistMs,
          total_ms: Date.now() - startedAt,
        },
        truncated: false,
      },
    });
    return { ok: true, request_id: requestId };
  } catch (error) {
    // A failed/cancelled turn may still have consumed tokens downstream (the
    // gateway recorded the ledger row with provider usage or a labelled
    // estimate). Never treat a client disconnect as "provider consumed nothing".
    const usageEvent = repo.findUsageEventByRequest(requestId);
    const settledUsage = usageEvent
      ? {
          prompt_tokens: usageEvent.prompt_tokens ?? 0,
          completion_tokens: usageEvent.completion_tokens ?? 0,
          total_tokens: usageEvent.total_tokens ?? 0,
        }
      : null;
    const usageSource = usageEvent?.usage_source ?? null;

    // Client cancellation: the user stopped the turn. Explicit, non-ambiguous
    // outcome — cancelled empty message + released reservation; any partial
    // consumption recorded by the gateway is still charged to the token bucket.
    if (signal?.aborted) {
      try {
        repo.cancelAssistantMessage({
          messageId: assistantMessageId,
          conversationId: conversation.id,
          requestLogId: repo.findRequestLogId(requestId),
        });
        quota.settleReservation(requestId, {
          status: "released",
          reason: "client_cancelled",
          usage: settledUsage,
          usageSource: usageSource ?? "client_cancelled",
        });
      } catch (cleanupError) {
        // Never mask the cancel path; the recovery sweep settles any residue.
        console.error("ai_chat_stream: cancel cleanup failed:", cleanupError?.message);
      }
      onEvent?.({ type: "cancelled", data: { message_id: String(assistantMessageId) } });
      return { ok: true, cancelled: true, request_id: requestId };
    }

    const { aiError, appError } = toAppError(error);
    appError.streamDetails = {
      code: aiError.code,
      retryable: aiError.retryable,
      ambiguous: aiError.ambiguous,
    };
    if (appError.code === "AI_QUOTA_EXCEEDED") {
      appError.quota = safeQuotaStatus(user.id, settings);
    }
    const detail = String(aiError.detail ?? "");
    const partialContent = typeof error.partialContent === "string" ? error.partialContent : "";

    if (detail.startsWith("stream_premature_close")) {
      if (partialContent.length > 0) {
        // Ambiguous with partial content: keep what the user already saw.
        try {
          repo.completeAssistantMessage({
            messageId: assistantMessageId,
            conversationId: conversation.id,
            content: partialContent,
            modelRowId: null,
            providerId: null,
            requestLogId: repo.findRequestLogId(requestId),
            usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
            latencyMs: error.latencyMs ?? null,
            policyId: snapshot.policy?.id ?? null,
            errorCode: TRUNCATED_CODE,
          });
          // Reservation deliberately stays pending: the upstream may still
          // have completed/billed the turn and the gateway already recorded an
          // estimated (usage_source=estimated_partial) ledger row. The Phase 8A
          // recovery sweep settles the reservation from that evidence; the
          // estimated tokens already count against today's token bucket.
        } catch {
          /* fall through to the generic failure path */
        }
        onEvent?.({
          type: "message_complete",
          data: {
            message_id: String(assistantMessageId),
            conversation_id: conversation.public_id,
            finish_reason: null,
            usage: settledUsage,
            usage_source: usageSource,
            timing: { total_ms: Date.now() - startedAt },
            truncated: true,
          },
        });
        return { ok: true, truncated: true, request_id: requestId };
      }
      // Ambiguous with no content: keep the reservation pending for recovery.
      try {
        repo.failAssistantMessage({
          messageId: assistantMessageId,
          conversationId: conversation.id,
          error: aiError,
          requestLogId: repo.findRequestLogId(requestId),
        });
      } catch {
        /* never replace the original error */
      }
      throw appError;
    }

    if (assistantMessageId) {
      try {
        repo.failAssistantMessage({
          messageId: assistantMessageId,
          conversationId: conversation.id,
          error: aiError,
          requestLogId: repo.findRequestLogId(requestId),
        });
      } catch {
        /* never replace the original error */
      }
    }
    if (RELEASE_ON_ERROR.has(aiError.code)) {
      quota.settleReservation(requestId, {
        status: "released",
        reason: aiError.code,
        usage: settledUsage,
        usageSource: usageSource ?? aiError.code,
      });
    } else if (!aiError.ambiguous) {
      // Ambiguous non-stream failures (transport timeout after send) keep the
      // reservation pending so the recovery sweep can settle it with evidence.
      quota.settleReservation(requestId, {
        status: "failed",
        reason: aiError.code,
        usage: settledUsage,
        usageSource,
      });
    }
    throw appError;
  } finally {
    releaseChatSlot(user.id);
  }
}

/**
 * Server-authoritative quota state for the signed-in user. The chat panel
 * renders straight from this payload; it never computes limits client-side.
 */
export function getMyQuota({ user }) {
  const settings = readSettings(getGatewaySnapshot());
  const status = quota.getUserQuotaStatus(user.id, { settings });
  return {
    ...status,
    ok: true,
    chat_enabled: Boolean(settings.chat_enabled),
    can_send: Boolean(settings.chat_enabled) && !status.blocked,
  };
}

/**
 * Recovery/status lookup for one logical request (scoped to its owner).
 * `state` tells the frontend whether a manual retry may resend safely:
 *   completed  -> result already persisted (refresh messages; never resend)
 *   failed     -> terminal failure (clean retry allowed)
 *   released   -> cancelled / released (clean retry allowed)
 *   pending    -> ambiguous: the upstream may still be running (never resend)
 *   unknown    -> no trace of the request id
 */
export function getChatRequestStatus({ userId, requestId }) {
  if (typeof requestId !== "string" || !UUID_PATTERN.test(requestId)) {
    throw validationError({ message: "Invalid request id." });
  }
  const message = repo.findAssistantMessageByRequestId(userId, requestId);
  const reservation = repo.findReservationByRequestId(userId, requestId);
  // Terminal message states win; an unsettled reservation always means the
  // frontend must not resend (the upstream may already have processed it).
  let state = "unknown";
  if (message?.status === "completed") {
    state = message.error_code === TRUNCATED_CODE ? "truncated" : "completed";
  } else if (message?.status === "cancelled") {
    state = "cancelled";
  } else if (reservation?.status === "released") {
    state = "released";
  } else if (reservation?.status === "reserved" || reservation?.status === "committed") {
    state = "pending";
  } else if (!message && !reservation) {
    state = "unknown";
  } else {
    state = "failed";
  }
  return {
    ok: true,
    request_id: requestId,
    state,
    reservation_status: reservation?.status ?? null,
    assistant_message_status: message?.status ?? null,
    error_code: message?.error_code ?? null,
    has_partial_content: Boolean(message?.content && message.content.length > 0),
  };
}
