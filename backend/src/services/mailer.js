/**
 * Resend transport.
 *
 * The single place in the code base that talks to the email provider. Keeping
 * it isolated means:
 *   - the API key is read from one location and never logged;
 *   - tests can replace `sendEmail` wholesale instead of hitting the network;
 *   - swapping providers later touches one file.
 *
 * Uses the global `fetch` (Node 18+) rather than the Resend SDK: one fewer
 * dependency, and the API is a plain JSON POST.
 *
 * Logging rules, enforced by construction:
 *   - never log the API key, the request body, the recipient in full, or the
 *     verification code;
 *   - the recipient is reduced to `u***@gmail.com`;
 *   - provider errors are summarised to a status code and a coarse reason.
 */

import { config, isEmailSendingConfigured } from "../config/index.js";

const PROVIDER_ENDPOINT = "/emails";

/**
 * Reduces an address to a form safe for logs: first character, three stars,
 * domain. "zhangsan@gmail.com" -> "z***@gmail.com". Anything unexpected
 * becomes "***" rather than being echoed.
 *
 * @param {string} email
 * @returns {string}
 */
export function maskEmail(email) {
  if (typeof email !== "string") return "***";
  const at = email.lastIndexOf("@");
  if (at < 1) return "***";
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  return `${local[0]}***@${domain}`;
}

/**
 * Maps a non-2xx provider response to a coarse reason that is safe to log and
 * to branch on, without leaking the provider's message to the client.
 *
 * @param {number} status
 * @returns {string}
 */
function reasonForStatus(status) {
  if (status === 401 || status === 403) return "auth_failed";
  if (status === 422) return "invalid_request";
  if (status === 429) return "provider_rate_limited";
  if (status >= 500) return "provider_unavailable";
  return "request_rejected";
}

/**
 * Sends one email through Resend.
 *
 * Never throws: the caller gets a result object, because a mail failure is an
 * expected operational condition (provider outage, bad address) and must not
 * crash a request handler or be mistaken for a programming error.
 *
 * @param {object} params
 * @param {string} params.to        recipient address
 * @param {string} params.subject   subject line
 * @param {string} params.text      plain-text body
 * @param {string} [params.html]    optional HTML body
 * @returns {Promise<{ok: boolean, id?: string, reason?: string, status?: number}>}
 */
export async function sendEmail({ to, subject, text, html }) {
  if (!isEmailSendingConfigured()) {
    return { ok: false, reason: "not_configured" };
  }

  if (typeof to !== "string" || !to.trim()) {
    return { ok: false, reason: "invalid_request" };
  }

  const payload = {
    from: config.resendFromEmail,
    to: [to],
    subject,
    text,
  };
  if (html) payload.html = html;

  let response;
  try {
    response = await fetch(`${config.resendApiBaseUrl}${PROVIDER_ENDPOINT}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${config.resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(config.resendTimeoutMs),
    });
  } catch (error) {
    // Timeout, DNS failure, TLS failure, connection reset.
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    const reason = timedOut ? "timeout" : "network_error";
    console.error(
      `[mail] send failed to=${maskEmail(to)} reason=${reason}`
    );
    return { ok: false, reason };
  }

  // Read the body as text first: a proxy in front of the API may answer with
  // HTML, and calling .json() on it would throw a parse error that hides the
  // real status code.
  let rawBody = "";
  try {
    rawBody = await response.text();
  } catch {
    rawBody = "";
  }

  if (!response.ok) {
    const reason = reasonForStatus(response.status);
    console.error(
      `[mail] send failed to=${maskEmail(to)} status=${response.status} reason=${reason}`
    );
    return { ok: false, reason, status: response.status };
  }

  // A 2xx without an id is still a send, but worth noting.
  let id;
  try {
    id = JSON.parse(rawBody)?.id;
  } catch {
    id = undefined;
  }

  console.log(`[mail] sent to=${maskEmail(to)} id=${id ? "present" : "absent"}`);
  return { ok: true, id };
}
