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
  auth?: "session" | "bearer";
}

export interface AdminPermissions {
  tickets: string[];
  users: string[];
  mail: string[];
  admins: string[];
  audit: string[];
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
  | "username_taken"
  | "username_invalid"
  | "last_owner"
  | "cannot_delete_self"
  | "ticket_closed"
  | "invalid_transition"
  | "email_verification_required"
  | "email_verification_invalid"
  | "email_verification_expired"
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
  last_owner: "The last owner cannot be removed.",
  ticket_closed: "This ticket is closed. Reopen it first.",
  invalid_transition: "The ticket's current status does not allow that action.",
  username_taken: "This username is already taken. Please choose another one.",
  username_invalid: "Username can only contain English letters, numbers, and underscores.",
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

export const adminMe = () => get<AdminSession & { permissions: AdminPermissions }>("/api/admin/auth/me");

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
  createdAt: string;
  lastLoginAt: string | null;
}

export interface AuditEntry {
  id: number;
  actor: string;
  action: string;
  targetType: string | null;
  targetId: string | null;
  detail: unknown;
  at: string;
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
export const adminAdmins = () => get<{ ok: true; admins: AdminAccount[] }>("/api/admin/console/admins");
export const adminAddAdmin = (body: {
  email: string;
  username?: string;
  displayName?: string;
  role: AdminRole;
}) => post("/api/admin/console/admins", body);
export const adminChangeRole = (id: number, role: AdminRole) =>
  patch(`/api/admin/console/admins/${id}/role`, { role });
export const adminDeleteAdmin = (id: number) => del(`/api/admin/console/admins/${id}`);
export const adminMail = () => get<MailOverview>("/api/admin/console/mail");
export const adminUpdatePolicy = (body: Record<string, number>) =>
  patch("/api/admin/console/mail/policy", body);
export const adminSetOverride = (body: { email: string; dailyLimit: number | null; cooldownSeconds: number | null; note?: string }) =>
  put("/api/admin/console/mail/overrides", body);
export const adminDeleteOverride = (email: string) =>
  del(`/api/admin/console/mail/overrides/${encodeURIComponent(email)}`);
export const adminAudit = (query = "") =>
  get<{ ok: true; entries: AuditEntry[] }>(`/api/admin/console/audit${query}`);
