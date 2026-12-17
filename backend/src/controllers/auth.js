/**
 * Email verification endpoints.
 *
 * Controllers stay thin: read the request, apply the whitelist gate, call one
 * service function, pick a status code. Policy lives in the service layer.
 *
 * Response hygiene, applied to every path here:
 *   - the code is never echoed, in any field, on success or failure;
 *   - failure bodies never reveal whether an address exists elsewhere in the
 *     system, nor how many guesses remain;
 *   - the provider's own error text is never forwarded.
 */

import { config, isEmailSendingConfigured } from "../config/index.js";
import { isValidEmail, normalizeEmail } from "../utils/validation.js";
import { isEmailDomainAllowed } from "../services/emailAllowlist.js";
import { hashIp } from "../utils/token.js";
import { AppError } from "../utils/errors.js";
import {
  sendVerificationCode,
  verifyCode,
  EMAIL_DOMAIN_UNSUPPORTED,
} from "../services/emailVerification.js";

/**
 * Validates and normalises the `email` field, then applies the whitelist.
 *
 * Throws AppError so the shared error handler produces the standard body.
 * The order is deliberate: format first (a malformed value is a client bug),
 * domain second (a well-formed address from an unsupported provider is a
 * policy decision the frontend shows differently).
 *
 * @param {unknown} raw
 * @returns {string} normalised address
 */
function requireSupportedEmail(raw) {
  if (!isValidEmail(raw)) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "Please enter a valid email address.",
      fields: { email: "Please enter a valid email address." },
    });
  }

  const email = normalizeEmail(raw);

  if (!isEmailDomainAllowed(email)) {
    throw new AppError(EMAIL_DOMAIN_UNSUPPORTED.code, {
      status: 400,
      message: EMAIL_DOMAIN_UNSUPPORTED.message,
      fields: { email: EMAIL_DOMAIN_UNSUPPORTED.message },
    });
  }

  return email;
}

/** Rejects anything that is not a plausible digit string, without echoing it. */
function requireCodeShape(raw) {
  const value = typeof raw === "string" ? raw.trim() : "";
  const pattern = new RegExp(`^\\d{${config.emailCodeLength}}$`);
  if (!pattern.test(value)) {
    throw new AppError("invalid_code", {
      status: 400,
      message: "That code is not valid. Please check it and try again.",
    });
  }
  return value;
}

/**
 * POST /api/auth/email/send-code
 *
 * Body: { email }
 *
 * 200 { ok, expiresInSeconds, resendAfterSeconds, quotaRemaining }
 * 400 { ok:false, error:"validation_failed" | "EMAIL_DOMAIN_NOT_SUPPORTED" }
 * 429 { ok:false, error:"rate_limited", retryAfterSeconds }
 * 502 { ok:false, error:"email_delivery_failed" }
 * 503 { ok:false, error:"email_not_configured" }
 */
export async function sendCode(req, res, next) {
  try {
    if (!isEmailSendingConfigured()) {
      throw new AppError("email_not_configured", {
        status: 503,
        message: "Email verification is not available right now.",
      });
    }

    const body = req.body && typeof req.body === "object" ? req.body : {};
    const email = requireSupportedEmail(body.email);

    const result = await sendVerificationCode({
      email,
      ipHash: hashIp(req.ip),
    });

    return res.status(200).json({
      ok: true,
      expiresInSeconds: result.expiresInSeconds,
      resendAfterSeconds: result.resendAfterSeconds,
      quotaRemaining: result.quotaRemaining,
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * POST /api/auth/email/verify-code
 *
 * Body: { email, code }
 *
 * 200 { ok, verified:true, emailProofToken, expiresInSeconds }
 * 400 { ok:false, error:"invalid_code"|"code_expired"|"code_already_used"|
 *                        "code_invalidated"|"EMAIL_DOMAIN_NOT_SUPPORTED" }
 * 429 { ok:false, error:"rate_limited", retryAfterSeconds }
 *
 * Note what is absent from every failure body: an attempt counter. Telling a
 * caller how many guesses remain hands them a precise budget.
 */
export function verifyCodeHandler(req, res, next) {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};

    const email = requireSupportedEmail(body.email);
    const code = requireCodeShape(body.code);

    const result = verifyCode({ email, code, ipHash: hashIp(req.ip) });

    return res.status(200).json({
      ok: true,
      verified: true,
      email: result.email,
      emailProofToken: result.emailProofToken,
      expiresInSeconds: result.expiresInSeconds,
    });
  } catch (error) {
    return next(error);
  }
}
