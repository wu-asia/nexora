/**
 * Cloudflare Turnstile server-side verification (siteverify).
 *
 * The Turnstile widget already exists on the Cloudflare dashboard; this module
 * only verifies tokens the frontend obtained there. Per Cloudflare's official
 * integration guidance:
 *
 *   - the browser never talks to siteverify directly; the flow is always
 *     browser -> this backend -> siteverify;
 *   - verification requires success === true, the expected per-endpoint action
 *     and a frontend hostname from the deployment allow-list;
 *   - tokens are single-use: siteverify rejects replays (timeout-or-duplicate),
 *     and the SPA resets its widget after every attempt;
 *   - network failures, timeouts, malformed responses and an invalid secret all
 *     fail CLOSED: the protected endpoint must never proceed on uncertainty.
 *
 * The secret lives in TURNSTILE_SECRET_KEY (loaded by config). It is never
 * logged, never returned by any response and never written to Git.
 */

import { config } from "../config/index.js";

export const SITEVERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** Cloudflare rejects longer tokens before our request even matters. */
export const MAX_TOKEN_LENGTH = 2048;

/**
 * Stable error codes surfaced to clients through AppError:
 *   - MISSING_TOKEN  the request carried no usable token (user error, 400)
 *   - FAILED         verification explicitly failed (bad/expired/replayed
 *                    token, wrong action, wrong hostname — 403)
 *   - UNAVAILABLE    siteverify could not be reached or answered abnormally,
 *                    or the secret was rejected (transient or deployment
 *                    fault — 503, fail closed)
 *   - UNCONFIGURED   enforcement is on but no secret is configured (503,
 *                    fail closed)
 */
export const TURNSTILE_ERRORS = Object.freeze({
  MISSING_TOKEN: "turnstile_token_missing",
  FAILED: "turnstile_verification_failed",
  UNAVAILABLE: "turnstile_unavailable",
  UNCONFIGURED: "turnstile_unconfigured",
});

/** Whether protected endpoints must verify tokens on this deployment. */
export function isTurnstileEnforced(cfg = config) {
  return Boolean(cfg.turnstileEnforced);
}

function normalizeHostname(value) {
  return String(value ?? "").trim().toLowerCase().replace(/\/+$/, "");
}

function hostnameAllowed(hostname, cfg) {
  const allowlist = cfg.turnstileAllowedHostnames ?? [];
  return allowlist.map(normalizeHostname).includes(normalizeHostname(hostname));
}

/**
 * Verifies one Turnstile token for one business action.
 *
 * @param {object} params
 * @param {string} params.token       the cf-turnstile-response value
 * @param {string} params.action      the expected action the widget was
 *                                    rendered with (e.g. "signup")
 * @param {string|null} [params.remoteip]  the caller IP (best effort)
 * @param {object} [params.cfg]       config override (tests)
 * @param {typeof globalThis.fetch} [params.fetchImpl] fetch override (tests)
 * @returns {Promise<
 *   { ok: true, action: string, hostname: string } |
 *   { ok: false, code: string, reason: string }
 * >}
 */
export async function verifyTurnstileToken({
  token,
  action,
  remoteip = null,
  cfg = config,
  fetchImpl = globalThis.fetch,
} = {}) {
  if (!cfg.turnstileSecretKey) {
    // Fail closed: enforcement without a secret can never pass.
    return { ok: false, code: TURNSTILE_ERRORS.UNCONFIGURED, reason: "secret_missing" };
  }

  if (typeof token !== "string" || token.trim().length === 0) {
    return { ok: false, code: TURNSTILE_ERRORS.MISSING_TOKEN, reason: "missing" };
  }
  if (token.length > MAX_TOKEN_LENGTH) {
    return { ok: false, code: TURNSTILE_ERRORS.MISSING_TOKEN, reason: "oversized" };
  }

  const body = new URLSearchParams({
    secret: cfg.turnstileSecretKey,
    response: token,
  });
  if (remoteip) body.set("remoteip", remoteip);

  let payload;
  try {
    const response = await fetchImpl(SITEVERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(cfg.turnstileSiteverifyTimeoutMs),
    });
    if (!response.ok) {
      return {
        ok: false,
        code: TURNSTILE_ERRORS.UNAVAILABLE,
        reason: `siteverify_http_${response.status}`,
      };
    }
    payload = await response.json();
  } catch (error) {
    // Timeout, DNS failure, connection reset, non-JSON body — all ambiguous.
    // Fail closed; the client may retry with a fresh token.
    return {
      ok: false,
      code: TURNSTILE_ERRORS.UNAVAILABLE,
      reason: error?.name === "TimeoutError" ? "siteverify_timeout" : "siteverify_unreachable",
    };
  }

  if (!payload || payload.success !== true) {
    return {
      ok: false,
      code: TURNSTILE_ERRORS.FAILED,
      reason: Array.isArray(payload?.["error-codes"])
        ? payload["error-codes"].join(",")
        : "verification_failed",
    };
  }
  if (payload.action !== action) {
    return { ok: false, code: TURNSTILE_ERRORS.FAILED, reason: "action_mismatch" };
  }
  if (!hostnameAllowed(payload.hostname, cfg)) {
    return { ok: false, code: TURNSTILE_ERRORS.FAILED, reason: "hostname_mismatch" };
  }
  return { ok: true, action: payload.action, hostname: payload.hostname };
}
