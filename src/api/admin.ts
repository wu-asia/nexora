/**
 * Admin console API client.
 *
 * Authentication lives in an HttpOnly cookie set by the server. This module
 * never reads, logs or stores that cookie. The CSRF token is returned once at
 * login, kept in memory for the tab and mirrored in sessionStorage so a page
 * refresh can still make write requests. Neither token is placed in a URL.
 */

import { getApiBaseUrl } from "../config/site";

const CSRF_KEY = "nexora.admin.csrf";
const TIMEOUT_MS = 30_000;
let csrfToken = "";

export function setCsrfToken(token: string): void {
  csrfToken = token;
  try {
    if (token) sessionStorage.setItem(CSRF_KEY, token);
    else sessionStorage.removeItem(CSRF_KEY);
  } catch {
    /* storage may be disabled; in-memory token still works */
  }
}

export function getCsrfToken(): string {
  if (csrfToken) return csrfToken;
  try {
    csrfToken = sessionStorage.getItem(CSRF_KEY) || "";
  } catch {
    csrfToken = "";
  }
  return csrfToken;
}

export function clearCsrfToken(): void {
  setCsrfToken("");
}

export type AdminRole = "owner" | "admin";

export interface AdminIdentity {
  id: number | null;
  email: string | null;
  displayName: string | null;
  role: AdminRole;
  mustChangePassword?: boolean;
  auth?: "session" | "bearer";
}

/** Flat, server-computed permission keys (see the Phase 3 catalogue). */
export type AdminPermissions = string[];

export interface AdminPermissionDefinition {
  key: string;
  group: string;
  description: string;
  ownerOnly: boolean;
}

export interface AdminSession {
  ok: true;
  admin: AdminIdentity;
  csrfToken?: string;
  expiresInSeconds?: number;
  permissions?: AdminPermissions;
}

export type AdminErrorCode =
  | "not_configured"
  | "network_error"
  | "unauthorized"
  | "forbidden"
  | "csrf_failed"
  | "validation_failed"
  | "invalid_admin"
  | "invalid_credentials"
  | "invalid_code"
  | "code_already_used"
  | "code_expired"
  | "code_invalidated"
  | "rate_limited"
  | "email_delivery_failed"
  | "email_sending_paused"
  | "email_not_configured"
  | "not_found"
  | "admin_exists"
  | "domain_exists"
  | "username_taken"
  | "username_invalid"
  | "last_owner"
  | "cannot_delete_self"
  | "owner_protected"
  | "permission_unknown"
  | "permission_not_grantable"
  | "invalid_reauth"
  | "impersonation_active"
  | "impersonation_expired"
  | "impersonation_not_active"
  | "impersonation_read_only"
  | "admin_disabled"
  | "password_change_required"
  | "invalid_current_password"
  | "password_reuse"
  | "ticket_closed"
  | "invalid_transition"
  | "email_verification_required"
  | "email_verification_invalid"
  | "email_verification_expired"
  // --- AI management centre (Phase 5) ---
  | "provider_in_use"
  | "provider_type_unsupported"
  | "model_not_supported"
  | "ai_provider_url_blocked"
  | "ai_key_encryption_unavailable"
  | "ai_provider_unavailable"
  | "ai_provider_auth_error"
  | "ai_model_unavailable"
  | "ai_request_timeout"
  | "ai_rate_limited"
  | "ai_quota_exceeded"
  | "ai_invalid_request"
  | "ai_internal_error"
  | "unknown";

export interface AdminFailure {
  ok: false;
  code: AdminErrorCode;
  message: string;
  status?: number;
  fields?: Record<string, string>;
  retryAfterSeconds?: number;
}

export type AdminResult<T> = T | AdminFailure;

const MESSAGES: Partial<Record<AdminErrorCode, string>> = {
  not_configured: "The admin console has no API address configured.",
  network_error: "Network connection failed. Check your connection and try again.",
  unauthorized: "Your session has expired. Sign in again.",
  forbidden: "This account is not allowed to perform that action.",
  csrf_failed: "Security check failed. Refresh the page and try again.",
  invalid_admin: "That email address is not an administrator account.",
  invalid_credentials: "That email address and password do not match an administrator account.",
  invalid_code: "The sign-in code is incorrect.",
  code_already_used: "That code has already been used. Request a new one.",
  code_expired: "That code has expired. Request a new one.",
  rate_limited: "Too many attempts. Please wait a moment and try again.",
  email_delivery_failed: "We could not send the sign-in code. Please try again shortly.",
  email_sending_paused: "Sign-in emails are temporarily paused.",
  email_not_configured: "Email delivery is not configured.",
  not_found: "That record could not be found.",
  admin_exists: "That email address is already an administrator.",
  domain_exists: "This email domain is already on the allowlist.",
  last_owner: "The last owner cannot be removed.",
  owner_protected: "Owner accounts cannot be changed through administrator management.",
  permission_unknown: "One or more permission keys are not recognised.",
  permission_not_grantable: "Owner-only permissions cannot be granted to an ordinary Admin.",
  invalid_reauth: "The password was not correct. Impersonation was not started.",
  impersonation_active: "An impersonation is already active. End it before starting another.",
  impersonation_expired: "The impersonation session has ended. Returning to the owner console.",
  impersonation_not_active: "No impersonation session is active.",
  impersonation_read_only: "This impersonation session is read-only.",
  admin_disabled: "This administrator account is suspended.",
  password_change_required: "You must change your password before using the console.",
  invalid_current_password: "The current password is not correct.",
  password_reuse: "Choose a new password that is different from the current one.",
  ticket_closed: "This ticket is closed. Reopen it first.",
  invalid_transition: "The ticket's current status does not allow that action.",
  username_taken: "This username is already taken. Please choose another one.",
  username_invalid: "Username can only contain English letters, numbers, and underscores.",
  provider_in_use: "This provider is in use. Disable it and remove its key and models first.",
  provider_type_unsupported: "That provider type is not supported in this version.",
  model_not_supported: "That model is not registered for the NJFU AI Hub in this version.",
  ai_provider_url_blocked: "That provider address is blocked by the outbound security policy.",
  ai_key_encryption_unavailable: "API key encryption is not configured on the server.",
  ai_provider_unavailable: "The AI provider is temporarily unavailable.",
  ai_provider_auth_error: "The AI provider rejected the configured credentials.",
  ai_model_unavailable: "The selected AI model is temporarily unavailable.",
  ai_request_timeout: "The AI request timed out. Please try again.",
  ai_rate_limited: "The AI provider is rate limiting requests. Please try again shortly.",
  ai_quota_exceeded: "The AI usage limit has been reached.",
  ai_invalid_request: "The AI provider rejected the request parameters.",
  ai_internal_error: "The AI service hit an internal error. Please try again.",
};

function fail(status: number, body: Record<string, unknown> | null): AdminFailure {
  // A bare 404 (no error code in the body) means the request never reached a
  // matching route: a stale API build, a wrong base URL, or a proxy rewriting
  // the path. Saying so is far more useful than passing "Not found" through.
  if (status === 404 && typeof body?.error !== "string") {
    return {
      ok: false,
      code: "not_found",
      message:
        "The admin service did not recognise this request (HTTP 404). The site may be running an older API build — refresh the page, and contact us if it keeps happening.",
      status,
    };
  }
  const raw = typeof body?.error === "string" ? body.error : "unknown";
  const code = raw as AdminErrorCode;
  const message =
    typeof body?.message === "string" && body.message
      ? body.message
      : MESSAGES[code] || "Something went wrong. Please try again.";
  const result: AdminFailure = { ok: false, code, message, status };
  if (body?.fields && typeof body.fields === "object") {
    result.fields = body.fields as Record<string, string>;
  }
  if (typeof body?.retryAfterSeconds === "number") {
    result.retryAfterSeconds = body.retryAfterSeconds;
  }
  return result;
}

async function request<T>(path: string, init: RequestInit = {}, write = false): Promise<AdminResult<T>> {
  const base = getApiBaseUrl();
  if (!base) return fail(0, { error: "not_configured" });

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };
  if (write) {
    const token = getCsrfToken();
    if (token) headers["X-CSRF-Token"] = token;
  }

  try {
    const res = await fetch(`${base}${path}`, {
      ...init,
      credentials: "include",
      cache: "no-store",
      headers,
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    let body: Record<string, unknown> | null = null;
    try {
      body = (await res.json()) as Record<string, unknown>;
    } catch {
      body = null;
    }
    if (!res.ok || body?.ok !== true) return fail(res.status, body);
    return body as T;
  } catch {
    return fail(0, { error: "network_error" });
  }
}

type Send = <T = { ok: true }>(
  path: string,
  body?: unknown
) => Promise<AdminResult<T>>;

const post: Send = (path, body = {}) =>
  request(path, { method: "POST", body: JSON.stringify(body) }, true);
const patch: Send = (path, body = {}) =>
  request(path, { method: "PATCH", body: JSON.stringify(body) }, true);
const put: Send = (path, body = {}) =>
  request(path, { method: "PUT", body: JSON.stringify(body) }, true);
const del: Send = (path) => request(path, { method: "DELETE" }, true);
const get: Send = (path) => request(path, { method: "GET" });

export interface AdminCodeResult {
  ok: true;
  expiresInSeconds: number;
  resendAfterSeconds: number;
  quotaRemaining: number | null;
}

export const adminSendCode = (email: string): Promise<AdminResult<AdminCodeResult>> =>
  post<AdminCodeResult>("/api/admin/auth/send-code", { email });

export const adminVerifyCode = (email: string, code: string) =>
  post<AdminSession>("/api/admin/auth/verify-code", { email, code });

/**
 * Password sign-in. The password travels in the body of a same-origin POST and
 * is never placed in the URL, in storage or in a log line; success is signalled
 * the same way as the code flow (HttpOnly cookie + CSRF token in the response).
 */
export const adminPasswordLogin = (email: string, password: string) =>
  post<AdminSession>("/api/admin/auth/password", { email, password });

// The console capabilities are computed server-side and returned only by the
// console endpoint. `/auth/me` authenticates but omits `permissions`, so using
// it here made every role see an empty navigation in AdminLayout.
export const adminMe = () =>
  get<
    AdminSession & {
      permissions: AdminPermissions;
      actor: AdminIdentity | null;
      impersonation: ImpersonationState | null;
    }
  >("/api/admin/console/me");

/** Auth-only identity check: remains reachable during a forced password change. */
export const adminAuthMe = () => get<{ ok: true; admin: AdminIdentity }>("/api/admin/auth/me");

export const adminChangePassword = (currentPassword: string, newPassword: string) =>
  post<{ ok: true; admin: AdminIdentity; sessionsRevoked: number }>(
    "/api/admin/auth/change-password",
    { currentPassword, newPassword }
  );

export const adminLogout = () => post("/api/admin/auth/logout");

export interface DashboardData {
  ok: true;
  tickets: Record<string, number>;
  mail: Record<string, number>;
  recentActivity: Array<{
    id: number;
    actor: string;
    action: string;
    targetType: string | null;
    targetId: string | null;
    at: string;
  }>;
}

export interface TicketSummary {
  reference: string;
  type: string;
  title: string;
  status: string;
  description_preview: string;
  contact_email: string | null;
  submitter_name: string | null;
  admin_unread: number;
  created_at: string;
  updated_at: string;
  isAnonymous: boolean;
  adminUnread: boolean;
  userId?: number | null;
  isRegisteredUser?: boolean;
  /** Registered account display name (username/handle), when available. */
  userDisplayName?: string | null;
}

export interface TicketThreadEntry {
  id: number;
  author: string;
  visibility: "public" | "internal";
  authorName: string | null;
  body: string;
  createdAt: string;
}

export interface TicketDetail {
  reference: string;
  type: string;
  title: string;
  description: string;
  status: string;
  submitterName: string | null;
  contactEmail: string | null;
  isAnonymous: boolean;
  userId?: number | null;
  isRegisteredUser?: boolean;
  userDisplayName?: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  thread: TicketThreadEntry[];
  history: Array<{ from: string | null; to: string; actor: string; at: string }>;
}

export interface MailOverview {
  ok: true;
  policy: Record<string, number>;
  overrides: Array<{ email: string; daily_limit: number | null; cooldown_seconds: number | null; note: string | null }>;
  stats: Record<string, number>;
  addresses: { total: number; items: Array<Record<string, unknown>> };
  logs: { items: Array<Record<string, unknown>> };
}

export interface AdminAccount {
  id: number;
  email: string | null;
  /** Human-readable handle; older accounts use their email address. */
  username?: string | null;
  displayName: string | null;
  role: AdminRole;
  disabled: boolean;
  mustChangePassword?: boolean;
  deleted?: boolean;
  deletedAt?: string | null;
  createdAt: string;
  updatedAt?: string;
  lastLoginAt: string | null;
  passwordUpdatedAt?: string | null;
  activeSessions?: number;
}

export interface AdminIdentitySnapshot {
  id: number | null;
  username: string | null;
  displayName: string | null;
  email: string | null;
  role: AdminRole | null;
}

export type AuditOutcome = "success" | "failure" | "revoked";

export interface AuditEntry {
  id: number;
  actor: string;
  actorId: number | null;
  actorSnapshot: AdminIdentitySnapshot | null;
  targetSnapshot: AdminIdentitySnapshot | null;
  action: string;
  targetType: string | null;
  targetId: string | null;
  outcome: AuditOutcome;
  detail: unknown;
  changeSummary: unknown;
  at: string;
}

export type LoginEvent =
  | "login_success"
  | "login_failure"
  | "logout"
  | "session_revoked"
  | "password_changed"
  | "password_reset"
  | "account_suspended"
  | "account_restored";

export interface LoginHistoryEntry {
  id: number;
  adminId: number | null;
  admin: AdminIdentitySnapshot;
  event: LoginEvent;
  method: "password" | "email_code" | "session" | "system" | null;
  result: AuditOutcome;
  reason: string | null;
  emailAttempt: string | null;
  sessionId: string | null;
  ipHash: string | null;
  userAgent: string | null;
  detail: unknown;
  at: string;
}

export interface PagedResult<T> {
  ok: true;
  total: number;
  limit: number;
  offset: number;
  scope: "all" | "self";
  entries: T[];
}

export interface AdminSessionEntry {
  id: string;
  adminId: number;
  admin: AdminIdentitySnapshot;
  status: "active" | "revoked" | "expired";
  createdAt: string;
  lastSeenAt: string;
  expiresAt: string;
  maxExpiresAt: string;
  revokedAt: string | null;
  ipHash: string | null;
  userAgent: string | null;
}

export interface AdminSessionResult {
  ok: true;
  total: number;
  limit: number;
  offset: number;
  status: "active" | "revoked" | "expired" | "all";
  scope: "all" | "self";
  sessions: AdminSessionEntry[];
}

export const adminDashboard = () => get<DashboardData>("/api/admin/console/dashboard");
export const adminTickets = (query = "") => get<{ ok: true; total: number; tickets: TicketSummary[] }>(`/api/admin/console/tickets${query}`);
export const adminTicket = (reference: string) =>
  get<{ ok: true; ticket: TicketDetail }>(`/api/admin/console/tickets/${encodeURIComponent(reference)}`);
export const adminTicketReply = (reference: string, body: string, visibility: "public" | "internal") =>
  post(`/api/admin/console/tickets/${encodeURIComponent(reference)}/reply`, { body, visibility });
export const adminTicketStatus = (reference: string, status: string, note = "") =>
  patch(`/api/admin/console/tickets/${encodeURIComponent(reference)}/status`, { status, note });
export const adminTicketReopen = (reference: string) =>
  post(`/api/admin/console/tickets/${encodeURIComponent(reference)}/reopen`);
export const adminUsers = (query = "") =>
  get<{ ok: true; total: number; users: Array<{ email: string; ticketCount: number; lastSubmittedAt: string }> }>(
    `/api/admin/console/users${query}`
  );
export const adminUserHistory = (email: string) =>
  get<{ ok: true; tickets: TicketSummary[] }>(`/api/admin/console/users/${encodeURIComponent(email)}/history`);
export const adminAdmins = (query = "") =>
  get<{ ok: true; admins: AdminAccount[] }>(`/api/admin/console/admins${query}`);
export const adminAdmin = (id: number) =>
  get<{ ok: true; admin: AdminAccount }>(`/api/admin/console/admins/${id}`);

export interface AdminPermissionOverview {
  ok: true;
  adminId: number;
  /** Explicitly stored grants. */
  permissions: string[];
  /** Grants after applying owner rules and ticket permission implications. */
  effective: string[];
  definitions: AdminPermissionDefinition[];
}

export interface AdminPermissionChange extends AdminPermissionOverview {
  before: string[];
  after: string[];
  granted: string[];
  revoked: string[];
}

/** Owner-only: read one ordinary Admin's grants and the full catalogue. */
export const adminAdminPermissions = (id: number) =>
  get<AdminPermissionOverview>(`/api/admin/console/admins/${id}/permissions`);

/** Owner-only: atomically replace an ordinary Admin's explicit grants. */
export const adminSetAdminPermissions = (id: number, permissions: string[]) =>
  put<AdminPermissionChange>(`/api/admin/console/admins/${id}/permissions`, { permissions });
export const adminAddAdmin = (body: {
  email: string;
  username?: string;
  displayName?: string;
  password: string;
  role?: "admin";
}) =>
  post<{ ok: true; admin: AdminAccount; initialPassword: string }>(
    "/api/admin/console/admins",
    body
  );
export const adminResetAdminPassword = (id: number, password: string) =>
  post<{ ok: true; admin: AdminAccount; temporaryPassword: string; sessionsRevoked: number }>(
    `/api/admin/console/admins/${id}/password`,
    { password }
  );
export const adminSetAdminDisabled = (id: number, disabled: boolean) =>
  patch<{ ok: true; admin: AdminAccount }>(`/api/admin/console/admins/${id}/status`, {
    disabled,
  });
export const adminRevokeAdminSessions = (id: number) =>
  post<{ ok: true; sessionsRevoked: number }>(
    `/api/admin/console/admins/${id}/sessions/revoke`
  );
export const adminChangeRole = (id: number, role: AdminRole) =>
  patch(`/api/admin/console/admins/${id}/role`, { role });
export const adminDeleteAdmin = (id: number) =>
  del<{ ok: true; removed: boolean; softDeleted?: boolean; id?: number; sessionsRevoked?: number }>(
    `/api/admin/console/admins/${id}`
  );
export const adminMail = () => get<MailOverview>("/api/admin/console/mail");
export const adminUpdatePolicy = (body: Record<string, number>) =>
  patch("/api/admin/console/mail/policy", body);
export const adminSetOverride = (body: { email: string; dailyLimit: number | null; cooldownSeconds: number | null; note?: string }) =>
  put("/api/admin/console/mail/overrides", body);
export const adminDeleteOverride = (email: string) =>
  del(`/api/admin/console/mail/overrides/${encodeURIComponent(email)}`);
export const adminAudit = (query = "") =>
  get<PagedResult<AuditEntry>>(`/api/admin/console/audit${query}`);

/** Every Admin may read their own login history; Owner may filter by adminId. */
export const adminLoginHistory = (query = "") =>
  get<PagedResult<LoginHistoryEntry>>(`/api/admin/console/login-history${query}`);

/** Self-scoped for ordinary Admin, all-session visibility for Owner. */
export const adminSessions = (query = "") =>
  get<AdminSessionResult>(`/api/admin/console/sessions${query}`);

export const adminRevokeSession = (id: string) =>
  post<{ ok: true; revoked: boolean; session: AdminSessionEntry }>(
    `/api/admin/console/sessions/${encodeURIComponent(id)}/revoke`
  );

/** Readable impersonation metadata returned by the server. Never contains tokens. */
export interface ImpersonationState {
  id: number;
  ownerAdminId: number;
  targetAdminId: number;
  owner: AdminIdentitySnapshot;
  target: AdminIdentitySnapshot;
  reason: string;
  readOnly: boolean;
  startedAt: string;
  expiresAt: string;
  endedAt: string | null;
  endReason: string | null;
  voluntaryEnd: boolean;
  status: "active" | "expired" | "ended";
}

export interface ImpersonationStartResult {
  ok: true;
  impersonation: ImpersonationState;
  admin: AdminIdentity;
  /**
   * The browser's existing CSRF token remains valid; the impersonation digest
   * is derived from the Owner session. No new secret is issued here.
   */
  expiresInSeconds: number;
}

export interface ImpersonationEndResult {
  ok: true;
  ended: boolean;
  impersonation: ImpersonationState;
}

export interface ImpersonationHistoryResult {
  ok: true;
  total: number;
  limit: number;
  offset: number;
  entries: ImpersonationState[];
}

/** Owner-only: re-authenticate with the current password, then impersonate an Admin. */
export const adminStartImpersonation = (
  id: number,
  body: { password: string; reason: string; readOnly?: boolean }
) =>
  post<ImpersonationStartResult>(
    `/api/admin/console/admins/${id}/impersonate`,
    body
  );

/** Ends the active impersonation using the server-side session context. */
export const adminEndImpersonation = () =>
  post<ImpersonationEndResult>("/api/admin/console/impersonation/end");

/** Owner-only impersonation history with optional owner/target filters. */
export const adminImpersonations = (query = "") =>
  get<ImpersonationHistoryResult>(`/api/admin/console/impersonations${query}`);

export interface EmailDomainEntry {
  domain: string;
  createdAt: string;
  updatedAt: string;
}

export const adminEmailDomains = () =>
  get<{ ok: true; domains: EmailDomainEntry[] }>("/api/admin/console/email-domains");

export const adminAddEmailDomain = (domain: string) =>
  post<{ ok: true; domain: EmailDomainEntry }>("/api/admin/console/email-domains", { domain });

export const adminDeleteEmailDomain = (domain: string) =>
  del<{ ok: true; removed: boolean; domain: string }>(
    `/api/admin/console/email-domains/${encodeURIComponent(domain)}`
  );

// --- AI management centre (Phase 5) ---------------------------------------
//
// These calls reuse the exact same `request`/`get`/`post`/`put`/`del` helpers
// as every other Admin Console endpoint: HttpOnly session cookie, in-memory +
// sessionStorage CSRF token, credentials: "include", no-store, and the shared
// timeout. All /api/admin/console/ai routes are Owner-only on the server; the
// UI guard is a second, non-authoritative layer.

export interface AiSecretMeta {
  configured: boolean;
  key_hint: string | null;
  secret_version: number;
  algorithm: string;
  encryption_key_version: number;
  activated_at: string;
  updated_at: string;
}

export interface AiProvider {
  id: number;
  name: string;
  display_name: string;
  provider_type: string;
  base_url: string;
  protocol: string;
  enabled: boolean;
  status: string;
  health_status: string | null;
  timeout_ms: number;
  priority: number;
  last_checked_at: string | null;
  notes: string | null;
  /** Only a masked hint; the server never returns ciphertext or plaintext. */
  secret: AiSecretMeta | null;
  created_at: string;
  updated_at: string;
}

export interface AiModel {
  id: number;
  provider_id: number;
  provider_name: string | null;
  model_id: string;
  display_name: string;
  enabled: boolean;
  supports_streaming: boolean;
  context_window: number | null;
  max_output_tokens: number | null;
  input_price_per_million: number | null;
  output_price_per_million: number | null;
  priority: number;
  last_verified_at: string | null;
  notes: string | null;
  is_default: boolean;
  is_fallback: boolean;
  created_at: string;
  updated_at: string;
}

export interface AiSettings {
  chat_enabled: boolean;
  auto_fallback_enabled: boolean;
  request_timeout_ms: number;
  max_output_tokens: number;
  daily_requests_per_user: number;
  daily_tokens_per_user: number;
  default_context_length: number;
  default_model_id: number | null;
  fallback_model_id: number | null;
}

export interface AiSettingsResult {
  ok: true;
  settings: AiSettings;
  resolved: {
    default_model: AiModel | null;
    fallback_model: AiModel | null;
    effective_default_model_id: number | null;
    effective_fallback_model_id: number | null;
    scheduling_enabled: boolean;
    used_fallback_as_default: boolean;
  };
}

export interface AiTestResult {
  ok: true;
  reachable: boolean;
  http_status: number | null;
  health_status?: string | null;
  model_available?: boolean | null;
  error_category?: string | null;
  error_code?: string | null;
  message?: string | null;
  models?: string[];
}

export interface AiLogEntry {
  id: number;
  request_id?: string | null;
  user_id?: number | null;
  user_ref?: string | null;
  conversation_id?: number | null;
  provider_id?: number | null;
  provider_name?: string | null;
  model_id?: number | null;
  model_name?: string | null;
  policy_id?: number | null;
  protocol?: string | null;
  status?: string | null;
  request_type?: "standard" | "streaming";
  http_status?: number | null;
  error_code?: string | null;
  error_category?: string | null;
  error_summary?: string | null;
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  total_tokens?: number | null;
  latency_ms?: number | null;
  attempt?: number | null;
  is_fallback?: boolean | null;
  streaming?: number | boolean | null;
  ip_hash?: string | null;
  created_at?: string | null;
}

export interface AiLogsResult {
  ok: true;
  period?: { from: string | null; to: string | null; timezone: string };
  logs: AiLogEntry[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
}

export interface AiTrendPoint {
  day: string;
  requests: number;
  successes: number;
  failures: number;
  timeouts: number;
  cancelled: number;
  streaming_requests: number;
  success_rate: number;
  avg_latency_ms: number | null;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface AiAnomalyBucket {
  key: string;
  label: string;
  recoverable: boolean;
  provider_fault: boolean;
  count: number;
}

export interface AiStatisticsResult {
  ok: true;
  period: {
    from: string | null;
    to: string | null;
    preset?: string | null;
    timezone: string;
    basis?: string;
  };
  summary: {
    total_requests: number;
    success_count: number;
    failed_count: number;
    timeout_count: number;
    cancelled_count: number;
    fallback_count: number;
    success_rate: number;
    avg_latency_ms: number | null;
    p50_latency_ms?: number | null;
    p95_latency_ms?: number | null;
    measured_latency_count?: number;
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    usage_event_tokens?: number;
    token_basis_consistent?: boolean;
    active_users: number;
    estimated_cost_micros: number;
  };
  inventory: {
    providers_total: number;
    providers_enabled: number;
    models_total: number;
    models_enabled: number;
    scheduling_enabled: boolean;
  };
  trend?: AiTrendPoint[];
  anomalies?: AiAnomalyBucket[];
  by_model: Array<Record<string, unknown>>;
  by_error_category: Array<Record<string, unknown>>;
  by_day: Array<Record<string, unknown>>;
}

export interface AiProviderHealth {
  id: number;
  name: string;
  display_name: string;
  enabled: boolean;
  secret_configured: boolean;
  key_hint: string | null;
  enabled_models: number;
  config_complete: boolean;
  state: "disabled" | "config_incomplete" | "insufficient_data" | "healthy" | "degraded" | "unavailable";
  insufficient_data: boolean;
  window_from: string;
  window_timezone: string;
  requests: number;
  successes: number;
  failures: number;
  success_rate: number | null;
  avg_latency_ms: number | null;
  last_success_at: string | null;
  last_failure_at: string | null;
  last_error_category: string | null;
  last_error_code: string | null;
  persistent_issue: boolean;
  health_status: string | null;
  last_checked_at: string | null;
}

export interface AiHealthResult {
  ok: true;
  status: "ready" | "degraded" | "disabled";
  encryption_configured: boolean;
  chat_enabled: boolean;
  scheduling_enabled: boolean;
  providers_total: number;
  providers_enabled: number;
  secrets_configured: number;
  models_total: number;
  models_enabled: number;
  effective_default_model_id: number | null;
  effective_fallback_model_id: number | null;
  used_fallback_as_default: boolean;
  request_timeout_ms: number;
  default_context_length: number;
  health_basis?: string;
  providers?: AiProviderHealth[];
}

export interface AiUserQuotaRow {
  user_id: number;
  user_ref: string;
  period_events: number;
  period_total_tokens: number;
  period_prompt_tokens: number;
  period_completion_tokens: number;
  period_estimated_cost_micros: number;
  cumulative_requests: number;
  cumulative_successes: number;
  cumulative_failures: number;
  last_usage_at: string | null;
  daily_quota_day_utc: string;
  daily_tokens_used: number;
  daily_tokens_allowance: number;
  daily_tokens_remaining: number;
  daily_requests_used: number;
  daily_requests_allowance: number;
  daily_requests_remaining: number;
  override_active: boolean;
  updated_at: string | null;
}

export interface AiUserQuotaResult {
  ok: true;
  period: { from: string | null; to: string | null; preset?: string | null; timezone: string };
  global_defaults: { daily_tokens_per_user: number; daily_requests_per_user: number };
  users: AiUserQuotaRow[];
}

export interface AiUserQuotaDetailResult {
  ok: true;
  user_id: number;
  user_ref: string;
  period: { from: string | null; to: string | null; timezone: string };
  daily_quota_day_utc: string;
  allowance: {
    daily_tokens_per_user: number;
    daily_requests_per_user: number;
    is_overridden: boolean;
    override: Record<string, unknown> | null;
  };
  daily_usage: {
    tokens: number;
    requests: number;
    tokens_remaining: number;
    requests_remaining: number;
  };
  cumulative_usage: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    estimated_cost_micros: number;
    events: number;
  };
  usage_events: Array<Record<string, unknown>>;
  recent_requests: Array<Record<string, unknown>>;
  adjustments: Array<Record<string, unknown>>;
}

export interface AiQuotaAdjustmentResult {
  ok: true;
  idempotent_replay: boolean;
  adjustment: {
    id?: number;
    user_id: number;
    field: string;
    before_value: number;
    after_value: number;
    reason: string;
    idempotency_key: string;
    created_at?: string;
  };
  allowance: { daily_tokens_per_user: number; daily_requests_per_user: number };
}

export interface AiProviderInput {
  name: string;
  displayName?: string;
  providerType?: string;
  baseUrl: string;
  protocol: string;
  enabled?: boolean;
  timeoutMs?: number;
  notes?: string;
}

export interface AiModelInput {
  providerId: number;
  modelId: string;
  displayName?: string;
  enabled?: boolean;
  contextWindow?: number;
  maxOutputTokens?: number;
  notes?: string;
}

const AI = "/api/admin/console/ai";

export const adminAiProviders = () =>
  get<{ ok: true; providers: AiProvider[] }>(`${AI}/providers`);
export const adminAiAddProvider = (body: AiProviderInput) =>
  post<{ ok: true; provider: AiProvider }>(`${AI}/providers`, body);
export const adminAiUpdateProvider = (id: number, body: Partial<AiProviderInput>) =>
  put<{ ok: true; provider: AiProvider }>(`${AI}/providers/${id}`, body);
export const adminAiDeleteProvider = (id: number) =>
  del<{ ok: true; deleted: boolean }>(`${AI}/providers/${id}`);
export const adminAiTestProvider = (id: number) =>
  post<AiTestResult>(`${AI}/providers/${id}/test`);

/** Only the encrypted key is stored; the response contains just a masked hint. */
export const adminAiSetProviderSecret = (id: number, apiKey: string) =>
  post<{ ok: true; secret: AiSecretMeta }>(`${AI}/providers/${id}/secret`, { apiKey });
export const adminAiDeleteProviderSecret = (id: number) =>
  del<{ ok: true; removed: boolean }>(`${AI}/providers/${id}/secret`);

export const adminAiModels = (query = "") =>
  get<{ ok: true; models: AiModel[] }>(`${AI}/models${query}`);
export const adminAiAddModel = (body: AiModelInput) =>
  post<{ ok: true; model: AiModel }>(`${AI}/models`, body);
export const adminAiUpdateModel = (id: number, body: Partial<AiModelInput>) =>
  put<{ ok: true; model: AiModel }>(`${AI}/models/${id}`, body);
export const adminAiDeleteModel = (id: number) =>
  del<{ ok: true; deleted: boolean }>(`${AI}/models/${id}`);
export const adminAiTestModel = (id: number) =>
  post<AiTestResult>(`${AI}/models/${id}/test`);

export const adminAiSettings = () => get<AiSettingsResult>(`${AI}/settings`);
export const adminAiUpdateSettings = (body: Partial<AiSettings>) =>
  put<AiSettingsResult & { changes?: Record<string, unknown> }>(`${AI}/settings`, body);

export const adminAiLogs = (query = "") => get<AiLogsResult>(`${AI}/logs${query}`);
export const adminAiStatistics = (query = "") =>
  get<AiStatisticsResult>(`${AI}/statistics${query}`);
export const adminAiHealth = (query = "") => get<AiHealthResult>(`${AI}/health${query}`);
export const adminAiUsers = (query = "") =>
  get<AiUserQuotaResult>(`${AI}/users${query}`);
export const adminAiUserQuota = (userId: number, query = "") =>
  get<AiUserQuotaDetailResult>(`${AI}/users/${userId}/quota${query}`);
export const adminAiAdjustUserQuota = (
  userId: number,
  body: {
    field: "daily_tokens_per_user" | "daily_requests_per_user";
    value: number;
    reason: string;
    idempotency_key: string;
  }
) =>
  post<AiQuotaAdjustmentResult>(`${AI}/users/${userId}/quota-adjustments`, body);
