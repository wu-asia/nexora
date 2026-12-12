/**
 * Administrator authentication.
 *
 * This is deliberately NOT built on the visitor email-verification service:
 *   - admin codes live in admin_login_codes with a different hash domain;
 *   - the visitor emailProofToken cannot start an admin session;
 *   - the login flow has its own throttles and audit trail.
 *
 * The password_hash column is retained for legacy accounts. New accounts are
 * email-first and receive a random hash that no password path can satisfy.
 */

import crypto from "node:crypto";
import { config } from "../config/index.js";
import { getDb, transaction } from "../database/index.js";
import * as adminRepo from "../repositories/admins.js";
import * as codeRepo from "../repositories/adminLoginCodes.js";
import * as policyRepo from "../repositories/emailPolicy.js";
import { sendEmail, maskEmail } from "./mailer.js";
import { AppError } from "../utils/errors.js";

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
 * Seeds the first owner from configuration. Safe to call on every boot:
 * the unique index on administrators.email makes it idempotent.
 */
export function ensureOwnerSeed() {
  const email = config.adminOwnerEmail;
  if (!email) return null;

  let owner = adminRepo.findAdminByEmail(email);
  if (!owner) {
    const database = getDb();
    try {
      const info = database
        .prepare(
          `INSERT INTO administrators
             (username, password_hash, display_name, role, email, email_verified_at)
           VALUES (?, ?, ?, 'owner', ?, datetime('now'))`
        )
        .run(email, `random$${crypto.randomBytes(32).toString("hex")}`, "Owner", email);
      owner = adminRepo.findAdminById(Number(info.lastInsertRowid));
    } catch (error) {
      // Another worker won the race. That is fine — the owner already exists.
      if (!(typeof error?.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT"))) {
        throw error;
      }
      owner = adminRepo.findAdminByEmail(email);
    }
  }

  // Explicit per-address allowance for the configured owner, as requested for
  // nexoranta@gmail.com: no daily cap and no resend cooldown. The IP limiter
  // and the global switch still apply; other addresses keep the defaults.
  if (owner && !policyRepo.getOverride(email)) {
    policyRepo.upsertOverride({
      email,
      dailyLimit: null,
      cooldownSeconds: 0,
      note: "Seeded owner address: no per-address quota or cooldown",
      adminId: owner.id,
    });
  }
  return owner?.id ?? null;
}

function throttled(message, seconds) {
  const error = new AppError("rate_limited", { status: 429, message });
  error.retryAfterSeconds = Math.max(1, Math.ceil(seconds));
  return error;
}

/**
 * Issues a one-time login code to a whitelisted administrator address.
 * Unknown addresses answer the same 404 as disabled ones — no enumeration.
 */
export async function sendAdminCode({ email, ipHash = null }) {
  const admin = adminRepo.findAdminByEmail(email);
  if (!admin || admin.disabled) {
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
  if (!admin || admin.disabled) {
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
    },
    expiresInSeconds: config.adminSessionTtlSeconds,
  };
}

export function findSession(token) {
  if (typeof token !== "string" || !token) return null;
  return adminRepo.findValidSession(sha256(token));
}

export function csrfMatches(session, csrfToken) {
  return Boolean(session?.csrf_hash) && digestEquals(sha256(csrfToken), session.csrf_hash);
}

/** Revokes by the stored session id (the digest of the cookie token). */
export function revokeSessionById(sessionId) {
  return adminRepo.revokeSession(sessionId);
}
