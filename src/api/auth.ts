/**
 * Email verification API client.
 *
 * One place that knows the endpoint shapes, the error codes and the messages
 * to show for each. Components stay free of status-code branching.
 *
 * All functions return a discriminated result instead of throwing, because
 * every failure mode here is something the UI must display, not an exception.
 */

import { SITE_CONFIG } from "../config/site";

const API_BASE = SITE_CONFIG.apiBaseUrl;

/**
 * Stable error codes the backend can return from the two endpoints.
 * Matching on these is safe; matching on message text is not.
 */
export type EmailErrorCode =
  | "validation_failed"
  | "EMAIL_DOMAIN_NOT_SUPPORTED"
  | "rate_limited"
  | "email_delivery_failed"
  | "email_not_configured"
  | "invalid_code"
  | "code_expired"
  | "code_already_used"
  | "code_invalidated"
  | "unsupported_media_type"
  | "network_error"
  | "unknown";

export interface EmailApiFailure {
  ok: false;
  code: EmailErrorCode;
  /** Always safe to render. Never contains a code or provider text. */
  message: string;
  /** Seconds until the caller may retry, when the server supplied it. */
  retryAfterSeconds?: number;
  /** Per-field messages from a validation failure. */
  fields?: Record<string, string>;
  /** HTTP status, for logging and for the rare case the UI needs it. */
  status?: number;
}

export interface SendCodeSuccess {
  ok: true;
  expiresInSeconds: number;
  resendAfterSeconds: number;
  quotaRemaining: number;
}

export interface VerifyCodeSuccess {
  ok: true;
  email: string;
  /**
   * Server-signed proof that this address was verified. The Contact page sends
   * it as `emailProofToken` on POST /api/contact; the client must never assert
   * verification itself.
   */
  emailProofToken: string;
  expiresInSeconds: number;
}

export type SendCodeResult = SendCodeSuccess | EmailApiFailure;
export type VerifyCodeResult = VerifyCodeSuccess | EmailApiFailure;

/** The message shown when the provider is not on the whitelist. */
export const DOMAIN_NOT_SUPPORTED_MESSAGE =
  "暂不支持该邮箱服务商，请使用 Gmail、Outlook、QQ 邮箱、网易邮箱等主流邮箱地址。";

/**
 * Maps a backend error code to the copy shown in the form.
 *
 * The backend also sends a message; this table exists so the UI can choose
 * wording (and language) independently, and so an unknown code still produces
 * something sensible rather than a raw identifier.
 */
function messageFor(code: EmailErrorCode, fallback?: string): string {
  switch (code) {
    case "EMAIL_DOMAIN_NOT_SUPPORTED":
      return DOMAIN_NOT_SUPPORTED_MESSAGE;
    case "validation_failed":
      return fallback || "请输入有效的邮箱地址。";
    case "rate_limited":
      return fallback || "请求过于频繁，请稍后再试。";
    case "email_delivery_failed":
      return "验证码邮件发送失败，请稍后重试。";
    case "email_not_configured":
      return "邮箱验证功能暂时不可用，请稍后再试。";
    case "invalid_code":
      return "验证码不正确，请检查后重试。";
    case "code_expired":
      return "验证码已过期，请重新获取。";
    case "code_already_used":
      return "该验证码已被使用，请重新获取。";
    case "code_invalidated":
      return "错误次数过多，该验证码已失效，请重新获取。";
    case "unsupported_media_type":
      return "请求格式有误，请刷新页面后重试。";
    case "network_error":
      return "网络连接失败，请检查网络后重试。";
    default:
      return fallback || "操作失败，请稍后重试。";
  }
}

/** Reads a JSON body without throwing on malformed input. */
async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function toFailure(status: number, body: Record<string, unknown> | null): EmailApiFailure {
  const rawCode = typeof body?.error === "string" ? body.error : "unknown";
  const code = rawCode as EmailErrorCode;
  const serverMessage = typeof body?.message === "string" ? body.message : undefined;
  const retryAfterSeconds =
    typeof body?.retryAfterSeconds === "number" ? body.retryAfterSeconds : undefined;
  const fields =
    body?.fields && typeof body.fields === "object"
      ? (body.fields as Record<string, string>)
      : undefined;

  return {
    ok: false,
    code,
    message: messageFor(code, serverMessage),
    retryAfterSeconds,
    fields,
    status,
  };
}

/**
 * A paused sandbox can take ~45s to wake, and the backend itself allows 8s for
 * the provider call. 60s covers both without hanging forever on a dead network.
 */
const TIMEOUT_MS = 60_000;

/**
 * POST /api/auth/email/send-code
 *
 * @param email address typed by the visitor
 */
export async function sendVerificationCode(email: string): Promise<SendCodeResult> {
  if (!API_BASE) {
    return {
      ok: false,
      code: "email_not_configured",
      message: messageFor("email_not_configured"),
    };
  }

  try {
    const res = await fetch(`${API_BASE}/api/auth/email/send-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({ email }),
    });

    const body = await readJson(res);

    if (!res.ok || body?.ok !== true) {
      return toFailure(res.status, body);
    }

    return {
      ok: true,
      expiresInSeconds: Number(body.expiresInSeconds) || 0,
      resendAfterSeconds: Number(body.resendAfterSeconds) || 0,
      quotaRemaining: Number(body.quotaRemaining) || 0,
    };
  } catch {
    return { ok: false, code: "network_error", message: messageFor("network_error") };
  }
}

/**
 * POST /api/auth/email/verify-code
 *
 * @param email address the code was sent to
 * @param code  the 6 digits the visitor typed
 */
export async function verifyEmailCode(
  email: string,
  code: string
): Promise<VerifyCodeResult> {
  if (!API_BASE) {
    return {
      ok: false,
      code: "email_not_configured",
      message: messageFor("email_not_configured"),
    };
  }

  try {
    const res = await fetch(`${API_BASE}/api/auth/email/verify-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({ email, code }),
    });

    const body = await readJson(res);

    if (!res.ok || body?.ok !== true) {
      return toFailure(res.status, body);
    }

    return {
      ok: true,
      email: String(body.email ?? email),
      emailProofToken: String(body.emailProofToken ?? ""),
      expiresInSeconds: Number(body.expiresInSeconds) || 0,
    };
  } catch {
    return { ok: false, code: "network_error", message: messageFor("network_error") };
  }
}
