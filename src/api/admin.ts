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
  | "ai_user_disabled"
  | "ai_token_debt"
  | "ai_quota_tokens"
  | "slug_exists"
  | "rule_exists"
  | "no_outstanding_debt"
  | "unlimited_has_no_debt"
  | "policy_not_applicable"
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
  slug_exists: "An article with this slug already exists.",
  rule_exists: "This keyword already exists for that rule type.",
  no_outstanding_debt: "This user has no outstanding token debt to waive.",
  unlimited_has_no_debt: "Unlimited accounts do not carry token debt.",
  policy_not_applicable: "This operation does not apply to the user's current policy.",
  ai_user_disabled: "AI chat is disabled for this user.",
  ai_token_debt: "The user has an outstanding token debt.",
  ai_quota_tokens: "The user's daily token allowance is exhausted.",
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
//
// Both /me endpoints now also re-issue the session-bound CSRF token: a session
// restored from the HttpOnly cookie (new tab, restarted browser, cleared
// sessionStorage) was previously authenticated but unable to perform any
// write — the reported "The security token is missing or invalid" failure.
// Adopting the token here transparently repairs that state on boot.
export const adminMe = () =>
  get<
    AdminSession & {
      permissions: AdminPermissions;
      actor: AdminIdentity | null;
      impersonation: ImpersonationState | null;
      csrfToken?: string;
    }
  >("/api/admin/console/me").then((result) => {
    if (result.ok && result.csrfToken) setCsrfToken(result.csrfToken);
    return result;
  });

/** Auth-only identity check: remains reachable during a forced password change. */
export const adminAuthMe = () =>
  get<{ ok: true; admin: AdminIdentity; csrfToken?: string }>(
    "/api/admin/auth/me"
  ).then((result) => {
    if (result.ok && result.csrfToken) setCsrfToken(result.csrfToken);
    return result;
  });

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

// --- AI support operations (Phase 20) --------------------------------------
// Knowledge base, scope rules, prompt override, dual-bucket quota policies and
// token-debt operations. All endpoints are Owner-only and re-checked on the
// server; the client types only mirror the safe response shapes.

export type AiQuotaMode = "inherit" | "custom" | "unlimited" | "disabled";

export interface AiSupportOverview {
  ok: true;
  checked_at: string;
  knowledge: {
    counts: { draft: number; published: number; disabled: number; total: number };
    categories: Array<{ category: string; count: number }>;
    indexed_terms: number;
    index_articles: number;
  };
  prompt: {
    active_source: "owner_override" | "built_in";
    override_enabled: boolean;
    override_usable: boolean;
    built_in_length: number;
    override_length: number;
  };
  scope_rules: { total: number; enabled: number; allow: number; off_topic: number; handoff: number };
  quota: AiGlobalQuota;
  verification: {
    chat_enabled: boolean;
    prompt_active: boolean;
    published_articles: number;
    quota_timezone: string;
    quota_day: string;
  };
}

export interface AiKnowledgeArticle {
  id: number;
  slug: string;
  title: string;
  category: string;
  tags: string[];
  content: string;
  source: string;
  source_ref: string | null;
  source_version: string | null;
  status: "draft" | "published" | "disabled";
  review_status: "pending" | "approved" | "rejected";
  priority: number;
  terms_indexed_at: string | null;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  created_by_admin_id: number | null;
  updated_by_admin_id: number | null;
  chat_visible: boolean;
}

export interface AiKnowledgeListResult {
  ok: true;
  articles: AiKnowledgeArticle[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  counts: { draft: number; published: number; disabled: number; total: number };
  categories: Array<{ category: string; count: number }>;
  filters: { status: string | null; category: string | null; q: string };
}

export interface AiKnowledgeArticleResult {
  ok: true;
  article: AiKnowledgeArticle;
  index?: { terms: number };
}

export interface AiKnowledgePreviewResult {
  ok: true;
  article: AiKnowledgeArticle;
  chat_visible: boolean;
  reference_preview: string;
  reference_chars: number;
}

export interface AiKnowledgeRetrievalResult {
  ok: true;
  query: string;
  plan: { category: string; action: "reply" | "generate"; cited: Array<{ slug: string; title: string }> };
  category: string;
  action: "reply" | "generate";
  reason: string;
  reply: string | null;
  matched_keywords: { allow: string[]; off_topic: string[]; handoff: string[] };
  references: Array<{
    slug: string;
    title: string;
    category: string | null;
    score: number | null;
    matched_terms: number | null;
    excerpt: string;
  }>;
  would_call_provider: boolean;
}

export interface AiKnowledgeInput {
  slug: string;
  title: string;
  category?: string;
  tags?: string[] | string;
  content: string;
  source?: string;
  source_ref?: string | null;
  source_version?: string | null;
  status?: "draft" | "published" | "disabled";
  review_status?: "pending" | "approved" | "rejected";
  priority?: number;
}

export interface AiScopeRule {
  id: number;
  kind: "allow_keyword" | "off_topic_keyword" | "handoff_keyword";
  pattern: string;
  label: string | null;
  enabled: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface AiScopeRuleListResult {
  ok: true;
  rules: AiScopeRule[];
  grouped: Record<"allow_keyword" | "off_topic_keyword" | "handoff_keyword", AiScopeRule[]>;
  kinds: string[];
}

export interface AiSupportPrompt {
  ok: true;
  active_source: "owner_override" | "built_in";
  override_enabled: boolean;
  override_usable: boolean;
  override_prompt: string;
  built_in_prompt: string;
  min_override_length: number;
  max_prompt_length: number;
  before?: { active_source: string; override_enabled: boolean };
}

export interface AiGlobalQuota {
  daily_requests_per_user: number;
  daily_tokens_per_user: number;
  daily_requests_global: number;
  max_output_tokens: number;
  quota_timezone: string;
  chat_enabled: boolean;
  quota_day: string;
  next_reset_at: string;
  retry_after_seconds: number;
  policies: Record<AiQuotaMode, number>;
  outstanding_debt_tokens: number;
  debtors_count: number;
  supported_timezones: string[];
}

export interface AiGlobalQuotaResult {
  ok: true;
  quota: AiGlobalQuota;
  changes?: Record<string, { before: unknown; after: unknown }>;
}

export interface AiQuotaDebtor {
  user_id: number;
  user_ref: string;
  debt_tokens: number;
  debt_opening_tokens: number;
  allowance_tokens: number;
  used_tokens_today: number;
  latest_day: string;
  policy_mode: AiQuotaMode;
  blocked_reason: string | null;
  days_until_clear: number | null;
}

export interface AiQuotaDebtsResult {
  ok: true;
  summary: {
    debtors_count: number;
    total_outstanding_debt_tokens: number;
    quota_day: string;
    timezone: string;
  };
  debtors: AiQuotaDebtor[];
  history: Array<{
    quota_day: string;
    granted_tokens: number;
    repaid_tokens: number;
    waived_tokens: number;
    adjusted_tokens: number;
  }>;
  pagination: { total: number; limit: number; offset: number; has_more: boolean };
}

export interface AiQuotaToday {
  quota_day?: string;
  requests_used: number;
  requests_limit: number | null;
  requests_remaining: number | null;
  requests_unlimited: boolean;
  tokens_used: number;
  tokens_allowance: number | null;
  tokens_balance: number | null;
  tokens_remaining: number | null;
  tokens_debt: number;
  tokens_debt_opening: number;
  adjustment_tokens: number;
  waived_tokens: number;
  tokens_unlimited: boolean;
}

export interface AiQuotaPolicyView {
  mode: AiQuotaMode;
  request_source: string;
  token_source: string;
  effective_requests_limit: number | null;
  effective_tokens_limit: number | null;
  daily_requests_limit: number | null;
  daily_tokens_limit: number | null;
  updated_by_admin_id: number | null;
  updated_at: string | null;
}

export interface AiQuotaUserRow {
  user_id: number;
  user_ref: string;
  account_status: string | null;
  policy_mode: AiQuotaMode;
  policy: AiQuotaPolicyView;
  today: AiQuotaToday;
  blocked: { reason: string } | null;
  recovery: {
    kind: string;
    days_until_clear: number;
    estimated_at: string;
    daily_allowance?: number;
  } | null;
  resets_at: string | null;
  timezone: string;
}

export interface AiQuotaUsersResult {
  ok: true;
  users: AiQuotaUserRow[];
  pagination: { page: number; pageSize: number; total: number; totalPages: number };
  filter: string;
  q: string;
  global: AiGlobalQuota;
}

export interface AiQuotaLedgerEntry {
  id: number;
  quota_day: string;
  entry_type: string;
  amount: number;
  request_id: string | null;
  admin_id: number | null;
  admin_username: string | null;
  reason: string | null;
  idempotency_key: string | null;
  created_at: string;
}

export interface AiQuotaBucket {
  quota_day: string;
  allowance_tokens: number;
  debt_opening: number;
  adjustment_tokens: number;
  waived_tokens: number;
  used_tokens: number;
  balance_tokens: number;
  debt_tokens: number;
  policy_mode: AiQuotaMode;
  created_at?: string;
  updated_at?: string;
}

export interface AiQuotaReservation {
  request_id: string;
  conversation_id: number | null;
  quota_day: string;
  status: string;
  policy_mode: AiQuotaMode | null;
  daily_requests_limit: number | null;
  daily_tokens_limit: number | null;
  charged_tokens: number;
  usage_source: string | null;
  release_reason: string | null;
  settled_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface AiQuotaUserDetail {
  ok: true;
  user_id: number;
  user_ref: string;
  account_status: string | null;
  account_created_at: string | null;
  timezone: string;
  quota_day: string;
  resets_at: string | null;
  policy: AiQuotaPolicyView;
  today: AiQuotaToday;
  blocked: { reason: string } | null;
  recovery: AiQuotaUserRow["recovery"];
  debt: {
    outstanding_tokens: number;
    opening_tokens: number;
    formed_day: string | null;
    repaid_total_tokens: number;
    repaid_entries: number;
    waived_total_tokens: number;
    waived_entries: number;
    adjusted_total_tokens: number;
    adjusted_entries: number;
    granted_total_tokens: number;
    used_total_tokens: number;
    usage_entries: number;
  };
  buckets: AiQuotaBucket[];
  ledger: AiQuotaLedgerEntry[];
  reservations: AiQuotaReservation[];
}

export interface AiQuotaPolicyUpdateResult {
  ok: true;
  user_id: number;
  user_ref: string;
  before: AiQuotaPolicyView;
  after: AiQuotaPolicyView;
  unchanged: boolean;
  today: {
    quota_day: string;
    tokens_debt: number;
    tokens_balance: number | null;
    requests_remaining: number | null;
    blocked: { reason: string } | null;
  };
}

export interface AiQuotaAdjustResult {
  ok: true;
  user_id: number;
  user_ref: string;
  idempotent_replay: boolean;
  adjustment: {
    quota_day: string;
    amount: number;
    reason: string;
    idempotency_key: string;
    entry?: AiQuotaLedgerEntry | null;
  };
  today: {
    quota_day: string;
    tokens_used: number;
    tokens_allowance: number | null;
    tokens_balance: number | null;
    tokens_debt: number;
    adjustment_tokens: number;
  };
}

export interface AiQuotaWaiveResult {
  ok: true;
  user_id: number;
  user_ref: string;
  idempotent_replay: boolean;
  waiver: {
    quota_day: string;
    waived_tokens?: number;
    debt_before_tokens?: number;
    debt_after_tokens?: number;
    balance_after_tokens?: number;
    reason?: string;
    idempotency_key?: string;
    entry?: AiQuotaLedgerEntry | null;
  };
  today: {
    quota_day: string;
    tokens_balance: number | null;
    tokens_debt: number;
    waived_tokens: number;
    blocked: { reason: string } | null;
  };
}

export const adminAiSupportOverview = () =>
  get<AiSupportOverview>(`${AI}/support/overview`);

export const adminAiKnowledgeArticles = (query = "") =>
  get<AiKnowledgeListResult>(`${AI}/knowledge/articles${query}`);
export const adminAiKnowledgeArticle = (id: number) =>
  get<AiKnowledgeArticleResult>(`${AI}/knowledge/articles/${id}`);
export const adminAiCreateKnowledgeArticle = (body: AiKnowledgeInput) =>
  post<AiKnowledgeArticleResult>(`${AI}/knowledge/articles`, body);
export const adminAiUpdateKnowledgeArticle = (id: number, body: Partial<AiKnowledgeInput>) =>
  put<AiKnowledgeArticleResult>(`${AI}/knowledge/articles/${id}`, body);
export const adminAiDeleteKnowledgeArticle = (id: number) =>
  del<{ ok: true; deleted: boolean }>(`${AI}/knowledge/articles/${id}`);
export const adminAiPreviewKnowledgeArticle = (id: number) =>
  get<AiKnowledgePreviewResult>(`${AI}/knowledge/articles/${id}/preview`);
export const adminAiTestKnowledgeRetrieval = (query: string) =>
  post<AiKnowledgeRetrievalResult>(`${AI}/knowledge/retrieval-test`, { query });

export const adminAiScopeRules = () => get<AiScopeRuleListResult>(`${AI}/scope-rules`);
export const adminAiCreateScopeRule = (body: {
  kind: AiScopeRule["kind"];
  pattern: string;
  label?: string;
}) => post<{ ok: true; rule: AiScopeRule }>(`${AI}/scope-rules`, body);
export const adminAiUpdateScopeRule = (
  id: number,
  body: Partial<Pick<AiScopeRule, "pattern" | "label" | "enabled">>
) => put<{ ok: true; rule: AiScopeRule }>(`${AI}/scope-rules/${id}`, body);
export const adminAiDeleteScopeRule = (id: number) =>
  del<{ ok: true; deleted: boolean }>(`${AI}/scope-rules/${id}`);

export const adminAiSupportPrompt = () => get<AiSupportPrompt>(`${AI}/support/prompt`);
export const adminAiUpdateSupportPrompt = (body: { prompt?: string | null; enabled?: boolean }) =>
  put<AiSupportPrompt>(`${AI}/support/prompt`, body);

export const adminAiGlobalQuota = () => get<AiGlobalQuotaResult>(`${AI}/quota/global`);
export const adminAiUpdateGlobalQuota = (
  body: Partial<
    Pick<
      AiGlobalQuota,
      | "daily_requests_per_user"
      | "daily_tokens_per_user"
      | "daily_requests_global"
      | "max_output_tokens"
      | "quota_timezone"
      | "chat_enabled"
    >
  >
) => put<AiGlobalQuotaResult>(`${AI}/quota/global`, body);

export const adminAiQuotaDebts = (query = "") =>
  get<AiQuotaDebtsResult>(`${AI}/quota/debts${query}`);
export const adminAiQuotaUsers = (query = "") =>
  get<AiQuotaUsersResult>(`${AI}/quota/users${query}`);
export const adminAiQuotaUserDetail = (userId: number) =>
  get<AiQuotaUserDetail>(`${AI}/quota/users/${userId}`);
export const adminAiSetQuotaUserPolicy = (
  userId: number,
  body: {
    mode: AiQuotaMode;
    daily_requests_limit?: number | null;
    daily_tokens_limit?: number | null;
    reason?: string;
  }
) => put<AiQuotaPolicyUpdateResult>(`${AI}/quota/users/${userId}/policy`, body);
export const adminAiAdjustQuotaUserTokens = (
  userId: number,
  body: { amount: number; reason: string; idempotency_key: string }
) =>
  post<AiQuotaAdjustResult>(`${AI}/quota/users/${userId}/token-adjustments`, body);
export const adminAiWaiveQuotaUserDebt = (
  userId: number,
  body: { amount?: number; reason: string; idempotency_key: string }
) =>
  post<AiQuotaWaiveResult>(`${AI}/quota/users/${userId}/waive-debt`, body);
