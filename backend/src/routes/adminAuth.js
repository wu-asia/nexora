import express from "express";
import { config } from "../config/index.js";
import { rateLimit, reset } from "../middleware/rateLimit.js";
import {
  clearSessionCookie,
  requireAdminSession,
  requireAdminCsrf,
  sessionCookie,
} from "../middleware/adminSession.js";
import {
  changeAdminPassword,
  createSession,
  revokeSessionById,
  sendAdminCode,
  verifyAdminCode,
  loginWithPassword,
  sessionIdFromToken,
  sessionCsrfToken,
} from "../services/adminAuth.js";
import { recordSecurityEvent } from "../services/adminSecurity.js";
import * as impersonationRepo from "../repositories/adminImpersonations.js";
import { hashIp } from "../utils/token.js";
import { isValidEmail, normalizeEmail } from "../utils/validation.js";
import { AppError } from "../utils/errors.js";
import * as adminRepo from "../repositories/admins.js";

const router = express.Router();

function ipOf(req) {
  return hashIp(req.ip);
}

/**
 * Records only the server-defined error code, a salted IP hash and a capped
 * User-Agent. Passwords, codes, cookies and CSRF values never reach here.
 */
function recordAuthFailure(req, method, error) {
  try {
    const email = typeof req.adminEmail === "string" ? req.adminEmail : null;
    const admin = email ? adminRepo.findAdminByEmail(email) : null;
    recordSecurityEvent({
      admin,
      adminId: admin?.id ?? null,
      emailAttempt: admin ? null : email,
      event: "login_failure",
      method,
      result: "failure",
      reason: error?.code ?? "unknown",
      ipHash: ipOf(req),
      userAgent: req.get("user-agent"),
    });
  } catch {
    // History must never change the authentication response.
  }
}

const loginIpLimit = rateLimit({
  keyOf: (req) => `admin-login-ip:${ipOf(req)}`,
  limit: config.loginMaxAttemptsPerIp,
  windowSeconds: config.loginIpWindowSeconds,
  message: "Too many admin login attempts. Please wait before retrying.",
});

const loginUserLimit = rateLimit({
  keyOf: (req) => `admin-login-user:${normalizeEmail(req.body?.email)}`,
  limit: config.loginMaxAttemptsPerUser,
  windowSeconds: config.loginUserWindowSeconds,
  message: "Too many login attempts for this account. Please wait before retrying.",
});

function requireEmail(req, _res, next) {
  const raw = req.body?.email;
  if (!isValidEmail(raw)) {
    return next(
      new AppError("validation_failed", {
        status: 400,
        message: "A valid administrator email is required.",
        fields: { email: "Enter a valid email address." },
      })
    );
  }
  req.adminEmail = normalizeEmail(raw);
  return next();
}

function requireCode(req, _res, next) {
  if (!/^\d{6}$/.test(req.body?.code || "")) {
    return next(
      new AppError("validation_failed", {
        status: 400,
        message: "The login code must be six digits.",
        fields: { code: "Enter the six-digit code from the email." },
      })
    );
  }
  return next();
}

/**
 * Only sanity-checks that a password was supplied.
 *
 * The character rules from utils/credentials.js are deliberately NOT applied
 * here: sign-in must answer "wrong credentials" rather than teach a caller
 * which characters the stored password uses. A length ceiling keeps an absurd
 * body from reaching the hash function.
 */
function requirePassword(req, _res, next) {
  const value = req.body?.password;
  if (typeof value !== "string" || value.length === 0 || value.length > 200) {
    return next(
      new AppError("validation_failed", {
        status: 400,
        message: "Enter your administrator password.",
        fields: { password: "Enter your administrator password." },
      })
    );
  }
  return next();
}

/** POST /api/admin/auth/send-code — whitelisted address only. */
router.post("/send-code", loginIpLimit, loginUserLimit, requireEmail, async (req, res, next) => {
  try {
    const result = await sendAdminCode({ email: req.adminEmail, ipHash: ipOf(req) });
    return res.json({ ok: true, ...result });
  } catch (error) {
    recordAuthFailure(req, "email_code", error);
    return next(error);
  }
});

/** POST /api/admin/auth/verify-code — consumes the code, creates the session. */
router.post("/verify-code", loginIpLimit, loginUserLimit, requireEmail, requireCode, (req, res, next) => {
  try {
    const admin = verifyAdminCode({ email: req.adminEmail, code: req.body.code });
    const session = createSession(admin, {
      ipHash: ipOf(req),
      userAgent: (req.get("user-agent") || "").slice(0, 300),
    });

    // A successful login clears the failure counters for this IP + account.
    reset(`admin-login-ip:${ipOf(req)}`);
    reset(`admin-login-user:${req.adminEmail}`);

    adminRepo.insertAudit({
      adminId: admin.id,
      action: "admin_email_code_login",
      targetType: "admin",
      targetId: String(admin.id),
      detail: { role: admin.role, method: "email_code" },
      ipHash: ipOf(req),
    });
    recordSecurityEvent({
      admin,
      event: "login_success",
      method: "email_code",
      result: "success",
      sessionId: sessionIdFromToken(session.token),
      ipHash: ipOf(req),
      userAgent: req.get("user-agent"),
      detail: { role: admin.role },
    });

    res.set("Set-Cookie", sessionCookie(session.token, config.adminSessionTtlSeconds));
    return res.json({
      ok: true,
      admin: session.admin,
      csrfToken: session.csrfToken,
      expiresInSeconds: session.expiresInSeconds,
    });
  } catch (error) {
    recordAuthFailure(req, "email_code", error);
    return next(error);
  }
});

/**
 * POST /api/admin/auth/password — password sign-in for allow-listed accounts.
 *
 * The password is never echoed, trimmed or length-logged. Only the two locked
 * down limits below apply; both are shared with the code flow so an attacker
 * cannot double their attempt budget by switching methods.
 */
router.post("/password", loginIpLimit, loginUserLimit, requireEmail, requirePassword, async (req, res, next) => {
  try {
    const session = await loginWithPassword({
      email: req.adminEmail,
      password: req.body.password,
      ipHash: ipOf(req),
      userAgent: (req.get("user-agent") || "").slice(0, 300),
    });

    reset(`admin-login-ip:${ipOf(req)}`);
    reset(`admin-login-user:${req.adminEmail}`);

    res.set("Set-Cookie", sessionCookie(session.token, config.adminSessionTtlSeconds));
    return res.json({
      ok: true,
      admin: session.admin,
      csrfToken: session.csrfToken,
      expiresInSeconds: session.expiresInSeconds,
    });
  } catch (error) {
    recordAuthFailure(req, "password", error);
    return next(error);
  }
});

/** GET /api/admin/auth/me — restores the console after a page refresh. */
router.get("/me", requireAdminSession, (req, res) => {
  return res.json({
    ok: true,
    admin: req.admin,
    // Re-issued for cookie-restored sessions so the forced-password-change
    // flow can complete its own write (change-password) after a refresh.
    csrfToken: sessionCsrfToken(req.adminSession),
  });
});

/**
 * POST /api/admin/auth/change-password — self-service password change, also
 * the mandatory step for an account flagged must_change_password (created by
 * an Owner or reset by an Owner). Available on a restricted session so the
 * forced change can be completed after either password or code sign-in; CSRF
 * and Origin are enforced exactly like every other cookie write.
 */
router.post(
  "/change-password",
  requireAdminSession,
  requireAdminCsrf,
  async (req, res, next) => {
    try {
      // Owner security settings (including this password) are not changeable
      // while an impersonation session is active — the Owner must end it first.
      if (impersonationRepo.findLiveByOwner(req.admin.id)) {
        throw new AppError("impersonation_active", {
          status: 409,
          message: "End the active impersonation before changing your password.",
        });
      }
      const currentPassword = req.body?.currentPassword;
      const newPassword = req.body?.newPassword;
      if (
        typeof currentPassword !== "string" ||
        currentPassword.length === 0 ||
        currentPassword.length > 200
      ) {
        throw new AppError("validation_failed", {
          status: 400,
          message: "Enter your current password.",
          fields: { currentPassword: "Enter your current password." },
        });
      }
      const result = await changeAdminPassword({
        adminId: req.admin.id,
        currentPassword,
        newPassword,
        sessionId: req.adminSession?.session_id ?? null,
      });
      return res.json({ ok: true, ...result });
    } catch (error) {
      return next(error);
    }
  }
);

/** POST /api/admin/auth/logout — revokes the session and clears the cookie. */
router.post("/logout", requireAdminSession, requireAdminCsrf, (req, res, next) => {
  try {
    if (req.adminSession) {
      revokeSessionById(req.adminSession.session_id);
      adminRepo.insertAudit({
        adminId: req.admin.id,
        action: "admin_logout",
        targetType: "admin",
        targetId: req.admin.id === null ? null : String(req.admin.id),
        ipHash: ipOf(req),
      });
      recordSecurityEvent({
        adminId: req.admin.id,
        event: "logout",
        method: "session",
        result: "success",
        sessionId: req.adminSession.session_id,
        ipHash: ipOf(req),
        userAgent: req.get("user-agent"),
      });
    }
    res.set("Set-Cookie", clearSessionCookie());
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

export default router;
