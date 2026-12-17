/**
 * Email verification API client.
 *
 * One place that knows the endpoint shapes, the error codes and the messages
 * to show for each. Components stay free of status-code branching.
 *
 * All functions return a discriminated result instead of throwing, because
 * every failure mode here is something the UI must display, not an exception.
 */

import { getApiBaseUrl } from "../config/site";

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
  | "not_found"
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
  "This email provider is not supported yet. Please use a mainstream provider such as Gmail, Outlook, QQ Mail, or NetEase Mail.";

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
      return fallback || "Enter a valid email address.";
    case "rate_limited":
      return fallback || "Too many requests. Please wait a moment and try again.";
    case "email_delivery_failed":
      return "We could not send the verification email. Please try again shortly.";
    case "email_not_configured":
      return "Email verification is temporarily unavailable. Please try again later.";
    case "invalid_code":
      return "That verification code is incorrect. Check it and try again.";
    case "code_expired":
      return "That verification code has expired. Request a new one.";
    case "code_already_used":
      return "That verification code has already been used. Request a new one.";
    case "code_invalidated":
      return "Too many incorrect attempts, so this code was cancelled. Request a new one.";
    case "unsupported_media_type":
      return "The request was malformed. Refresh the page and try again.";
    case "network_error":
      return "Network connection failed. Check your connection and try again.";
    default:
      return fallback || "Something went wrong. Please try again.";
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
  // A 404 with no JSON error body means the request matched no route at all:
  // a stale API build or a wrong base URL. Reporting that honestly is what
  // stops the UI from surfacing a bare "Not found" with no explanation. A 404
  // that DOES carry an error code is a real API answer and is handled below.
  if (status === 404 && typeof body?.error !== "string") {
    return {
      ok: false,
      code: "not_found",
      message:
        "The email verification endpoint was not found (HTTP 404). The site may be running an older API build — refresh the page, and contact us if it keeps happening.",
      status,
    };
  }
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
  // Read at call time, not at import: the value is injected at build time and
  // tests (and a rebuilt bundle) must see the current one.
  const API_BASE = getApiBaseUrl();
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
  const API_BASE = getApiBaseUrl();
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
