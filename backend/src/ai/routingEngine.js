/**
 * Routing Engine (Phase 3).
 *
 * Explicit primary/fallback routing with bounded retries, total request
 * timeout, circuit breaker gating, and failover allowlist.
 *
 * Failover ONLY on: network failure, timeout, provider 503, explicitly
 * recoverable 429, and temporarily unavailable model. Never on 401, 403,
 * 400, quota exhaustion, content-policy rejection, or unexpected 500.
 *
 * Indeterminate network errors (timeout / socket reset after sending) are
 * flagged `ambiguous`. The logical request_id is forwarded as Idempotency-Key
 * and local usage accounting is deduplicated, but the Gateway never claims
 * that an upstream provider cannot double-bill an ambiguous attempt.
 */

import { config } from "../config/index.js";
import { AIError } from "./errors.js";
import { getAdapter } from "./adapters/index.js";
import {
  ensureProviderAvailable,
  prepareProviderCall,
  recordProviderFailure,
  recordProviderSuccess,
} from "./providerManager.js";

export const LOG_STATUS = Object.freeze({
  AI_PROVIDER_UNAVAILABLE: "failed",
  AI_PROVIDER_AUTH_ERROR: "failed",
  AI_MODEL_UNAVAILABLE: "failed",
  AI_REQUEST_TIMEOUT: "timeout",
  AI_RATE_LIMITED: "failed",
  AI_QUOTA_EXCEEDED: "failed",
  AI_INVALID_REQUEST: "failed",
  AI_INTERNAL_ERROR: "failed",
});

function buildAttemptRecord({ attempt, model, error, result }) {
  return {
    attempt,
    provider_id: model?.provider?.id ?? null,
    model_id: model?.id ?? null,
    protocol: model?.provider?.protocol ?? "openai-compatible",
    status: result ? "success" : LOG_STATUS[error?.code] || "failed",
    http_status: result?.http_status ?? error?.httpStatusFromProvider ?? null,
    error_code: error?.code ?? null,
    error_category: error?.category ?? "none",
    prompt_tokens: result?.usage?.prompt_tokens ?? 0,
    completion_tokens: result?.usage?.completion_tokens ?? 0,
    total_tokens: result?.usage?.total_tokens ?? 0,
    latency_ms: result?.latency_ms ?? null,
    is_fallback: false, // set by caller
    ambiguous: error?.ambiguous === true,
  };
}

/**
 * Runs the candidate chain in order. Returns
 * { ok: true, result, model, attempts, is_fallback, latency_ms } or throws
 * the final AIError with `.attempts` and `.requestId` attached.
 */
export async function routeCompletion({ routing, input, requestId, onAttempt = null }) {
  const started = Date.now();
  const deadline = started + config.aiGatewayTotalTimeoutMs;
  const maxRetries = config.aiGatewayMaxRetries;
  const candidates = routing.candidates;
  const attempts = [];
  let lastError = null;

  for (let index = 0; index < candidates.length; index += 1) {
    const model = candidates[index];
    const isFallback = index > 0 || routing.used_fallback_as_default;
    if (attempts.length >= maxRetries + 1) break;
    if (lastError && !lastError.retryable) break;

    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      lastError = new AIError("AI_REQUEST_TIMEOUT", {
        retryable: false,
        ambiguous: false,
        detail: "total_request_timeout",
      });
      break;
    }

    let prepared;
    const gateStarted = Date.now();
    try {
      await ensureProviderAvailable(model.provider);
      prepared = prepareProviderCall(model);
    } catch (error) {
      const aiError = error instanceof AIError ? error : new AIError("AI_INTERNAL_ERROR");
      const record = {
        ...buildAttemptRecord({ attempt: attempts.length + 1, model, error: aiError }),
        is_fallback: isFallback,
        // Telemetry fix (Phase 11): failed attempts must record their real
        // elapsed time instead of a NULL that renders as "0 ms".
        latency_ms: Date.now() - gateStarted,
      };
      attempts.push(record);
      if (onAttempt) onAttempt(record);
      lastError = aiError;
      if (!aiError.retryable || attempts.length >= maxRetries + 1) break;
      continue;
    }

    const adapter = getAdapter(model.provider.protocol);
    const timeoutMs = Math.min(
      remaining,
      routing.settings.request_timeout_ms,
      prepared.provider.timeout_ms || prepared.timeoutMs,
      config.aiGatewayTotalTimeoutMs
    );
    const attemptNo = attempts.length + 1;
    const attemptStarted = Date.now();
    try {
      const result = await adapter.complete({
        prepared,
        model,
        messages: input.messages,
        maxOutputTokens: input.maxOutputTokens ?? null,
        timeoutMs,
        requestId,
      });
      recordProviderSuccess(model.provider.id);
      const record = {
        ...buildAttemptRecord({ attempt: attemptNo, model, result }),
        is_fallback: isFallback,
        latency_ms: result.latency_ms,
      };
      attempts.push(record);
      if (onAttempt) onAttempt(record);
      return {
        ok: true,
        result,
        model: {
          id: model.id,
          model_id: model.model_id,
          display_name: model.display_name,
          provider_id: model.provider.id,
          provider_name: model.provider.name,
          protocol: model.provider.protocol,
          is_fallback: isFallback,
        },
        attempts,
        is_fallback: isFallback,
        latency_ms: Date.now() - started,
      };
    } catch (error) {
      const aiError = error instanceof AIError ? error : new AIError("AI_INTERNAL_ERROR");
      if (aiError.retryable) recordProviderFailure(model.provider.id, aiError);
      const record = {
        ...buildAttemptRecord({ attempt: attemptNo, model, error: aiError }),
        is_fallback: isFallback,
        // Telemetry fix (Phase 11): a timed-out/failed upstream call must
        // still record how long it actually ran (prod incident showed "0 ms").
        latency_ms: Date.now() - attemptStarted,
      };
      attempts.push(record);
      if (onAttempt) onAttempt(record);
      lastError = aiError;
      if (!aiError.retryable || attempts.length >= maxRetries + 1) break;
      // Ambiguous transport failure on the last candidate: never resend the
      // same logical request speculatively.
      if (index === candidates.length - 1 && aiError.ambiguous) break;
    }
  }

  const finalError =
    lastError ||
    new AIError("AI_PROVIDER_UNAVAILABLE", {
      retryable: false,
      detail: "no_schedulable_candidate",
    });
  finalError.attempts = attempts;
  finalError.requestId = requestId;
  finalError.latencyMs = Date.now() - started;
  throw finalError;
}
