/**
 * Registered user authentication.
 *
 * Completely separate from administrator authentication and the visitor
 * credential model:
 *   - passwords use the shared scrypt format (utils/password.js), never
 *     returned, trimmed or logged;
 *   - codes live in user_email_codes with purpose 'register' | 'reset' and a
 *     distinct hash domain, so a visitor or admin code can never be replayed;
 *   - sessions live in user_sessions under their own cookie (nexora_user);
 *   - every failure to sign in surfaces one generic 401 invalid_credentials.
 */

import crypto from "node:crypto";
import { config } from "../config/index.js";
import { transaction } from "../database/index.js";
import * as userRepo from "../repositories/users.js";
import * as sessionRepo from "../repositories/userSessions.js";
import * as codeRepo from "../repositories/userEmailCodes.js";
import { sendEmail, maskEmail } from "./mailer.js";
import {
  hashPassword,
  hasUsablePasswordHash,
  verifyPassword,
} from "../utils/password.js";
import { AppError } from "../utils/errors.js";
import {
  isValidEmail,
  normalizeEmail,
  cleanText,
  EMAIL_DOMAIN_NOT_SUPPORTED,
} from "../utils/validation.js";
import { isEmailDomainAllowed } from "./emailAllowlist.js";
import { validatePassword } from "../utils/credentials.js";

/** Required wording when registration is attempted from a non-allowlisted domain. */
const EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE = "This email domain is not currently supported.";

const HASH_DOMAIN = "user";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function hashUserCode(email, purpose, code) {
  return sha256(`${config.ipSalt}:${HASH_DOMAIN}-${purpose}:${email}:${code}`);
}

export function digestEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function newToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function isoFromNow(seconds) {
  return new Date(Date.now() + seconds * 1000)
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, "");
}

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

export function generateUserCode(length = 6) {
  const max = 10 ** length;
  return String(crypto.randomInt(0, max)).padStart(length, "0");
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

/** Validates + normalises an address against the provider whitelist. */
export function requireSupportedEmail(raw) {
  const email = normalizeEmail(raw);
  if (!isValidEmail(email)) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "Enter a valid email address.",
      fields: { email: "Enter a valid email address." },
    });
  }
  if (!isEmailDomainAllowed(email)) {
    throw new AppError(EMAIL_DOMAIN_NOT_SUPPORTED, {
      status: 400,
      message: EMAIL_DOMAIN_NOT_ALLOWED_MESSAGE,
    });
  }
  return email;
}

/**
 * Format check for existing-account recovery flows. Password reset must keep
 * working for an account whose domain an administrator later removed from the
 * registration allowlist; the allowlist governs new registrations, not login
 * or recovery of already-verified accounts.
 */
function requireAccountEmail(raw) {
  const email = normalizeEmail(raw);
  if (!isValidEmail(email)) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "Enter a valid email address.",
      fields: { email: "Enter a valid email address." },
    });
  }
  return email;
}

function assertPassword(value) {
  const message = validatePassword(value);
  if (message) {
    throw new AppError("validation_failed", {
      status: 400,
      message,
      fields: { password: message },
    });
  }
  return value;
}

function normaliseDisplayName(raw, { required = false } = {}) {
  if (raw === undefined || raw === null || raw === "") {
    if (required) {
      throw new AppError("validation_failed", {
        status: 400,
        message: "Please correct the highlighted fields.",
        fields: { displayName: "Name is required." },
      });
    }
    return null;
  }
  if (typeof raw !== "string") {
    throw new AppError("validation_failed", {
      status: 400,
      message: "Please correct the highlighted fields.",
      fields: { displayName: "Enter a valid name." },
    });
  }
  const cleaned = cleanText(raw).replace(/\n+/g, " ");
  if (cleaned.length < 2 || cleaned.length > 80) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "Please correct the highlighted fields.",
      fields: { displayName: "Name must be between 2 and 80 characters." },
    });
  }
  return cleaned;
}

// ---------------------------------------------------------------------------
// Throttling helpers
// ---------------------------------------------------------------------------

function throttled(message, retryAfterSeconds) {
  const error = new AppError("rate_limited", { status: 429, message });
  error.retryAfterSeconds = Math.max(1, Math.ceil(retryAfterSeconds));
  return error;
}

function deliveryFailed(message = "We could not send the email right now. Please try again in a few minutes.") {
  return new AppError("email_delivery_failed", { status: 502, message });
}

// ---------------------------------------------------------------------------
// Email codes
// ---------------------------------------------------------------------------

function codeEmailCopy(purpose, code) {
  if (purpose === "reset") {
    return {
      subject: "Your Nexora password reset code",
      text: [
        `Your Nexora password reset code is: ${code}`,
        "",
        `This code expires in ${Math.round(config.userCodeTtlSeconds / 60)} minutes and can be used once.`,
        "If you did not request a password reset, you can ignore this email — your password has not been changed.",
        "Do not share the code with anyone. Nexora staff will never ask you for it.",
        "",
        "— Nexora",
      ].join("\n"),
    };
  }
  return {
    subject: "Your Nexora verification code",
    text: [
      `Your Nexora verification code is: ${code}`,
      "",
      `This code expires in ${Math.round(config.userCodeTtlSeconds / 60)} minutes and can be used once.`,
      "If you did not create a Nexora account, you can ignore this email.",
      "Do not share the code with anyone. Nexora staff will never ask you for it.",
      "",
      "— Nexora",
    ].join("\n"),
  };
}

/**
 * Issues and sends one code. When `deliver` is false (unknown address or an
 * address that cannot use this flow) the request still consumes a ledger slot
 * and returns the same generic result, so callers cannot enumerate accounts.
 */
async function issueUserCode({ email, purpose, ipHash = null, deliver }) {
  const today = codeRepo.quotaDayFor();
  const cooldown = config.userCodeResendCooldownSeconds;

  const usedBefore = codeRepo.countSendsForDay(email, purpose, today);
  if (usedBefore >= config.userCodeDailyLimit) {
    throw throttled(
      "This address has reached today's limit for verification codes. Please try again tomorrow.",
      secondsUntilUtcMidnight()
    );
  }
  const preWait = codeRepo.cooldownRetryAfter(email, purpose, cooldown);
  if (preWait > 0) {
    throw throttled(
      "A code was sent recently. Please wait a moment before requesting another.",
      preWait
    );
  }

  const code = generateUserCode();
  const codeHash = hashUserCode(email, purpose, code);
  const expiresAt = isoFromNow(config.userCodeTtlSeconds);

  const reserved = transaction(() => {
    const usedNow = codeRepo.countSendsForDay(email, purpose, today);
    if (usedNow >= config.userCodeDailyLimit) {
      return { ok: false, reason: "daily_limit" };
    }
    const stillWaiting = codeRepo.cooldownRetryAfter(email, purpose, cooldown);
    if (stillWaiting > 0) {
      return { ok: false, reason: "cooldown", retryAfterSeconds: stillWaiting };
    }

    const logId = codeRepo.insertSendLog({
      email,
      purpose,
      quotaDay: today,
      outcome: deliver ? "failed" : "skipped",
      reason: deliver ? "pending" : "not_deliverable",
      ipHash,
    });

    if (!deliver) {
      return { ok: true, logId, codeId: null, skipped: true };
    }

    codeRepo.invalidateLiveCodes(email, purpose);
    const inserted = codeRepo.insertCode({
      email,
      purpose,
      codeHash,
      expiresAt,
      ipHash,
    });
    if (!inserted.ok) {
      return { ok: false, reason: "conflict", logId };
    }
    return { ok: true, logId, codeId: inserted.id, skipped: false };
  });

  if (!reserved.ok) {
    if (reserved.reason === "daily_limit") {
      throw throttled(
        "This address has reached today's limit for verification codes. Please try again tomorrow.",
        secondsUntilUtcMidnight()
      );
    }
    if (reserved.reason === "cooldown") {
      throw throttled(
        "A code was sent recently. Please wait a moment before requesting another.",
        reserved.retryAfterSeconds
      );
    }
    throw throttled(
      "A code was just sent to this address. Please wait a moment and try again.",
      60
    );
  }

  try {
    codeRepo.sweepDeadCodes(1);
  } catch {
    /* best effort */
  }

  if (reserved.skipped) {
    const usedAfter = codeRepo.countSendsForDay(email, purpose, today);
    return {
      expiresInSeconds: config.userCodeTtlSeconds,
      resendAfterSeconds: cooldown,
      quotaRemaining: Math.max(0, config.userCodeDailyLimit - usedAfter),
    };
  }

  const copy = codeEmailCopy(purpose, code);
  const result = await sendEmail({ to: email, subject: copy.subject, text: copy.text });

  try {
    codeRepo.updateSendOutcome(reserved.logId, {
      outcome: result.ok ? "sent" : "failed",
      reason: result.ok ? null : result.reason ?? "unknown",
    });
  } catch {
    /* best effort */
  }

  if (!result.ok) {
    try {
      codeRepo.deleteCode(reserved.codeId);
    } catch {
      /* best effort */
    }
    if (result.reason === "not_configured") {
      throw new AppError("email_not_configured", {
        status: 503,
        message: "Email delivery is not configured. Please try again later.",
      });
    }
    throw deliveryFailed();
  }

  const usedAfter = codeRepo.countSendsForDay(email, purpose, today);
  return {
    expiresInSeconds: config.userCodeTtlSeconds,
    resendAfterSeconds: cooldown,
    quotaRemaining: Math.max(0, config.userCodeDailyLimit - usedAfter),
  };
}

/**
 * Checks a live code against the submitted value, applying the attempt budget.
 * On success the caller still has to consume it (atomically) as part of its
 * own transaction.
 */
function verifyLiveCode({ email, purpose, code }) {
  const live = codeRepo.findLiveCode(email, purpose);
  if (!live) {
    const latest = codeRepo.findLatestCode(email, purpose);
    if (latest?.consumed_at) {
      throw new AppError("code_already_used", {
        status: 400,
        message: "That code has already been used. Please request a new one.",
      });
    }
    if (latest?.invalidated_at) {
      throw new AppError("code_invalidated", {
        status: 400,
        message: "That code is no longer valid. Please request a new one.",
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

  if (!digestEquals(hashUserCode(email, purpose, code), live.code_hash)) {
    const attempts = codeRepo.incrementAttempts(live.id);
    if (attempts !== null && attempts >= config.userCodeMaxAttempts) {
      codeRepo.invalidateCode(live.id);
      throw new AppError("code_invalidated", {
        status: 400,
        message:
          "Too many incorrect attempts. That code is no longer valid — please request a new one.",
      });
    }
    throw new AppError("invalid_code", {
      status: 400,
      message: "That code is not valid. Please check it and try again.",
    });
  }

  return live;
}

function assertCodeShape(code) {
  if (typeof code !== "string" || !new RegExp(`^\\d{${config.emailCodeLength}}$`).test(code)) {
    throw new AppError("validation_failed", {
      status: 400,
      message: `The code must be ${config.emailCodeLength} digits.`,
      fields: { code: `Enter the ${config.emailCodeLength}-digit code from the email.` },
    });
  }
  return code;
}

// ---------------------------------------------------------------------------
// Registration + email verification
// ---------------------------------------------------------------------------

export async function registerUser({ email: rawEmail, password, displayName, ipHash = null }) {
  const email = requireSupportedEmail(rawEmail);
  assertPassword(password);
  const cleanName = normaliseDisplayName(displayName);
  const passwordHash = await hashPassword(password);

  const existing = userRepo.findUserByEmail(email);
  if (existing && existing.email_verified_at) {
    throw new AppError("email_taken", {
      status: 409,
      message: "An account with this email address already exists. Please sign in instead.",
    });
  }

  if (existing) {
    // Unverified account: allow re-registering, replacing the pending password.
    userRepo.updateUnverifiedRegistration({
      id: existing.id,
      passwordHash,
      displayName: cleanName,
    });
    userRepo.insertEvent({
      userId: existing.id,
      email,
      action: "register_retry",
      ipHash,
    });
  } else {
    try {
      const id = userRepo.insertUser({ email, passwordHash, displayName: cleanName });
      userRepo.insertEvent({ userId: id, email, action: "registered", ipHash });
    } catch (error) {
      if (
        typeof error?.code === "string" &&
        error.code.startsWith("SQLITE_CONSTRAINT")
      ) {
        throw new AppError("email_taken", {
          status: 409,
          message: "An account with this email address already exists. Please sign in instead.",
        });
      }
      throw error;
    }
  }

  const issued = await issueUserCode({
    email,
    purpose: "register",
    ipHash,
    deliver: true,
  });
  return { email, ...issued };
}

export function verifyUserEmail({ email: rawEmail, code, ipHash = null }) {
  const email = requireSupportedEmail(rawEmail);
  assertCodeShape(code);
  const user = userRepo.findUserByEmail(email);
  if (!user) {
    throw new AppError("invalid_code", {
      status: 400,
      message: "That code is not valid. Please check it and try again.",
    });
  }
  if (user.email_verified_at) {
    // Already verified — treat the newest code as stale rather than re-running.
    throw new AppError("code_already_used", {
      status: 400,
      message: "This email address is already verified. Please sign in.",
    });
  }

  const live = verifyLiveCode({ email, purpose: "register", code });

  const consumed = transaction(() => {
    if (!codeRepo.consumeCode(live.id)) return false;
    userRepo.markEmailVerified(user.id);
    userRepo.insertEvent({
      userId: user.id,
      email,
      action: "email_verified",
      ipHash,
    });
    return true;
  });
  if (!consumed) {
    throw new AppError("code_already_used", {
      status: 400,
      message: "That code has already been used. Please request a new one.",
    });
  }
  return { email, verified: true };
}

export async function resendVerificationCode({ email: rawEmail, ipHash = null }) {
  const email = requireSupportedEmail(rawEmail);
  const user = userRepo.findUserByEmail(email);
  const deliver = Boolean(
    user && !user.email_verified_at && user.status === "active"
  );
  const issued = await issueUserCode({
    email,
    purpose: "register",
    ipHash,
    deliver,
  });
  return { email, ...issued };
}

// ---------------------------------------------------------------------------
// Password recovery
// ---------------------------------------------------------------------------

export async function forgotPassword({ email: rawEmail, ipHash = null }) {
  const email = requireAccountEmail(rawEmail);
  const user = userRepo.findUserByEmail(email);
  const deliver = Boolean(
    user && user.email_verified_at && user.status === "active"
  );
  const issued = await issueUserCode({
    email,
    purpose: "reset",
    ipHash,
    deliver,
  });
  return { email, ...issued };
}

export async function resetPassword({
  email: rawEmail,
  code,
  newPassword,
  ipHash = null,
}) {
  const email = requireAccountEmail(rawEmail);
  assertCodeShape(code);
  assertPassword(newPassword);

  const user = userRepo.findUserByEmail(email);
  if (!user) {
    throw new AppError("invalid_code", {
      status: 400,
      message: "That code is not valid. Please check it and try again.",
    });
  }

  const live = verifyLiveCode({ email, purpose: "reset", code });
  const passwordHash = await hashPassword(newPassword);

  const changed = transaction(() => {
    if (!codeRepo.consumeCode(live.id)) return false;
    userRepo.setPasswordHash(user.id, passwordHash);
    // Changing the password invalidates every existing session.
    sessionRepo.revokeAllForUser(user.id);
    userRepo.insertEvent({
      userId: user.id,
      email,
      action: "password_reset",
      ipHash,
    });
    return true;
  });
  if (!changed) {
    throw new AppError("code_already_used", {
      status: 400,
      message: "That code has already been used. Please request a new one.",
    });
  }
  return { ok: true, email };
}

// ---------------------------------------------------------------------------
// Login / sessions
// ---------------------------------------------------------------------------

let decoyHashPromise = null;
function decoyHash() {
  if (!decoyHashPromise) {
    decoyHashPromise = hashPassword(crypto.randomBytes(24).toString("base64url"));
  }
  return decoyHashPromise;
}

export async function verificationHashFor(user) {
  return user && hasUsablePasswordHash(user.password_hash)
    ? user.password_hash
    : await decoyHash();
}

export function createUserSession(user, { ipHash = null, userAgent = null } = {}) {
  const token = newToken();
  const csrfToken = newToken(24);
  const sessionId = sha256(token);

  sessionRepo.insertSession({
    id: sessionId,
    userId: user.id,
    expiresAt: isoFromNow(config.userSessionTtlSeconds),
    maxExpiresAt: isoFromNow(config.userSessionMaxTtlSeconds),
    ipHash,
    userAgent,
    csrfHash: sha256(csrfToken),
  });
  userRepo.markLogin(user.id);

  return {
    token,
    csrfToken,
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      emailVerified: true,
    },
    expiresInSeconds: config.userSessionTtlSeconds,
  };
}

export async function loginUser({ email: rawEmail, password, ipHash = null, userAgent = null }) {
  const email = normalizeEmail(rawEmail);
  const user = userRepo.findUserByEmail(email);
  const stored = await verificationHashFor(user);
  const verified = await verifyPassword(password, stored);
  const ok = Boolean(user) && user.status === "active" && Boolean(user.email_verified_at) && verified;

  if (!ok) {
    if (user) {
      userRepo.insertEvent({
        userId: user.id,
        email,
        action: "login_failed",
        ipHash,
      });
    }
    throw new AppError("invalid_credentials", {
      status: 401,
      message: "That email address and password do not match an account.",
    });
  }

  const session = createUserSession(user, { ipHash, userAgent });
  userRepo.insertEvent({
    userId: user.id,
    email,
    action: "login",
    detail: { method: "password" },
    ipHash,
  });
  return session;
}

export function findUserSession(token) {
  if (typeof token !== "string" || !token) return null;
  return sessionRepo.findValidSession(sha256(token));
}

/**
 * Deterministic, session-bound CSRF token: HMAC(FORM_SECRET, session id).
 *
 * The plaintext token is never stored, so it can be re-derived at any time —
 * that is what lets GET /api/auth/me re-issue it to a session restored from
 * the HttpOnly cookie (new tab, restarted browser, cleared sessionStorage).
 * An attacker with a database copy still cannot compute it without the
 * server-side FORM_SECRET, and the token is useless without the session
 * cookie. Sessions created before this change keep their stored random token:
 * userCsrfMatches accepts both.
 */
export function deriveSessionCsrfToken(sessionId) {
  if (!sessionId) return "";
  return crypto
    .createHmac("sha256", config.formSecret)
    .update(`nexora-csrf-v1:user:${sessionId}`)
    .digest("hex");
}

/** The CSRF token a client of this session should present on writes. */
export function sessionCsrfToken(session) {
  return deriveSessionCsrfToken(session?.session_id);
}

export function userCsrfMatches(session, csrfToken) {
  if (typeof csrfToken !== "string" || csrfToken.length === 0) return false;
  // Current scheme: deterministic HMAC over the session id.
  if (
    session?.session_id &&
    digestEquals(sha256(csrfToken), sha256(deriveSessionCsrfToken(session.session_id)))
  ) {
    return true;
  }
  // Legacy scheme: the random token issued at login, stored hashed.
  return Boolean(session?.csrf_hash) && digestEquals(sha256(csrfToken), session.csrf_hash);
}

export function touchUserSession(sessionId) {
  const expiresAt = isoFromNow(config.userSessionTtlSeconds);
  sessionRepo.touchSession(sessionId, expiresAt);
  return expiresAt;
}

export function logoutUser({ userId, email, sessionId, ipHash = null }) {
  if (sessionId) sessionRepo.revokeSession(sessionId);
  userRepo.insertEvent({
    userId,
    email,
    action: "logout",
    ipHash,
  });
}

// ---------------------------------------------------------------------------
// Profile
// ---------------------------------------------------------------------------

export function getProfile(userId) {
  const user = userRepo.findUserById(userId);
  if (!user) {
    throw new AppError("unauthorized", {
      status: 401,
      message: "Your session is no longer valid. Please sign in again.",
    });
  }
  return userRepo.publicUser(user);
}

export function updateProfile({ userId, displayName, ipHash = null }) {
  const cleanName = normaliseDisplayName(displayName, { required: true });
  const changed = userRepo.updateDisplayName(userId, cleanName);
  if (!changed) {
    throw new AppError("not_found", { status: 404, message: "Account not found." });
  }
  userRepo.insertEvent({
    userId,
    action: "profile_updated",
    detail: { field: "displayName" },
    ipHash,
  });
  return getProfile(userId);
}

export { maskEmail };
