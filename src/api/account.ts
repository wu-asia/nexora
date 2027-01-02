/**
 * Registered user account API client.
 *
 * Mirrors src/api/admin.ts in shape: credentials are carried by the HttpOnly
 * session cookie set by the server; this module never reads that cookie. The
 * CSRF token is returned once at login, held in memory and mirrored into
 * storage under its own key so it never collides with the admin token.
 *
 * The session cookie persists across tabs and browser restarts (Max-Age), so
 * the token must survive the same lifetime: sessionStorage is tab-scoped and
 * a new tab would restore the signed-in user without any CSRF token, making
 * every write fail with 403. sessionStorage is still preferred per tab, with
 * localStorage as the cross-tab fallback; logout clears both.
 *
 * Every function returns a discriminated result instead of throwing, because
 * every failure mode here is something the UI must render.
 */

import { getApiBaseUrl } from "../config/site";
import type { FeedbackType, TicketDetail, TicketStatus } from "./feedback";

const CSRF_KEY = "nexora.account.csrf";
const TIMEOUT_MS = 60_000;
/**
 * AI chat gets its own, longer budget: the backend gateway deadline is 90s
 * (provider window 60s + failover headroom), so the structured 504
 * AI_REQUEST_TIMEOUT response must always reach the UI instead of the client
 * aborting first and masking it as a generic network error.
 */
export const AI_CHAT_TIMEOUT_MS = 120_000;
let csrfToken = "";

function readStoredCsrfToken(): string {
  try {
    const fromSession = sessionStorage.getItem(CSRF_KEY);
    if (fromSession) return fromSession;
  } catch {
    /* fall through to localStorage */
  }
  try {
    return localStorage.getItem(CSRF_KEY) || "";
  } catch {
    return "";
  }
}

export function setAccountCsrfToken(token: string): void {
  csrfToken = token;
  try {
    if (token) sessionStorage.setItem(CSRF_KEY, token);
    else sessionStorage.removeItem(CSRF_KEY);
  } catch {
    /* storage may be disabled; in-memory token still works */
  }
  try {
    if (token) localStorage.setItem(CSRF_KEY, token);
    else localStorage.removeItem(CSRF_KEY);
  } catch {
    /* storage may be disabled; in-memory token still works */
  }
}

export function getAccountCsrfToken(): string {
  if (csrfToken) return csrfToken;
  csrfToken = readStoredCsrfToken();
  return csrfToken;
}

export function clearAccountCsrfToken(): void {
  setAccountCsrfToken("");
}

export interface AccountUser {
  id: number;
  email: string;
  displayName: string | null;
  emailVerified: boolean;
  createdAt?: string;
}

export interface AccountSession {
  ok: true;
  user: AccountUser;
  csrfToken?: string;
  expiresInSeconds?: number;
}

export type AccountErrorCode =
  | "not_configured"
  | "network_error"
  | "validation_failed"
  | "EMAIL_DOMAIN_NOT_SUPPORTED"
  | "email_taken"
  | "invalid_credentials"
  | "unauthorized"
  | "rate_limited"
  | "email_delivery_failed"
  | "email_not_configured"
  | "invalid_code"
  | "code_expired"
  | "code_already_used"
  | "code_invalidated"
  | "csrf_failed"
  | "forbidden"
  | "not_found"
  | "payload_too_large"
  | "invalid_json"
  | "unsupported_media_type"
  | "server_error"
  // --- AI chat (Phase 5) ---
  | "request_timeout"
  | "ai_chat_not_allowed"
  | "ai_chat_disabled"
  | "ai_chat_concurrent_limit"
  | "ai_global_quota_exceeded"
  | "ai_quota_exceeded"
  | "ai_user_disabled"
  | "ai_token_debt"
  | "ai_quota_tokens"
  | "ai_provider_unavailable"
  | "ai_provider_auth_error"
  | "ai_session_unverified"
  | "ai_model_unavailable"
  | "ai_request_timeout"
  | "ai_rate_limited"
  | "ai_invalid_request"
  | "ai_internal_error"
  | "AI_PROVIDER_UNAVAILABLE"
  | "AI_PROVIDER_AUTH_ERROR"
  | "AI_MODEL_UNAVAILABLE"
  | "AI_REQUEST_TIMEOUT"
  | "AI_RATE_LIMITED"
  | "AI_QUOTA_EXCEEDED"
  | "AI_INVALID_REQUEST"
  | "AI_INTERNAL_ERROR"
  | "unknown";

export interface AccountFailure {
  ok: false;
  code: AccountErrorCode;
  message: string;
  status?: number;
  fields?: Record<string, string>;
  retryAfterSeconds?: number;
  /** Stream failures only: the upstream outcome is unknown (never auto-retry). */
  ambiguous?: boolean;
  /** Server-authoritative quota snapshot returned alongside quota errors. */
  quota?: AiQuotaSnapshot;
  /** Present for token-debt blocks: outstanding amount and estimated recovery days. */
  debtRecovery?: { debt_tokens?: number; days_until_clear?: number } | null;
}

export interface AiQuotaStatus {
  quota_day: string;
  timezone: string;
  resets_at: string;
  retry_after_seconds: number;
  policy_mode: "inherit" | "custom" | "unlimited" | "disabled";
  requests: {
    used: number;
    limit: number | null;
    remaining: number | null;
    unlimited: boolean;
  };
  tokens: {
    used: number;
    allowance: number | null;
    balance: number | null;
    remaining: number | null;
    debt: number;
    debt_opening?: number;
    adjustment?: number;
    waived?: number;
    unlimited: boolean;
  };
  blocked: { reason: string } | null;
  recovery: {
    kind: string;
    days_until_clear: number;
    estimated_at: string;
    daily_allowance?: number | null;
  } | null;
  chat_enabled?: boolean;
  can_send?: boolean;
}

/** `GET /api/ai/chat/quota` returns the status plus server-side capability flags. */
export interface AiQuotaSnapshot extends AiQuotaStatus {
  ok?: true;
}

export type AccountResult<T> = T | AccountFailure;

export interface AccountCodeResult {
  ok: true;
  email?: string;
  expiresInSeconds: number;
  resendAfterSeconds: number;
  quotaRemaining: number | null;
}

export interface AccountTicketSummary {
  id: number;
  reference: string;
  type: FeedbackType;
  title: string;
  status: TicketStatus;
  descriptionPreview: string;
  createdAt: string;
  updatedAt: string;
}

export interface AccountTicketList {
  ok: true;
  total: number;
  tickets: AccountTicketSummary[];
}

export interface CreatedAccountTicket {
  ok: true;
  reference: string;
  accessToken: string;
  ticket: {
    reference: string;
    type: FeedbackType;
    title: string;
    status: TicketStatus;
    createdAt: string;
    updatedAt: string;
    isAnonymous: boolean;
  };
}

export interface AccountReplyResult {
  ok: true;
  reply: {
    id: number;
    author: "visitor";
    authorName: string;
    body: string;
  };
  status: TicketStatus;
  updatedAt: string;
}

const MESSAGES: Partial<Record<AccountErrorCode, string>> = {
  not_configured: "The account service has no API address configured.",
  network_error: "Network connection failed. Check your connection and try again.",
  validation_failed: "Check the highlighted fields and try again.",
  EMAIL_DOMAIN_NOT_SUPPORTED: "This email domain is not currently supported.",
  email_taken: "An account with this email address already exists. Please sign in instead.",
  invalid_credentials: "That email address and password do not match an account.",
  unauthorized: "Please sign in to your account.",
  rate_limited: "Too many requests. Please wait a moment and try again.",
  email_delivery_failed: "We could not send the email. Please try again shortly.",
  email_not_configured: "Email delivery is currently unavailable. Please try again later.",
  invalid_code: "That code is not valid. Check it and try again.",
  code_expired: "That code has expired. Please request a new one.",
  code_already_used: "That code has already been used. Please request a new one.",
  code_invalidated:
    "Too many incorrect attempts, so this code was cancelled. Please request a new one.",
  csrf_failed: "Security check failed. Refresh the page and try again.",
  forbidden: "You do not have access to that action.",
  not_found: "We could not find what you were looking for.",
  payload_too_large: "That content is too long. Shorten it and try again.",
  invalid_json: "The request was malformed. Refresh the page and try again.",
  unsupported_media_type: "The request was malformed. Refresh the page and try again.",
  server_error: "The service is temporarily unavailable. Please try again later.",
  request_timeout: "The request timed out. Please check your connection and try again.",
  ai_chat_not_allowed: "A signed-in account with a verified email address is required to use AI chat.",
  ai_chat_disabled: "AI chat is currently disabled. Please try again later.",
  ai_chat_concurrent_limit: "Another AI request is already in progress. Please wait for it to finish.",
  ai_global_quota_exceeded: "The AI service has reached today's global limit. Please try again tomorrow.",
  ai_quota_exceeded: "Your AI usage limit has been reached. Please try again later.",
  ai_provider_unavailable: "The AI provider is temporarily unavailable. Please try again shortly.",
  AI_PROVIDER_UNAVAILABLE: "The AI provider is temporarily unavailable. Please try again shortly.",
  ai_provider_auth_error: "The AI service credentials are not valid. Please contact support.",
  ai_session_unverified: "The AI service could not verify your session. Your account is still signed in — please try again.",
  AI_PROVIDER_AUTH_ERROR: "The AI service credentials are not valid. Please contact support.",
  ai_model_unavailable: "The selected AI model is temporarily unavailable. Please try again.",
  AI_MODEL_UNAVAILABLE: "The selected AI model is temporarily unavailable. Please try again.",
  ai_request_timeout: "The AI request timed out. Please try again.",
  AI_REQUEST_TIMEOUT: "The AI request timed out. Please try again.",
  ai_rate_limited: "Too many AI requests. Please wait a moment and try again.",
  AI_RATE_LIMITED: "Too many AI requests. Please wait a moment and try again.",
  AI_QUOTA_EXCEEDED: "Your AI usage limit has been reached. Please try again later.",
  ai_user_disabled: "AI chat is disabled for this account. Please contact support if you believe this is a mistake.",
  ai_token_debt: "Your AI token balance is in debt. New messages are blocked until the debt is repaid from future daily allowances.",
  ai_quota_tokens: "Your daily AI token allowance is used up. Please try again after the next quota reset.",
  ai_invalid_request: "The AI request was rejected. Please rephrase and try again.",
  AI_INVALID_REQUEST: "The AI request was rejected. Please rephrase and try again.",
  ai_internal_error: "The AI service hit an internal error. Please try again.",
  AI_INTERNAL_ERROR: "The AI service hit an internal error. Please try again.",
};

function failure(status: number, body: Record<string, unknown> | null): AccountFailure {
  // A bare 404 without an API error code means no route matched: stale build
  // or wrong base URL. Structured 404s (ticket not found) carry `error`.
  if (status === 404 && typeof body?.error !== "string") {
    return {
      ok: false,
      code: "not_found",
      message:
        "The account service did not recognise this request (HTTP 404). The site may be running an older API build — refresh the page and try again.",
      status,
    };
  }
  const raw = typeof body?.error === "string" ? body.error : "unknown";
  const code = raw as AccountErrorCode;
  const message =
    typeof body?.message === "string" && body.message
      ? body.message
      : MESSAGES[code] || "Something went wrong. Please try again.";
  const result: AccountFailure = { ok: false, code, message, status };
  if (body?.fields && typeof body.fields === "object") {
    result.fields = body.fields as Record<string, string>;
  }
  if (typeof body?.retryAfterSeconds === "number") {
    result.retryAfterSeconds = body.retryAfterSeconds;
  }
  if (body?.quota && typeof body.quota === "object") {
    result.quota = body.quota as AiQuotaSnapshot;
  }
  if (body?.debtRecovery && typeof body.debtRecovery === "object") {
    result.debtRecovery = body.debtRecovery as { debt_tokens?: number; days_until_clear?: number };
  }
  return result;
}

async function request<T>(
  path: string,
  init: RequestInit = {},
  write = false,
  timeoutMs: number = TIMEOUT_MS
): Promise<AccountResult<T>> {
  const base = getApiBaseUrl();
  if (!base) return failure(0, { error: "not_configured" });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };
  if (write) {
    const token = getAccountCsrfToken();
    if (token) headers["X-CSRF-Token"] = token;
  }

  try {
    const res = await fetch(`${base}${path}`, {
      ...init,
      credentials: "include",
      cache: "no-store",
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    let body: Record<string, unknown> | null = null;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      body = null;
    }
    if (!res.ok || body?.ok !== true) return failure(res.status, body);
    return body as T;
  } catch (error) {
    // AbortSignal.timeout rejects with a DOMException; surface it separately
    // from a generic connection failure so the chat UI can offer a retry.
    if (
      typeof DOMException !== "undefined" &&
      error instanceof DOMException &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
      return failure(0, { error: "request_timeout" });
    }
    return failure(0, { error: "network_error" });
  }
}

type Send = <T = { ok: true }>(path: string, body?: unknown) => Promise<AccountResult<T>>;

const post: Send = (path, body = {}) =>
  request(path, { method: "POST", body: JSON.stringify(body) }, true);
const patch: Send = (path, body = {}) =>
  request(path, { method: "PATCH", body: JSON.stringify(body) }, true);
const del: Send = (path) => request(path, { method: "DELETE" }, true);
const get: Send = (path) => request(path, { method: "GET" });

// --- Auth ------------------------------------------------------------------

export const registerAccount = (input: {
  email: string;
  password: string;
  displayName?: string;
  turnstileToken?: string;
}) => post<AccountCodeResult>("/api/auth/register", input);

export const verifyAccountEmail = (email: string, code: string) =>
  post<{ ok: true; email: string; verified: boolean }>("/api/auth/verify-email", {
    email,
    code,
  });

export const resendAccountVerification = (email: string) =>
  post<AccountCodeResult>("/api/auth/resend-verification", { email });

export const loginAccount = (email: string, password: string, turnstileToken?: string) =>
  post<AccountSession>("/api/auth/login", { email, password, turnstileToken });

export const logoutAccount = () => post("/api/auth/logout");

export const accountMe = () =>
  get<{ ok: true; user: AccountUser; csrfToken?: string }>("/api/auth/me").then(
    (result) => {
      // A cookie-restored session (new tab, restarted browser, cleared
      // storage) is authenticated but used to have no usable CSRF token,
      // which made every write fail until a manual re-login. The server now
      // re-issues the session-bound token here; adopt it transparently.
      if (result.ok && result.csrfToken) {
        setAccountCsrfToken(result.csrfToken);
      }
      return result;
    }
  );

export const forgotAccountPassword = (email: string, turnstileToken?: string) =>
  post<AccountCodeResult>("/api/auth/forgot-password", { email, turnstileToken });

export const resetAccountPassword = (email: string, code: string, newPassword: string) =>
  post("/api/auth/reset-password", { email, code, newPassword });

// --- Profile + personal tickets -------------------------------------------

export const updateAccountProfile = (displayName: string) =>
  patch<{ ok: true; user: AccountUser }>("/api/user/profile", { displayName });

export const listAccountTickets = (query = "") =>
  get<AccountTicketList>(`/api/user/tickets${query}`);

export const getAccountTicket = (id: string) =>
  get<{ ok: true; ticket: TicketDetail }>(`/api/user/tickets/${encodeURIComponent(id)}`);

export const createAccountTicket = (input: {
  type: FeedbackType;
  title: string;
  description: string;
  name?: string;
  turnstileToken?: string;
}) => post<CreatedAccountTicket>("/api/user/tickets", input);

export const replyAccountTicket = (id: string, body: string) =>
  post<AccountReplyResult>(
    `/api/user/tickets/${encodeURIComponent(id)}/replies`,
    { body }
  );

// --- AI chat (Phase 5) ---------------------------------------------------
//
// Reuses the same `request` helper, HttpOnly cookie session, account CSRF
// token (X-CSRF-Token), credentials: "include", no-store cache and timeout as
// every other account endpoint. Plain JSON responses only; no SSE yet.

export interface AiConversation {
  conversationId: string;
  title: string;
  status: string;
  messageCount: number;
  totalTokens: number;
  model: string | null;
  lastMessageAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface AiChatMessage {
  messageId: string;
  role: "user" | "assistant" | "system";
  content: string;
  status: "pending" | "completed" | "failed" | "cancelled";
  model: string | null;
  provider: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  latencyMs: number | null;
  errorCode: string | null;
  createdAt: string;
  updatedAt: string;
  /** Client-only fields for locally appended (optimistic) messages. */
  localOnly?: boolean;
  clientWaitMs?: number;
  timing?: AiChatTiming | null;
}

export interface AiChatTiming {
  prepare_ms: number | null;
  upstream_ms: number | null;
  connect_ms: number | null;
  ttfb_ms: number | null;
  first_delta_ms?: number | null;
  persist_ms: number | null;
  total_ms: number | null;
}

export interface AiChatReply {
  ok: true;
  data: {
    conversationId: string;
    messageId: string;
    content: string;
    model: string | null;
    timing?: AiChatTiming | null;
    /** Server-authoritative quota snapshot after settlement. */
    quota?: AiQuotaSnapshot | null;
  };
}

export interface AiConversationList {
  ok: true;
  conversations: AiConversation[];
  total: number;
}

export interface AiMessageList {
  ok: true;
  conversationId: string;
  messages: AiChatMessage[];
  total: number;
  limit: number;
  offset: number;
}

const AI_CHAT = "/api/ai";

/** Strict whitelist: the client never supplies a provider, key or model. */
export const aiSendMessage = (input: {
  conversationId: string | null;
  message: string;
}) =>
  request<AiChatReply>(
    `${AI_CHAT}/chat`,
    { method: "POST", body: JSON.stringify(input) },
    true,
    AI_CHAT_TIMEOUT_MS
  );

/** Server-authoritative quota state for the signed-in chat user. */
export const aiChatQuota = () => get<AiQuotaSnapshot>(`${AI_CHAT}/chat/quota`);

// --- Phase 16: SSE streaming chat -------------------------------------------
//
// fetch + ReadableStream (NOT EventSource): the request is POST + JSON body +
// CSRF header and must never auto-reconnect (an auto-retry could re-charge
// quota). The server emits the events: message_start, first_delta,
// content_delta, message_complete, cancelled, error, done.

export interface AiStreamUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
}

export type AiStreamServerEvent =
  | { type: "message_start"; data: { request_id: string; conversation_id: string; message_id: string } }
  | { type: "first_delta"; data: Record<string, never> }
  | { type: "content_delta"; data: { text: string } }
  | {
      type: "message_complete";
      data: {
        message_id: string;
        conversation_id: string;
        finish_reason: string | null;
        usage: AiStreamUsage | null;
        timing: AiChatTiming | null;
        truncated: boolean;
      };
    }
  | { type: "cancelled"; data: { message_id: string } }
  | {
      type: "error";
      data: { code: string; message: string; retryable: boolean; ambiguous: boolean };
    };

export type AiStreamOutcome =
  | { ok: true; cancelled: boolean; truncated: boolean; requestId: string | null }
  | AccountFailure;

export interface AiChatStreamHandlers {
  onEvent: (event: AiStreamServerEvent) => void;
  /** Caller-side cancellation (stop button, panel teardown). */
  signal?: AbortSignal;
}

/**
 * One streaming chat turn. Returns the terminal outcome; every intermediate
 * event is passed to handlers.onEvent as it arrives.
 */
export async function aiChatStream(
  input: { conversationId: string | null; message: string },
  handlers: AiChatStreamHandlers
): Promise<AiStreamOutcome> {
  const base = getApiBaseUrl();
  if (!base) return failure(0, { error: "not_configured" });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  };
  const csrf = getAccountCsrfToken();
  if (csrf) headers["X-CSRF-Token"] = csrf;

  const controller = new AbortController();
  let timedOut = false;
  let onAbortCancel: (() => void) | null = null;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, AI_CHAT_TIMEOUT_MS);
  const onExternalAbort = () => controller.abort();
  handlers.signal?.addEventListener("abort", onExternalAbort, { once: true });

  try {
    const res = await fetch(`${base}${AI_CHAT}/chat/stream`, {
      method: "POST",
      credentials: "include",
      cache: "no-store",
      headers,
      body: JSON.stringify(input),
      signal: controller.signal,
    });
    const contentType = res.headers?.get?.("content-type") ?? "";
    if (!res.ok || !contentType.includes("text/event-stream")) {
      // Capability failures are safe to surface to the caller's fallback
      // logic: 404 = route missing (stale build), 400 streaming_disabled.
      let body: Record<string, unknown> | null = null;
      try {
        body = (await res.json()) as Record<string, unknown>;
      } catch {
        body = null;
      }
      return failure(res.status, body);
    }

    const reader = res.body?.getReader();
    if (!reader) return failure(0, { error: "network_error" });
    // Browsers reject an in-flight read on abort automatically, but the
    // cancellation must also reach stub/odd stream implementations — wire the
    // abort to reader.cancel() explicitly.
    onAbortCancel = () => {
      void reader.cancel().catch(() => {});
    };
    controller.signal.addEventListener("abort", onAbortCancel, { once: true });
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    let sawTerminal = false;
    let sawCancelled = false;
    let sawTruncated = false;
    let requestId: string | null = null;
    // Holder object avoids TypeScript's control-flow narrowing a `let` captured
    // by `dispatch()` down to `null` at the post-loop check.
    const errorHolder: {
      event: { code: string; message: string; retryable: boolean; ambiguous: boolean } | null;
    } = { event: null };

    const dispatch = (raw: string) => {
      let eventName = "message";
      const dataLines: string[] = [];
      for (const line of raw.split(/\r?\n/)) {
        if (line.startsWith("event:")) eventName = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).replace(/^ /, ""));
      }
      if (dataLines.length === 0) return;
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
      } catch {
        return; // malformed frame: skip, keep the stream alive
      }
      if (eventName === "message_start" && typeof data.request_id === "string") {
        requestId = data.request_id;
      }
      if (eventName === "cancelled") sawCancelled = true;
      if (eventName === "message_complete") sawTruncated = data.truncated === true;
      if (eventName === "done") sawTerminal = true;
      if (eventName === "error" && !errorHolder.event) {
        errorHolder.event = {
          code: typeof data.code === "string" ? data.code : "AI_INTERNAL_ERROR",
          message: typeof data.message === "string" ? data.message : "",
          retryable: data.retryable === true,
          ambiguous: data.ambiguous === true,
        };
      }
      handlers.onEvent({ type: eventName, data } as AiStreamServerEvent);
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = buffer.search(/\r?\n\r?\n/);
      while (boundary !== -1) {
        const separator = /^\r?\n\r?\n/.exec(buffer.slice(boundary))![0];
        dispatch(buffer.slice(0, boundary));
        buffer = buffer.slice(boundary + separator.length);
        boundary = buffer.search(/\r?\n\r?\n/);
      }
    }
    buffer += decoder.decode();
    if (buffer.trim().length > 0) dispatch(buffer);

    // A caller abort surfaces as a plain stream end (done:true) in this
    // reader loop — treat it as the explicit cancelled outcome.
    if (handlers.signal?.aborted) {
      return { ok: true, cancelled: true, truncated: sawTruncated, requestId };
    }

    if (errorHolder.event) {
      const e = errorHolder.event;
      return {
        ok: false,
        code: e.code as AccountErrorCode,
        message: e.message || MESSAGES[e.code as AccountErrorCode] || "Something went wrong. Please try again.",
        status: 0,
        ambiguous: e.ambiguous,
      } as AccountFailure;
    }
    if (!sawTerminal && !sawCancelled) {
      // Premature stream end: outcome unknown, never auto-retry from here.
      return failure(0, { error: timedOut ? "request_timeout" : "network_error" });
    }
    return { ok: true, cancelled: sawCancelled, truncated: sawTruncated, requestId };
  } catch (error) {
    if (handlers.signal?.aborted) {
      return { ok: true, cancelled: true, truncated: false, requestId: null };
    }
    if (
      typeof DOMException !== "undefined" &&
      error instanceof DOMException &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    ) {
      return failure(0, { error: timedOut ? "request_timeout" : "network_error" });
    }
    return failure(0, { error: "network_error" });
  } finally {
    clearTimeout(timeout);
    handlers.signal?.removeEventListener("abort", onExternalAbort);
    try {
      if (onAbortCancel) controller.signal.removeEventListener("abort", onAbortCancel);
    } catch {
      /* listener may not have been registered */
    }
  }
}

/** Recovery lookup for one logical request (see backend getChatRequestStatus). */
export const aiChatRequestStatus = (requestId: string) =>
  get<{
    ok: true;
    request_id: string;
    state: "completed" | "truncated" | "cancelled" | "released" | "failed" | "pending" | "unknown";
    reservation_status: string | null;
    assistant_message_status: string | null;
    error_code: string | null;
    has_partial_content: boolean;
  }>(`${AI_CHAT}/chat/requests/${encodeURIComponent(requestId)}/status`);

export const aiListConversations = (query = "") =>
  get<AiConversationList>(`${AI_CHAT}/conversations${query}`);

export const aiGetConversation = (id: string) =>
  get<{ ok: true; conversation: AiConversation }>(
    `${AI_CHAT}/conversations/${encodeURIComponent(id)}`
  );

export const aiDeleteConversation = (id: string) =>
  del<{ ok: true }>(`${AI_CHAT}/conversations/${encodeURIComponent(id)}`);

export const aiListMessages = (id: string, query = "") =>
  get<AiMessageList>(
    `${AI_CHAT}/conversations/${encodeURIComponent(id)}/messages${query}`
  );
