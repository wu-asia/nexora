/**
 * Visitor-facing feedback API client.
 *
 * This module is the only place that knows the request/response shapes of
 * /api/feedback. Every function returns a discriminated result instead of
 * throwing, because the pages need to render every failure mode.
 *
 * The ticket access token is sent only in POST bodies — never in a URL, query
 * string or fragment — so it cannot leak through browser history, access logs
 * or a Referer header. Nothing here logs request bodies or tokens.
 */

import { getApiBaseUrl } from "../config/site";

export type FeedbackType = "bug" | "feature" | "question" | "other";

export type TicketStatus = "new" | "open" | "waiting" | "resolved" | "closed";

export interface FeedbackTypeOption {
  value: FeedbackType;
  label: string;
  description: string;
}

export interface FeedbackLimits {
  title: { min: number; max: number };
  description: { min: number; max: number };
  reply: { min: number; max: number };
  name: { min: number; max: number };
}

export interface FeedbackMetaResult {
  ok: true;
  types: FeedbackTypeOption[];
  limits: FeedbackLimits;
  site: { publicOrigin: string };
}

export interface FormTokenResult {
  ok: true;
  token: string;
}

export interface CreateTicketInput {
  type: FeedbackType;
  title: string;
  description: string;
  /** Optional display name; the API accepts anonymous tickets. */
  name?: string;
  email: string;
  /** Honeypot — real visitors leave this empty. */
  website?: string;
  /** Signed anti-bot timestamp from GET /api/feedback/token. */
  formToken: string;
  /** Server-signed proof that `email` passed verification. */
  emailProofToken: string;
}

export interface CreatedTicketSummary {
  reference: string;
  type: FeedbackType;
  title: string;
  status: TicketStatus;
  createdAt: string;
  updatedAt: string;
  isAnonymous: boolean;
}

export interface CreateTicketResult {
  ok: true;
  /** Absent only when the honeypot silently discarded the submission. */
  reference?: string;
  accessToken?: string;
  ticket?: CreatedTicketSummary;
}

export interface TicketThreadEntry {
  id: number;
  author: "visitor" | "admin" | "system";
  authorName?: string | null;
  body: string;
  createdAt: string;
}

export interface TicketStatusEvent {
  from: TicketStatus | null;
  to: TicketStatus;
  at: string;
}

export interface TicketDetail {
  reference: string;
  type: FeedbackType;
  title: string;
  description: string;
  status: TicketStatus;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  isAnonymous: boolean;
  submitterName: string | null;
  /** Only `public` entries are ever returned by the API. */
  thread: TicketThreadEntry[];
  history: TicketStatusEvent[];
}

export interface LookupTicketResult {
  ok: true;
  ticket: TicketDetail;
}

export interface ReplyResult {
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

export type FeedbackErrorCode =
  | "not_configured"
  | "network_error"
  | "unknown"
  | "invalid_submission"
  | "validation_failed"
  | "invalid_payload"
  | "rate_limited"
  | "payload_too_large"
  | "invalid_json"
  | "not_found"
  | "server_error"
  | "invalid_credentials"
  | "email_verification_required"
  | "email_verification_invalid"
  | "email_verification_expired";

export interface FeedbackApiFailure {
  ok: false;
  code: FeedbackErrorCode;
  /** Safe to render; never contains a code, token or provider text. */
  message: string;
  fields?: Record<string, string>;
  retryAfterSeconds?: number;
  status?: number;
}

export type FeedbackResult<T> = T | FeedbackApiFailure;

const TIMEOUT_MS = 60_000;

function failure(
  code: FeedbackErrorCode,
  message: string,
  status?: number,
  body?: Record<string, unknown> | null
): FeedbackApiFailure {
  const result: FeedbackApiFailure = { ok: false, code, message, status };
  if (body?.retryAfterSeconds && typeof body.retryAfterSeconds === "number") {
    result.retryAfterSeconds = body.retryAfterSeconds;
  }
  if (body?.fields && typeof body.fields === "object" && body.fields !== null) {
    result.fields = body.fields as Record<string, string>;
  }
  return result;
}

/** Maps a backend error code to copy that is safe to show to a visitor. */
function messageFor(code: FeedbackErrorCode, serverMessage?: string): string {
  switch (code) {
    case "not_configured":
      return "客服工单服务尚未配置，请稍后再试或直接发送邮件联系我们。";
    case "network_error":
      return "网络连接失败，请检查网络后重试。";
    case "invalid_submission":
      return "表单已过期，请刷新页面后重试。";
    case "validation_failed":
      return serverMessage || "请检查表单中标出的字段。";
    case "invalid_payload":
      return "请求格式有误，请刷新页面后重试。";
    case "rate_limited":
      return serverMessage || "操作过于频繁，请稍后再试。";
    case "payload_too_large":
      return "内容过长，请精简后重试。";
    case "invalid_json":
      return "请求格式有误，请刷新页面后重试。";
    case "not_found":
      return "请求的服务不存在，请刷新页面后重试。";
    case "server_error":
      return "服务暂时不可用，请稍后再试。";
    case "invalid_credentials":
      return "工单编号或访问凭证不正确，请检查后重试。";
    case "email_verification_required":
      return "请先验证邮箱地址再提交工单。";
    case "email_verification_invalid":
      return "邮箱验证已失效，请重新验证后再提交。";
    case "email_verification_expired":
      return "邮箱验证已过期，请重新验证后再提交。";
    default:
      return serverMessage || "操作失败，请稍后重试。";
  }
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function toFailure(status: number, body: Record<string, unknown> | null): FeedbackApiFailure {
  const raw = typeof body?.error === "string" ? body.error : "unknown";
  const code = raw as FeedbackErrorCode;
  const serverMessage = typeof body?.message === "string" ? body.message : undefined;
  return failure(code, messageFor(code, serverMessage), status, body);
}

async function request<T>(
  path: string,
  init: RequestInit = {}
): Promise<FeedbackResult<T>> {
  const base = getApiBaseUrl();
  if (!base) {
    return failure("not_configured", messageFor("not_configured"));
  }

  try {
    const res = await fetch(`${base}${path}`, {
      ...init,
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        ...(init.headers ?? {}),
      },
    });
    const body = await readJson(res);
    if (!res.ok || body?.ok !== true) {
      return toFailure(res.status, body);
    }
    return body as T;
  } catch {
    return failure("network_error", messageFor("network_error"));
  }
}

export function getFeedbackMeta(): Promise<FeedbackResult<FeedbackMetaResult>> {
  return request<FeedbackMetaResult>("/api/feedback/types");
}

export function getFeedbackToken(): Promise<FeedbackResult<FormTokenResult>> {
  return request<FormTokenResult>("/api/feedback/token");
}

export function createTicket(
  input: CreateTicketInput
): Promise<FeedbackResult<CreateTicketResult>> {
  return request<CreateTicketResult>("/api/feedback", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** Requires both halves of the credential pair; neither travels in the URL. */
export function lookupTicket(
  reference: string,
  accessToken: string
): Promise<FeedbackResult<LookupTicketResult>> {
  return request<LookupTicketResult>("/api/feedback/lookup", {
    method: "POST",
    body: JSON.stringify({ reference, accessToken }),
  });
}

export function replyToTicket(
  reference: string,
  accessToken: string,
  body: string
): Promise<FeedbackResult<ReplyResult>> {
  return request<ReplyResult>("/api/feedback/reply", {
    method: "POST",
    body: JSON.stringify({ reference, accessToken, body }),
  });
}
