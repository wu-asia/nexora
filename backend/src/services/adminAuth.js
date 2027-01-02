/**
 * Administrator authentication.
 *
 * This is deliberately NOT built on the visitor email-verification service:
 *   - admin codes live in admin_login_codes with a different hash domain;
 *   - the visitor emailProofToken cannot start an admin session;
 *   - the login flow has its own throttles and audit trail.
 *
 * The console supports two sign-in methods for the same allow-list:
 *   - a six-digit code emailed to the address (the default), and
 *   - a password, for accounts where an operator has explicitly set one with
 *     `npm run admin:password`. Accounts that were never given a password keep
 *     the `random$...` placeholder, which no password can satisfy.
 */

import crypto from "node:crypto";
import { config } from "../config/index.js";
import { transaction } from "../database/index.js";
import * as adminRepo from "../repositories/admins.js";
import * as codeRepo from "../repositories/adminLoginCodes.js";
import { sendEmail, maskEmail } from "./mailer.js";
import { hashPassword, hasUsablePasswordHash, verifyPassword } from "../utils/password.js";
import { validatePassword } from "../utils/credentials.js";
import { AppError } from "../utils/errors.js";
import { recordSecurityEvent } from "./adminSecurity.js";

const HASH_DOMAIN = "admin-login";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

export function hashCode(email, code) {
  return sha256(`${config.ipSalt}:${HASH_DOMAIN}:${email}:${code}`);
}

export function digestEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

export function newToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function isoFromNow(seconds) {
  return new Date(Date.now() + seconds * 1000)
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, "");
}

/**
 * Owner accounts are NEVER seeded automatically on startup: an existing Owner
 * is preserved, a deleted Owner is not recreated, and no administrator is
 * promoted by email or by being first. Use `npm run admin:bootstrap-owner`
 * (services/ownerBootstrap.js), an explicit one-time procedure.
 */

function throttled(message, seconds) {
  const error = new AppError("rate_limited", { status: 429, message });
  error.retryAfterSeconds = Math.max(1, Math.ceil(seconds));
  return error;
}

/**
 * Issues a one-time login code to a whitelisted administrator address.
 * Unknown addresses answer the same 404 as disabled ones — no enumeration.
 */
/** An account can authenticate only while it is neither suspended nor deleted. */
export function isActiveAdmin(admin) {
  return Boolean(admin) && !admin.disabled && !admin.deleted_at;
}

export async function sendAdminCode({ email, ipHash = null }) {
  const admin = adminRepo.findAdminByEmail(email);
  if (!isActiveAdmin(admin)) {
    throw new AppError("invalid_admin", {
      status: 404,
      message: "This email address is not an active administrator account.",
    });
  }

  const cooldown = config.adminCodeResendCooldownSeconds;
  const elapsed = codeRepo.lastSentAt(email);
  if (elapsed !== null && elapsed < cooldown) {
    throw throttled(
      "A login code was sent recently. Please wait before requesting another.",
      cooldown - elapsed
    );
  }

  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const reserved = transaction(() => {
    codeRepo.invalidateLiveCodes(email);
    return codeRepo.insertCode({
      email,
      codeHash: hashCode(email, code),
      expiresAt: isoFromNow(config.adminCodeTtlSeconds),
      ipHash,
    });
  });

  if (!reserved.ok) {
    throw throttled("A login code was just sent. Please try again shortly.", 30);
  }

  const result = await sendEmail({
    to: email,
    subject: "Your Nexora admin login code",
    text: [
      `Your Nexora administrator login code is: ${code}`,
      "",
      `It expires in ${Math.round(config.adminCodeTtlSeconds / 60)} minutes and can be used once.`,
      "If you did not request this code, ignore this email.",
      "",
      "— Nexora",
    ].join("\n"),
  });

  if (!result.ok) {
    if (result.reason === "not_configured") {
      throw new AppError("not_configured", {
        status: 503,
        message: "Admin email delivery is not configured.",
      });
    }
    throw new AppError("email_delivery_failed", {
      status: 502,
      message: "We could not send the login code. Please try again later.",
    });
  }

  adminRepo.insertAudit({
    adminId: admin.id,
    action: "admin_login_code_sent",
    targetType: "admin",
    targetId: String(admin.id),
    detail: { email: maskEmail(email) },
    ipHash,
  });

  return { expiresInSeconds: config.adminCodeTtlSeconds };
}

/** Verifies a login code and marks the address verified. */
export function verifyAdminCode({ email, code }) {
  const admin = adminRepo.findAdminByEmail(email);
  if (!isActiveAdmin(admin)) {
    throw new AppError("invalid_admin", {
      status: 404,
      message: "This email address is not an active administrator account.",
    });
  }

  const live = codeRepo.findLiveCode(email);
  if (!live) {
    const latest = codeRepo.findLatestCode(email);
    const reason = latest?.consumed_at
      ? "code_already_used"
      : latest?.invalidated_at
        ? "code_invalidated"
        : latest
          ? "code_expired"
          : "invalid_code";
    throw new AppError(reason, {
      status: 400,
      message: "The login code is no longer valid. Please request a new one.",
    });
  }

  if (!digestEquals(hashCode(email, code), live.code_hash)) {
    const attempts = codeRepo.incrementAttempts(live.id);
    if (attempts !== null && attempts >= config.adminCodeMaxAttempts) {
      codeRepo.invalidateCode(live.id);
    }
    throw new AppError("invalid_code", {
      status: 400,
      message: "The login code is not correct.",
    });
  }

  if (!transaction(() => codeRepo.consumeCode(live.id))) {
    throw new AppError("code_already_used", {
      status: 400,
      message: "The login code has already been used. Please request a new one.",
    });
  }

  adminRepo.markEmailVerified(admin.id);
  return adminRepo.findAdminById(admin.id);
}

/**
 * A hash used to spend the same CPU time when the address does not exist.
 *
 * Generated once per process from random bytes, so nothing secret is stored in
 * the source tree and an unknown address cannot be distinguished from a wrong
 * password by timing alone.
 */
let decoyHashPromise = null;
function decoyHash() {
  if (!decoyHashPromise) {
    decoyHashPromise = hashPassword(crypto.randomBytes(24).toString("base64url"));
  }
  return decoyHashPromise;
}

/**
 * Selects the hash used for one password derivation. An unusable stored value
 * (NULL, malformed, or the legacy `random$...` placeholder) falls back to the
 * decoy so every failure path spends the same scrypt cost.
 */
export async function verificationHashFor(admin) {
  return admin && hasUsablePasswordHash(admin.password_hash)
    ? admin.password_hash
    : await decoyHash();
}

/**
 * Password sign-in for allow-listed administrators.
 *
 * Every failure — unknown address, disabled account, no password configured,
 * wrong password — surfaces as the same 401 `invalid_credentials`, so the
 * endpoint cannot be used to enumerate administrator addresses. The caller
 * (the route) owns rate limiting; this function only verifies and issues a
 * session.
 */
export async function loginWithPassword({
  email,
  password,
  ipHash = null,
  userAgent = null,
}) {
  const admin = adminRepo.findAdminByEmail(email);

  // Always spend one scrypt verification: a real stored hash for accounts
  // that have one, the process decoy for unknown addresses and for records
  // whose hash is unusable (legacy `random$...` placeholders, NULLs or
  // malformed values). The old `||` shortcut skipped hashing for placeholders
  // and leaked account state through response time.
  const stored = await verificationHashFor(admin);
  const verified = await verifyPassword(password, stored);
  const ok = isActiveAdmin(admin) && verified;

  if (!ok) {
    throw new AppError("invalid_credentials", {
      status: 401,
      message: "That email address and password do not match an administrator account.",
    });
  }

  const session = createSession(admin, { ipHash, userAgent });
  adminRepo.insertAudit({
    adminId: admin.id,
    action: "admin_password_login",
    targetType: "admin",
    targetId: String(admin.id),
    // Never the password, never its length, never a prefix.
    detail: { role: admin.role, method: "password" },
    ipHash,
  });
  recordSecurityEvent({
    admin,
    event: "login_success",
    method: "password",
    result: "success",
    sessionId: sessionIdFromToken(session.token),
    ipHash,
    userAgent,
    detail: { role: admin.role },
  });
  return session;
}

/** Creates a server-side session. Only digests of both tokens are stored. */
export function createSession(admin, { ipHash = null, userAgent = null } = {}) {
  const token = newToken();
  const csrfToken = newToken(24);
  const sessionId = sha256(token);

  adminRepo.insertSession({
    id: sessionId,
    adminId: admin.id,
    expiresAt: isoFromNow(config.adminSessionTtlSeconds),
    maxExpiresAt: isoFromNow(config.adminSessionMaxTtlSeconds),
    ipHash,
    userAgent,
    csrfHash: sha256(csrfToken),
  });
  adminRepo.markAdminLogin(admin.id);

  return {
    token,
    csrfToken,
    admin: {
      id: admin.id,
      email: admin.email,
      displayName: admin.display_name,
      role: admin.role,
      mustChangePassword: admin.must_change_password === 1,
    },
    expiresInSeconds: config.adminSessionTtlSeconds,
  };
}

export function sessionIdFromToken(token) {
  return typeof token === "string" && token ? sha256(token) : null;
}

export function findSession(token) {
  if (typeof token !== "string" || !token) return null;
  return adminRepo.findValidSession(sha256(token));
}

/**
 * Deterministic, session-bound CSRF token: HMAC(FORM_SECRET, session id).
 *
 * The plaintext token is never stored, so it can be re-derived at any time —
 * that is what lets the console /me endpoints re-issue it to a session
 * restored from the HttpOnly cookie (new tab, restarted browser, cleared
 * sessionStorage) instead of leaving the operator authenticated but unable to
 * perform any write. An attacker with a database copy still cannot compute it
 * without the server-side FORM_SECRET, and the token is useless without the
 * session cookie. Sessions created before this change keep their stored
 * random token: csrfMatches accepts both. During impersonation the session
 * id stays the Owner's, so the Owner token keeps working there too.
 */
export function deriveSessionCsrfToken(sessionId) {
  if (!sessionId) return "";
  return crypto
    .createHmac("sha256", config.formSecret)
    .update(`nexora-csrf-v1:admin:${sessionId}`)
    .digest("hex");
}

/** The CSRF token a client of this session should present on writes. */
export function sessionCsrfToken(session) {
  return deriveSessionCsrfToken(session?.session_id);
}

export function csrfMatches(session, csrfToken) {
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

/** Revokes by the stored session id (the digest of the cookie token). */
export function revokeSessionById(sessionId) {
  return adminRepo.revokeSession(sessionId);
}

/**
 * Resets an administrator's password (used by the CLI reset path and future
 * Owner reset flows). A successful reset always revokes every existing
 * session for that administrator so a stolen/old session cannot survive.
 * The scrypt hashing algorithm is unchanged; the plaintext password is never
 * stored, returned or written to the audit log.
 */
export async function resetAdminPassword({
  adminId,
  password,
  source = "cli",
  actorId = null,
  requireChange = true,
}) {
  const admin = adminRepo.findAdminById(adminId);
  if (!admin || admin.deleted_at) {
    throw new AppError("not_found", {
      status: 404,
      message: "Administrator not found.",
    });
  }
  const problem = validatePassword(password);
  if (problem) {
    throw new AppError("validation_failed", {
      status: 400,
      message: problem,
      fields: { password: problem },
    });
  }

  const passwordHash = await hashPassword(password);
  return transaction(() => {
    adminRepo.setAdminPassword(adminId, passwordHash, {
      mustChangePassword: Boolean(requireChange),
    });
    const sessionsRevoked = adminRepo.revokeSessionsForAdmin(adminId);
    adminRepo.insertAudit({
      adminId: actorId,
      action: "admin_password_reset",
      targetType: "admin",
      targetId: String(adminId),
      detail: { method: source, sessionsRevoked, mustChangePassword: Boolean(requireChange) },
    });
    recordSecurityEvent({
      admin,
      event: "password_reset",
      method: "system",
      result: "success",
      reason: source,
      detail: { sessionsRevoked, mustChangePassword: Boolean(requireChange) },
    });
    return { id: adminId, sessionsRevoked };
  });
}

/**
 * Self-service password change (also the forced initial-password step for a
 * newly created or Owner-reset account). The current password must verify
 * against the stored scrypt hash; the new password must pass the normal
 * policy and differ from the current one. All other sessions for the account
 * are revoked, while the current session stays usable so the freshly changed
 * password takes effect immediately without a forced re-login.
 */
export async function changeAdminPassword({
  adminId,
  currentPassword,
  newPassword,
  sessionId = null,
}) {
  const admin = adminRepo.findAdminById(adminId);
  if (!isActiveAdmin(admin)) {
    throw new AppError("unauthorized", {
      status: 401,
      message: "Please sign in again.",
    });
  }

  const stored = await verificationHashFor(admin);
  const currentOk = await verifyPassword(currentPassword, stored);
  if (!currentOk) {
    throw new AppError("invalid_current_password", {
      status: 400,
      message: "The current password is not correct.",
      fields: { currentPassword: "The current password is not correct." },
    });
  }

  const problem = validatePassword(newPassword);
  if (problem) {
    throw new AppError("validation_failed", {
      status: 400,
      message: problem,
      fields: { newPassword: problem },
    });
  }

  if (await verifyPassword(newPassword, stored)) {
    throw new AppError("password_reuse", {
      status: 400,
      message: "Choose a new password that is different from the current one.",
      fields: { newPassword: "Choose a new password that is different from the current one." },
    });
  }

  const passwordHash = await hashPassword(newPassword);
  return transaction(() => {
    adminRepo.setAdminPassword(adminId, passwordHash, { mustChangePassword: false });
    const sessionsRevoked = adminRepo.revokeSessionsForAdmin(adminId, {
      exceptSessionId: sessionId,
    });
    adminRepo.insertAudit({
      adminId,
      action: "admin_password_changed",
      targetType: "admin",
      targetId: String(adminId),
      detail: { method: "self", sessionsRevoked },
    });
    recordSecurityEvent({
      admin,
      event: "password_changed",
      method: "session",
      result: "success",
      detail: { sessionsRevoked },
    });
    return {
      admin: {
        id: admin.id,
        email: admin.email,
        displayName: admin.display_name,
        role: admin.role,
        mustChangePassword: false,
      },
      sessionsRevoked,
    };
  });
}
