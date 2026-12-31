/**
 * Unified AI Gateway error taxonomy (Phase 3).
 *
 * Every error surfaced by the Gateway is an AIError with a stable code from
 * AI_ERROR_CODES. Upstream response bodies, exception stacks, credentials and
 * internal file paths never appear in toPublicJSON(); callers may only expose
 * the safe user-facing message and non-sensitive flags.
 */

import { transportLayer } from "../utils/aiUrlGuard.js";

export const AI_ERROR_CODES = Object.freeze([
  "AI_PROVIDER_UNAVAILABLE",
  "AI_PROVIDER_AUTH_ERROR",
  "AI_MODEL_UNAVAILABLE",
  "AI_REQUEST_TIMEOUT",
  "AI_RATE_LIMITED",
  "AI_QUOTA_EXCEEDED",
  "AI_INVALID_REQUEST",
  "AI_INTERNAL_ERROR",
]);

const DEFINITIONS = Object.freeze({
  AI_PROVIDER_UNAVAILABLE: {
    category: "network",
    httpStatus: 502,
    retryable: false,
    userMessage: "The AI service is temporarily unavailable. Please try again later.",
  },
  AI_PROVIDER_AUTH_ERROR: {
    category: "auth",
    httpStatus: 502,
    retryable: false,
    userMessage: "The AI service could not be authenticated. Please contact support.",
  },
  AI_MODEL_UNAVAILABLE: {
    category: "upstream",
    httpStatus: 503,
    retryable: true,
    userMessage: "The requested AI model is temporarily unavailable.",
  },
  AI_REQUEST_TIMEOUT: {
    category: "timeout",
    httpStatus: 504,
    retryable: true,
    userMessage: "The AI request timed out. Please try again.",
  },
  AI_RATE_LIMITED: {
    category: "rate_limit",
    httpStatus: 429,
    retryable: false,
    userMessage: "The AI service is busy. Please wait a moment and try again.",
  },
  AI_QUOTA_EXCEEDED: {
    category: "rate_limit",
    httpStatus: 429,
    retryable: false,
    userMessage: "Your AI usage limit has been reached. Please try again later.",
  },
  AI_INVALID_REQUEST: {
    category: "validation",
    httpStatus: 400,
    retryable: false,
    userMessage: "The AI request could not be processed. Please check your input.",
  },
  AI_INTERNAL_ERROR: {
    category: "internal",
    httpStatus: 500,
    retryable: false,
    userMessage: "An internal AI error occurred. Please try again later.",
  },
});

export class AIError extends Error {
  constructor(code, options = {}) {
    const definition = DEFINITIONS[code];
    if (!definition) throw new Error(`Unknown AI error code: ${code}`);
    super(options.message || definition.userMessage);
    this.name = "AIError";
    this.code = code;
    this.category = options.category || definition.category;
    this.httpStatus = options.httpStatus || definition.httpStatus;
    this.retryable = options.retryable ?? definition.retryable;
    // `ambiguous` = the upstream may have received/processed the request even
    // though no usable response arrived. Never promise zero double billing.
    this.ambiguous = options.ambiguous === true;
    this.userMessage = options.userMessage || definition.userMessage;
    this.detail = options.detail ?? null; // internal telemetry only
    this.cause = options.cause ?? null;
    this.retryAfterSeconds = options.retryAfterSeconds ?? null;
    this.httpStatusFromProvider = options.httpStatusFromProvider ?? null;
  }

  /** Safe object for HTTP responses or User AI API serialization. */
  toPublicJSON() {
    return {
      code: this.code,
      message: this.userMessage,
      category: this.category,
      retryable: this.retryable,
      ambiguous_outcome: this.ambiguous,
    };
  }

  /** Row-compatible fields for ai_request_logs. */
  toLogFields() {
    return {
      error_code: this.code,
      error_category: this.category,
      http_status: this.httpStatusFromProvider,
    };
  }
}

export function isAIError(value) {
  return value instanceof AIError;
}

function parseRetryAfter(header) {
  if (typeof header !== "string" || !header.trim()) return null;
  const seconds = Number.parseInt(header.trim(), 10);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds : null;
}

const RECOVERABLE_429_CODES = new Set([
  "rate_limit_exceeded",
  "ratelimit_exceeded",
  "temporary_overload",
  "temporarily_overloaded",
  "retry_later",
]);

function extractErrorSignal(body) {
  if (typeof body !== "string" || body.trim() === "") return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

function signalText(parsed) {
  if (!parsed || typeof parsed !== "object") return "";
  const err = parsed.error && typeof parsed.error === "object" ? parsed.error : parsed;
  return [err.code, err.type, err.message, parsed.code, parsed.type]
    .filter((v) => typeof v === "string")
    .join(" ")
    .toLowerCase();
}

/**
 * Maps an upstream HTTP status (+ optional body/headers) to a unified AIError.
 * Only explicitly recoverable 429s are marked retryable; 401, 403, 400, quota
 * and content-policy rejections are never retried or failed over.
 */
export function classifyUpstreamResponse({ status, body = "", headers = {} }) {
  const parsed = extractErrorSignal(body);
  const text = signalText(parsed);
  const base = { httpStatusFromProvider: status, detail: `upstream_http_${status}` };

  if (status === 401 || status === 403) {
    if (/quota|credit|balance|insufficient|billing|额度|余额/.test(text)) {
      return new AIError("AI_QUOTA_EXCEEDED", { ...base, category: "rate_limit", httpStatus: 429 });
    }
    return new AIError("AI_PROVIDER_AUTH_ERROR", base);
  }
  if (status === 402) {
    return new AIError("AI_QUOTA_EXCEEDED", { ...base, category: "rate_limit", httpStatus: 429 });
  }
  if (status === 429) {
    const retryAfterSeconds = parseRetryAfter(headers["retry-after"] || headers["Retry-After"]);
    const code = String(parsed?.error?.code ?? parsed?.code ?? "").toLowerCase();
    const explicitRecoverable =
      retryAfterSeconds !== null ||
      RECOVERABLE_429_CODES.has(code) ||
      /retry[-_ ]later|try[-_ ]again|temporarily|temporary/.test(text);
    return new AIError("AI_RATE_LIMITED", {
      ...base,
      retryable: explicitRecoverable,
      retryAfterSeconds,
    });
  }
  if (status === 400 || status === 422) {
    if (/content[-_ ]?(policy|filter|safety)|moderation|policy[-_ ]violation/.test(text)) {
      return new AIError("AI_INVALID_REQUEST", { ...base, detail: "content_policy_rejected" });
    }
    return new AIError("AI_INVALID_REQUEST", base);
  }
  if (status === 404) {
    if (/model|not[-_ ]found/.test(text)) {
      return new AIError("AI_MODEL_UNAVAILABLE", { ...base, retryable: true });
    }
    return new AIError("AI_PROVIDER_UNAVAILABLE", base);
  }
  if (status === 408 || status === 504) {
    return new AIError("AI_REQUEST_TIMEOUT", { ...base, retryable: true });
  }
  if (status === 503) {
    const modelUnavailable = /model|capacity/.test(text);
    return new AIError(modelUnavailable ? "AI_MODEL_UNAVAILABLE" : "AI_PROVIDER_UNAVAILABLE", {
      ...base,
      retryable: true,
    });
  }
  if (status === 502) {
    return new AIError("AI_PROVIDER_UNAVAILABLE", { ...base, retryable: true });
  }
  if (status >= 500) {
    // Unexpected upstream 500 is NOT in the automatic failover allowlist.
    return new AIError("AI_PROVIDER_UNAVAILABLE", { ...base, retryable: false });
  }
  return new AIError("AI_INTERNAL_ERROR", base);
}

/** Maps SSRF / transport failures from aiUrlGuard into unified errors. */
export function classifyTransportError(error) {
  if (isAIError(error)) return error;
  if (error?.code === "ai_provider_timeout") {
    return new AIError("AI_REQUEST_TIMEOUT", {
      retryable: true,
      ambiguous: true,
      detail: "transport_timeout",
    });
  }
  if (error?.code === "ai_provider_url_blocked") {
    return new AIError("AI_INTERNAL_ERROR", {
      category: "internal",
      retryable: false,
      detail: "provider_url_blocked",
    });
  }
  // Connection refused / DNS / TLS / socket reset: the request may or may not
  // have reached the provider; mark ambiguous and never claim zero double billing.
  // Preserve the transport layer (dns/tcp/tls) classified by aiUrlGuard; raw
  // errors without a pre-classified layer are classified from their codes.
  return new AIError("AI_PROVIDER_UNAVAILABLE", {
    retryable: true,
    ambiguous: true,
    detail: `transport_failure:${error?.details?.layer ?? transportLayer(error)}`,
  });
}
