/**
 * AI Gateway — the single entry point for AI completions (Phase 3).
 *
 * Flow: User AI API → AI Gateway → Routing Engine → Provider Manager →
 * Adapter → NJFU AI Hub → unified response.
 *
 * Business code MUST call completeChat() and MUST NOT import adapters,
 * perform provider HTTP calls, or decrypt provider credentials directly.
 */

import { randomUUID } from "node:crypto";
import { config } from "../config/index.js";
import * as gatewayRepo from "../repositories/aiGateway.js";
import { AIError } from "./errors.js";
import { getGatewaySnapshot } from "./snapshot.js";
import { normalizeChatInput, resolveRouting } from "./modelManager.js";
import { routeCompletion, routeCompletionStream } from "./routingEngine.js";
import { getAiConfigCacheStats } from "./configCache.js";
import { getCircuitStates } from "./providerManager.js";
import {
  evaluateTokenStatus,
  quotaTimeInfo,
  resolveQuotaPolicy,
  usedRequestEventsForDay,
} from "./quota.js";
import { resolveUsage } from "./usage.js";

function publicAttempt(attempt) {
  return {
    attempt: attempt.attempt,
    provider_id: attempt.provider_id,
    model_id: attempt.model_id,
    protocol: attempt.protocol,
    status: attempt.status,
    http_status: attempt.http_status,
    error_code: attempt.error_code,
    error_category: attempt.error_category,
    latency_ms: attempt.latency_ms,
    is_fallback: attempt.is_fallback,
    ambiguous_outcome: attempt.ambiguous,
  };
}

function checkUserQuota(userId, settings, quotaDay) {
  if (userId == null) return;
  const policy = resolveQuotaPolicy(userId, settings);
  if (policy.mode === "disabled") {
    throw new AIError("AI_QUOTA_EXCEEDED", {
      retryable: false,
      detail: "user_ai_disabled",
      userMessage: "Your access to the Nexora AI assistant has been disabled. Please contact support.",
    });
  }
  if (policy.mode === "unlimited") return;

  const tokens = evaluateTokenStatus(userId, {
    day: quotaDay,
    policy,
    currentDay: quotaDay,
    materialize: true,
  });
  if (tokens.balance <= 0) {
    if (tokens.debt > 0) {
      throw new AIError("AI_QUOTA_EXCEEDED", {
        retryable: false,
        detail: "token_debt",
        userMessage:
          "Your AI usage is paused while a previous token overage is repaid from your daily allowance.",
      });
    }
    throw new AIError("AI_QUOTA_EXCEEDED", {
      retryable: false,
      detail: "token_quota_exhausted",
      userMessage: "Your daily AI token allowance has been used up. Please try again after the daily reset.",
    });
  }
  if (policy.daily_requests_limit != null) {
    const usedRequests = usedRequestEventsForDay(userId, quotaDay);
    if (usedRequests >= policy.daily_requests_limit) {
      throw new AIError("AI_QUOTA_EXCEEDED", { detail: "daily_quota_exceeded" });
    }
  }
}

function startQuotaDay(request) {
  if (request.quotaDay) return request.quotaDay;
  return quotaTimeInfo().day;
}

/**
 * Executes one logical AI completion request.
 *
 * @param {object} request
 * @param {number} [request.userId] authenticated user id (quota enforcement)
 * @param {number} [request.conversationId]
 * @param {Array<{role:string,content:string}>} request.messages
 * @param {number} [request.max_output_tokens]
 * @param {string} [request.requestId] stable idempotency key across retries
 * @param {string} [request.ipHash]
 * @param {string} [request.quotaDay] UTC YYYY-MM-DD (tests)
 */
export async function completeChat(request = {}) {
  const requestId = request.requestId || randomUUID();
  const quotaDay = startQuotaDay(request);
  const requestMessages = Array.isArray(request.messages) ? request.messages : [];
  try {
    const snapshot = getGatewaySnapshot();
    const routing = resolveRouting(snapshot);
    if (!routing.settings.chat_enabled) {
      throw new AIError("AI_PROVIDER_UNAVAILABLE", {
        retryable: false,
        detail: "ai_globally_disabled",
        userMessage: "AI chat is currently disabled.",
      });
    }
    if (!routing.scheduling_enabled) {
      throw new AIError("AI_MODEL_UNAVAILABLE", {
        retryable: false,
        detail: "no_schedulable_model",
        userMessage: "No AI model is currently available.",
      });
    }

    const input = normalizeChatInput(request, routing);
    checkUserQuota(request.userId, routing.settings, quotaDay);

    const outcome = await routeCompletion({ routing, input, requestId });
    const resolved = resolveUsage({
      reported: outcome.result.usage,
      messages: input.messages,
      content: outcome.result.content,
    });
    gatewayRepo.recordGatewayOutcome({
      requestId,
      userId: request.userId ?? null,
      conversationId: request.conversationId ?? null,
      attempts: outcome.attempts,
      outcome: { model: outcome.model, usage: resolved.usage, usage_source: resolved.source },
      quotaDay,
    });
    return {
      ok: true,
      request_id: requestId,
      content: outcome.result.content,
      finish_reason: outcome.result.finish_reason,
      model: outcome.model,
      usage: resolved.usage,
      usage_source: resolved.source,
      attempts: outcome.attempts.map(publicAttempt),
      latency_ms: outcome.latency_ms,
      timing: {
        upstream_ms: outcome.latency_ms,
        connect_ms: outcome.result.connect_ms ?? null,
        ttfb_ms: outcome.result.ttfb_ms ?? null,
      },
      ambiguous_outcome: false,
    };
  } catch (error) {
    const aiError = error instanceof AIError ? error : new AIError("AI_INTERNAL_ERROR");
    const partialContent =
      typeof aiError.partialContent === "string" ? aiError.partialContent : "";
    let failureUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    let failureSource = aiError.ambiguous ? "uncertain" : "not_billed";
    if (partialContent.length > 0) {
      const estimated = resolveUsage({
        reported: null,
        messages: requestMessages,
        content: partialContent,
        partial: true,
      });
      failureUsage = estimated.usage;
      failureSource = estimated.source;
    }
    gatewayRepo.recordGatewayOutcome({
      requestId,
      userId: request.userId ?? null,
      conversationId: request.conversationId ?? null,
      attempts: aiError.attempts || [],
      outcome: null,
      error: aiError,
      quotaDay,
      usage: failureUsage,
      usageSource: failureSource,
    });
    aiError.requestId = requestId;
    throw aiError;
  }
}

/**
 * Streaming variant of completeChat (Phase 16). Deltas are forwarded live via
 * hooks; the ledger is recorded once, when the stream reaches its final state.
 *
 * @param {object} request same fields as completeChat
 * @param {object} hooks { onDelta, onFirstDelta, signal }
 */
export async function completeChatStream(request = {}, hooks = {}) {
  const requestId = request.requestId || randomUUID();
  const quotaDay = startQuotaDay(request);
  const requestMessages = Array.isArray(request.messages) ? request.messages : [];
  try {
    if (!config.aiChatStreamEnabled) {
      throw new AIError("AI_INVALID_REQUEST", {
        retryable: false,
        detail: "streaming_disabled",
        userMessage: "AI streaming is not enabled.",
      });
    }
    const snapshot = getGatewaySnapshot();
    const routing = resolveRouting(snapshot);
    if (!routing.settings.chat_enabled) {
      throw new AIError("AI_PROVIDER_UNAVAILABLE", {
        retryable: false,
        detail: "ai_globally_disabled",
        userMessage: "AI chat is currently disabled.",
      });
    }
    if (!routing.scheduling_enabled) {
      throw new AIError("AI_MODEL_UNAVAILABLE", {
        retryable: false,
        detail: "no_schedulable_model",
        userMessage: "No AI model is currently available.",
      });
    }

    const input = normalizeChatInput(request, routing);
    checkUserQuota(request.userId, routing.settings, quotaDay);

    const outcome = await routeCompletionStream({
      routing,
      input,
      requestId,
      signal: hooks.signal,
      onDelta: hooks.onDelta,
      onFirstDelta: hooks.onFirstDelta,
    });
    const resolved = resolveUsage({
      reported: outcome.result.usage,
      messages: input.messages,
      content: outcome.result.content,
    });
    gatewayRepo.recordGatewayOutcome({
      requestId,
      userId: request.userId ?? null,
      conversationId: request.conversationId ?? null,
      attempts: outcome.attempts,
      outcome: { model: outcome.model, usage: resolved.usage, usage_source: resolved.source },
      quotaDay,
    });
    return {
      ok: true,
      request_id: requestId,
      content: outcome.result.content,
      reasoning_content: outcome.result.reasoning_content ?? null,
      finish_reason: outcome.result.finish_reason,
      model: outcome.model,
      usage: resolved.usage,
      usage_source: resolved.source,
      attempts: outcome.attempts.map(publicAttempt),
      latency_ms: outcome.latency_ms,
      timing: {
        upstream_ms: outcome.latency_ms,
        connect_ms: outcome.result.connect_ms ?? null,
        ttfb_ms: outcome.result.ttfb_ms ?? null,
        first_delta_ms: outcome.result.first_delta_ms ?? null,
      },
      ambiguous_outcome: false,
    };
  } catch (error) {
    const aiError = error instanceof AIError ? error : new AIError("AI_INTERNAL_ERROR");
    const partialContent =
      typeof aiError.partialContent === "string" ? aiError.partialContent : "";
    let failureUsage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    let failureSource = aiError.ambiguous ? "uncertain" : "not_billed";
    if (partialContent.length > 0) {
      const estimated = resolveUsage({
        reported: null,
        messages: requestMessages,
        content: partialContent,
        partial: true,
      });
      failureUsage = estimated.usage;
      failureSource = estimated.source;
    }
    gatewayRepo.recordGatewayOutcome({
      requestId,
      userId: request.userId ?? null,
      conversationId: request.conversationId ?? null,
      attempts: aiError.attempts || [],
      outcome: null,
      error: aiError,
      quotaDay,
      usage: failureUsage,
      usageSource: failureSource,
    });
    aiError.requestId = requestId;
    throw aiError;
  }
}

/** Safe operational snapshot for diagnostics (never includes keys or bodies). */
export function getGatewayDiagnostics() {
  const routing = resolveRouting(getGatewaySnapshot());
  return {
    chat_enabled: routing.settings.chat_enabled,
    scheduling_enabled: routing.scheduling_enabled,
    effective_default_model_id: routing.effective_default_model_id,
    effective_fallback_model_id: routing.effective_fallback_model_id,
    used_fallback_as_default: routing.used_fallback_as_default,
    max_retries: config.aiGatewayMaxRetries,
    total_timeout_ms: config.aiGatewayTotalTimeoutMs,
    cache: getAiConfigCacheStats(),
    circuits: getCircuitStates(),
  };
}
