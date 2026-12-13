/**
 * Email verification — issue and consume 6-digit codes.
 *
 * Security properties this module is responsible for, and how each is met:
 *
 *   1. The code is never stored or logged in clear.
 *        Only sha256(IP_SALT:email:code) is written. The plaintext exists in
 *        memory long enough to be put in the email body.
 *
 *   2. Codes are unguessable and unbiased.
 *        crypto.randomInt over the full 10^n range, zero-padded. Math.random
 *        would be predictable; modulo on a random byte would bias low digits.
 *
 *   3. Requesting a new code kills the old one.
 *        invalidateLiveCodes() then insertCode(), in one transaction. A
 *        partial unique index backs this up, so the guarantee cannot be lost
 *        to a race.
 *
 *   4. A code is consumed exactly once.
 *        consumeCode() is a conditional UPDATE; `changes === 1` is the only
 *        proof of victory. Two concurrent verifies cannot both win.
 *
 *   5. The daily quota cannot be bypassed by changing IP.
 *        The quota is counted per address from the send ledger, not from the
 *        IP-keyed rate limiter.
 *
 *   6. A failed send still costs quota.
 *        The ledger row is written *before* the provider call and updated
 *        afterwards, so a crash or a provider outage cannot be turned into
 *        unlimited retries.
 *
 *   7. A verified address is proven by a server-signed token.
 *        Never by a client-supplied `emailVerified: true`.
 */

import crypto from "node:crypto";
import { config } from "../config/index.js";
import { transaction } from "../database/index.js";
import * as repo from "../repositories/verificationCodes.js";
import * as policyRepo from "../repositories/emailPolicy.js";
import { sendEmail, maskEmail } from "./mailer.js";
import { issueEmailProofToken, verifyEmailProofToken } from "../utils/token.js";
import { AppError } from "../utils/errors.js";
import {
  EMAIL_DOMAIN_NOT_SUPPORTED,
  EMAIL_DOMAIN_NOT_SUPPORTED_MESSAGE,
} from "../utils/validation.js";

// ---------------------------------------------------------------------------
// Field helpers
// ---------------------------------------------------------------------------

/** UTC calendar day as 'YYYY-MM-DD'. UTC, not local, so the quota is stable. */
export function quotaDayFor(date = new Date()) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/**
 * Generates a zero-padded numeric code using a CSPRNG.
 *
 * @param {number} length number of digits
 * @returns {string}
 */
export function generateCode(length = config.emailCodeLength) {
  const max = 10 ** length;
  const value = crypto.randomInt(0, max);
  return String(value).padStart(length, "0");
}

/**
 * Hashes a code for storage. The address is part of the input so a digest
 * cannot be moved between rows, and the salt means a stolen database alone
 * does not let an attacker enumerate the 10^6 possible codes offline.
 */
export function hashCode(email, code) {
  return crypto
    .createHash("sha256")
    .update(`${config.ipSalt}:${email}:${code}`)
    .digest("hex");
}

/**
 * Constant-time compare of two hex digests.
 * Digests are fixed-length hex, so a length check alone leaks nothing.
 */
function digestEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/** ISO-8601 UTC string `seconds` from now, in SQLite's 'YYYY-MM-DD HH:MM:SS'. */
function isoFromNow(seconds) {
  return new Date(Date.now() + seconds * 1000)
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, "");
}

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Provider/transport failure. Never exposes the provider's message. */
function deliveryFailedError() {
  return new AppError("email_delivery_failed", {
    status: 502,
    message:
      "We could not send the email right now. Please try again in a few minutes.",
  });
}

/** The daily quota or the resend cooldown is in the way. */
function throttledError(message, retryAfterSeconds) {
  const error = new AppError("rate_limited", { status: 429, message });
  error.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  return error;
}

/**
 * How long the resend cooldown still applies, in seconds; 0 means free to send.
 *
 * The cooldown exists to stop a second email from voiding a code the visitor
 * may still be typing. That protection is only meaningful while the previous
 * send left a usable code behind:
 *
 *   - the code is still live            → wait (normal case)
 *   - the code was consumed / burned    → no wait; there is nothing to protect,
 *     and forcing a wait here produces the "your code expired, now wait five
 *     more minutes" dead end
 *   - the previous send failed          → wait; otherwise a broken provider
 *     turns every retry into another provider call
 *
 * @param {string} email
 * @param {number} cooldownSeconds
 * @returns {number}
 */
function cooldownWaitFor(email, cooldownSeconds) {
  const state = repo.cooldownState(email, cooldownSeconds);
  if (state.retryAfterSeconds <= 0) return 0;
  if (state.blockedByFailedSend) return state.retryAfterSeconds;
  // A live code still exists → the cooldown is still doing its job.
  if (repo.findLiveCode(email)) return state.retryAfterSeconds;
  return 0;
}

// ---------------------------------------------------------------------------
// Send
// ---------------------------------------------------------------------------

/**
 * Resolves the sending rules for one address at request time.
 * `dailyLimit === null` means the owner granted this address an unlimited
 * allowance; the IP limiter still applies and is never overridden.
 */
function rulesFor(email) {
  const policy = policyRepo.getPolicy();
  const override = policyRepo.getOverride(email);
  return {
    policy,
    // An existing override with NULL deliberately means "unlimited"; only a
    // missing override falls back to the configured daily limit.
    dailyLimit: override ? override.daily_limit : policy.daily_limit_per_email,
    cooldownSeconds: override?.cooldown_seconds ?? policy.cooldown_seconds,
  };
}

function assertSendingOpen(policy) {
  if (policy.paused) {
    throw new AppError("email_sending_paused", {
      status: 503,
      message: "Verification email sending is temporarily paused. Please try again later.",
    });
  }
  if (policy.global_daily_limit > 0 && repo.sendLogStats().today >= policy.global_daily_limit) {
    throw throttledError(
      "Today's email sending quota has been reached. Please try again tomorrow.",
      secondsUntilUtcMidnight()
    );
  }
}

/**
 * Issues and emails a verification code.
 *
 * Order matters and is deliberate:
 *   1. quota check (cheap, read-only)
 *   2. cooldown check (cheap, read-only)
 *   3. reserve a ledger slot + replace the live code, in one transaction
 *   4. call the provider
 *   5. record the outcome on the reserved slot
 *
 * Steps 1–2 can be stale by the time 3 runs, which is why step 3 re-checks the
 * quota inside the transaction. Steps 3 and 4 are split so that a provider
 * stall cannot hold a write lock open.
 *
 * @param {object} params
 * @param {string} params.email   normalised, whitelisted address
 * @param {string|null} params.ipHash
 * @returns {Promise<{expiresInSeconds:number, resendAfterSeconds:number, quotaRemaining:number}>}
 */
export async function sendVerificationCode({ email, ipHash = null }) {
  const today = quotaDayFor();
  const { policy, dailyLimit, cooldownSeconds: cooldown } = rulesFor(email);

  assertSendingOpen(policy);

  // --- 1 & 2: cheap pre-checks, so an obviously-throttled request never
  // touches the write path.
  const usedBefore = repo.countSendsForDay(email, today);
  if (dailyLimit !== null && usedBefore >= dailyLimit) {
    throw throttledError(
      "This address has reached today's limit for verification codes. Please try again tomorrow.",
      secondsUntilUtcMidnight()
    );
  }

  const preWait = cooldownWaitFor(email, cooldown);
  if (preWait > 0) {
    throw throttledError(
      "A code was sent recently. Please wait a few minutes before requesting another.",
      preWait
    );
  }

  const code = generateCode();
  const codeHash = hashCode(email, code);
  const expiresAt = isoFromNow(config.emailCodeTtlSeconds);

  // --- 3: reserve the slot and replace the live code atomically.
  const reserved = transaction(() => {
    // Re-check inside the transaction: two requests arriving together both
    // pass the pre-check above, and without this the pair could exceed the
    // daily limit.
    assertSendingOpen(policy);
    const usedNow = repo.countSendsForDay(email, today);
    if (dailyLimit !== null && usedNow >= dailyLimit) {
      return { ok: false, reason: "daily_limit" };
    }
    // Same rule as above, re-evaluated inside the transaction so two requests
    // arriving together cannot both slip through.
    const stillWaiting = cooldownWaitFor(email, cooldown);
    if (stillWaiting > 0) {
      return { ok: false, reason: "cooldown", retryAfterSeconds: stillWaiting };
    }

    // Claim the slot first. If the provider call later fails, this row is
    // updated to 'failed' but still counts against the quota.
    const logId = repo.insertSendLog({
      email,
      quotaDay: today,
      outcome: "failed", // pessimistic default, flipped to 'sent' on success
      reason: "pending",
      ipHash,
    });

    // Kill the previous live code, then insert the new one. The partial
    // unique index makes it impossible for two live codes to coexist.
    repo.invalidateLiveCodes(email);
    const inserted = repo.insertCode({
      email,
      codeHash,
      expiresAt,
      ipHash,
    });

    if (!inserted.ok) {
      // Someone else inserted between our two statements. Their code is live;
      // ours was never sent, so release the slot we just claimed.
      return { ok: false, reason: "conflict", logId };
    }

    return { ok: true, logId, codeId: inserted.id };
  });

  if (!reserved.ok) {
    if (reserved.reason === "daily_limit") {
      throw throttledError(
        "This address has reached today's limit for verification codes. Please try again tomorrow.",
        secondsUntilUtcMidnight()
      );
    }
    if (reserved.reason === "cooldown") {
      throw throttledError(
        "A code was sent recently. Please wait a few minutes before requesting another.",
        reserved.retryAfterSeconds
      );
    }
    // A concurrent request won the race for this address. Tell the caller to
    // retry shortly rather than sending a second email.
    throw throttledError(
      "A code was just sent to this address. Please wait a moment and try again.",
      60
    );
  }

  // --- opportunistic housekeeping: drop rows nobody will look at again
  try {
    repo.sweepDeadCodes(1);
  } catch {
    // Never let cleanup break a send.
  }

  // --- 4: deliver. Outside the transaction on purpose.
  const result = await sendEmail({
    to: email,
    subject: `Your Nexora verification code: ${code}`,
    text: buildTextBody(code),
    html: buildHtmlBody(code),
  });

  // --- 5: record the real outcome. The slot stays consumed either way.
  try {
    repo.updateSendOutcome(reserved.logId, {
      outcome: result.ok ? "sent" : "failed",
      reason: result.ok ? null : (result.reason ?? "unknown"),
    });
  } catch {
    // Logging the outcome is best-effort; the send already happened.
  }

  if (!result.ok) {
    // The code row exists but will never be delivered. Delete it rather than
    // invalidate it: an invalidated row is indistinguishable, to the verify
    // path, from a code the visitor burned by guessing wrong — and "your code
    // was invalidated" would then be shown for a code nobody ever received.
    // With no row at all the verify path answers the neutral `invalid_code`.
    try {
      repo.deleteCode(reserved.codeId);
    } catch {
      /* best effort */
    }
    throw deliveryFailedError();
  }

  const usedAfter = repo.countSendsForDay(email, today);

  return {
    expiresInSeconds: config.emailCodeTtlSeconds,
    resendAfterSeconds: cooldown,
    quotaRemaining: dailyLimit === null ? null : Math.max(0, dailyLimit - usedAfter),
  };
}

/** Seconds until the next UTC midnight — when the daily quota resets. */
function secondsUntilUtcMidnight(now = new Date()) {
  const next = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate() + 1,
    0,
    0,
    0
  );
  return Math.max(1, Math.ceil((next - now.getTime()) / 1000));
}

function buildTextBody(code) {
  return [
    `Your Nexora verification code is: ${code}`,
    "",
    `This code expires in ${Math.round(config.emailCodeTtlSeconds / 60)} minutes and can be used once.`,
    "",
    "If you did not request this code, you can ignore this email. Do not share the code with anyone — Nexora staff will never ask you for it.",
    "",
    "— Nexora",
  ].join("\n");
}

function buildHtmlBody(code) {
  // Inline styles only: email clients strip <style> blocks.
  return `<!doctype html>
<html><body style="margin:0;padding:24px;background:#f5f5f7;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1d1d1f;">
  <div style="max-width:520px;margin:0 auto;background:#ffffff;border-radius:12px;padding:32px;">
    <p style="margin:0 0 8px;font-size:14px;letter-spacing:.08em;text-transform:uppercase;color:#6e6e73;">Nexora</p>
    <h1 style="margin:0 0 16px;font-size:20px;font-weight:600;">Verify your email address</h1>
    <p style="margin:0 0 24px;font-size:15px;line-height:1.6;color:#3a3a3c;">Enter this code to continue. It expires in ${Math.round(config.emailCodeTtlSeconds / 60)} minutes and can be used once.</p>
    <div style="margin:0 0 24px;padding:20px;background:#f5f5f7;border-radius:8px;text-align:center;">
      <span style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:32px;letter-spacing:.28em;font-weight:600;">${code}</span>
    </div>
    <p style="margin:0;font-size:13px;line-height:1.6;color:#6e6e73;">If you did not request this code, you can ignore this email. Nexora staff will never ask you for it.</p>
  </div>
</body></html>`;
}

// ---------------------------------------------------------------------------
// Verify
// ---------------------------------------------------------------------------

/**
 * Checks a submitted code and, on success, issues a proof token.
 *
 * Failure responses deliberately do NOT include how many attempts remain: that
 * number tells an attacker exactly how large a guessing budget is left, and it
 * is visible across IP addresses. The client learns only that the code was
 * wrong, was expired, or is no longer valid.
 *
 * @param {object} params
 * @param {string} params.email   normalised address
 * @param {string} params.code    what the visitor typed
 * @returns {{ emailProofToken: string, expiresInSeconds: number, email: string }}
 */
export function verifyCode({ email, code }) {
  const live = repo.findLiveCode(email);

  if (!live) {
    // Distinguish the three "no usable code" cases, purely so the message is
    // useful. None of them reveals whether the address exists anywhere.
    //
    // Order matters: an already-consumed code is *also* expired in the common
    // case (it was used, then its TTL ran out), so "used" must be checked
    // before "expired" or the more specific answer is unreachable.
    const latest = repo.findLatestCode(email);
    if (latest && latest.consumed_at) {
      throw new AppError("code_already_used", {
        status: 400,
        message: "That code has already been used. Please request a new one.",
      });
    }
    if (latest && latest.invalidated_at) {
      throw new AppError("code_invalidated", {
        status: 400,
        message:
          "That code is no longer valid — please request a new one.",
      });
    }
    if (latest) {
      throw new AppError("code_expired", {
        status: 400,
        message: "That code has expired. Please request a new one.",
      });
    }
    throw new AppError("invalid_code", {
      status: 400,
      message: "That code is not valid. Please check it and try again.",
    });
  }

  if (!digestEquals(hashCode(email, code), live.code_hash)) {
    // Wrong guess. Count it, and burn the code once the budget is gone.
    const attempts = repo.incrementAttempts(live.id);
    if (attempts !== null && attempts >= config.emailCodeMaxAttempts) {
      repo.invalidateCode(live.id);
      throw new AppError("code_invalidated", {
        status: 400,
        message:
          "Too many incorrect attempts. That code is no longer valid — please request a new one.",
      });
    }
    // Same shape as the "no code" case, with no attempt counter attached.
    throw new AppError("invalid_code", {
      status: 400,
      message: "That code is not valid. Please check it and try again.",
    });
  }

  // Correct code. Consume it atomically — if another request already did,
  // this one loses and must not receive a proof.
  const consumed = repo.consumeCode(live.id);
  if (!consumed) {
    throw new AppError("code_already_used", {
      status: 400,
      message: "That code has already been used. Please request a new one.",
    });
  }

  return {
    email,
    emailProofToken: issueEmailProofToken(email),
    expiresInSeconds: config.emailProofTtlSeconds,
  };
}

/**
 * Whether a proof token is good for this address. Exported so later phases
 * (ticket submission) can require proof without re-implementing the rules.
 *
 * @param {string} token
 * @param {string} email
 * @returns {boolean}
 */
export function isVerifiedEmail(token, email) {
  return verifyEmailProofToken(token, email).ok;
}

/** Re-exported so controllers can turn a decision into a message. */
export const EMAIL_DOMAIN_UNSUPPORTED = {
  code: EMAIL_DOMAIN_NOT_SUPPORTED,
  message: EMAIL_DOMAIN_NOT_SUPPORTED_MESSAGE,
};

export { maskEmail };
