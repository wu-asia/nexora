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
  createSession,
  revokeSessionById,
  sendAdminCode,
  verifyAdminCode,
  loginWithPassword,
} from "../services/adminAuth.js";
import { hashIp } from "../utils/token.js";
import { isValidEmail, normalizeEmail } from "../utils/validation.js";
import { AppError } from "../utils/errors.js";
import * as adminRepo from "../repositories/admins.js";

const router = express.Router();

function ipOf(req) {
  return hashIp(req.ip);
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
      action: "admin_login",
      targetType: "admin",
      targetId: String(admin.id),
      detail: { role: admin.role },
      ipHash: ipOf(req),
    });

    res.set("Set-Cookie", sessionCookie(session.token, config.adminSessionTtlSeconds));
    return res.json({
      ok: true,
      admin: session.admin,
      csrfToken: session.csrfToken,
      expiresInSeconds: session.expiresInSeconds,
    });
  } catch (error) {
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
    return next(error);
  }
});

/** GET /api/admin/auth/me — restores the console after a page refresh. */
router.get("/me", requireAdminSession, (req, res) => {
  return res.json({ ok: true, admin: req.admin });
});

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
    }
    res.set("Set-Cookie", clearSessionCookie());
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

export default router;
