import express from "express";
import { config } from "../config/index.js";
import { rateLimit, reset } from "../middleware/rateLimit.js";
import {
  requireUserSession,
  requireUserCsrf,
  userSessionCookie,
  clearUserSessionCookie,
} from "../middleware/userSession.js";
import * as userAuth from "../services/userAuth.js";
import { hashIp } from "../utils/token.js";
import { isValidEmail, normalizeEmail } from "../utils/validation.js";
import { AppError } from "../utils/errors.js";
import { requireTurnstile } from "../middleware/turnstile.js";

/**
 * Registered user authentication routes, mounted at /api/auth.
 *
 * Existing visitor verification routes (/api/auth/email/*) live in routes/auth.js
 * and are untouched; these paths are distinct.
 */

const router = express.Router();
const ipOf = (req) => hashIp(req.ip);

const sendIpLimit = rateLimit({
  keyOf: (req) =>
    `user-code-send:ip:${hashIp(req.ip)}:${config.userCodeSendRateLimitIpWindowSeconds}`,
  limit: config.userCodeSendRateLimitPerIp,
  windowSeconds: config.userCodeSendRateLimitIpWindowSeconds,
  message: "Too many verification emails requested from this connection. Please wait and try again.",
});

const verifyIpLimit = rateLimit({
  keyOf: (req) =>
    `user-code-verify:ip:${hashIp(req.ip)}:${config.userCodeVerifyRateLimitIpWindowSeconds}`,
  limit: config.userCodeVerifyRateLimitPerIp,
  windowSeconds: config.userCodeVerifyRateLimitIpWindowSeconds,
  message: "Too many verification attempts. Please wait and try again.",
});

const loginIpLimit = rateLimit({
  keyOf: (req) => `user-login-ip:${ipOf(req)}`,
  limit: config.userLoginMaxAttemptsPerIp,
  windowSeconds: config.userLoginIpWindowSeconds,
  message: "Too many sign-in attempts. Please wait before retrying.",
});

const loginEmailLimit = rateLimit({
  keyOf: (req) => `user-login-email:${normalizeEmail(req.body?.email)}`,
  limit: config.userLoginMaxAttemptsPerEmail,
  windowSeconds: config.userLoginEmailWindowSeconds,
  message: "Too many sign-in attempts for this account. Please wait before retrying.",
});

function requireLoginFields(req, _res, next) {
  const email = req.body?.email;
  const password = req.body?.password;
  if (typeof email !== "string" || !isValidEmail(normalizeEmail(email))) {
    return next(
      new AppError("validation_failed", {
        status: 400,
        message: "Enter a valid email address.",
        fields: { email: "Enter a valid email address." },
      })
    );
  }
  if (typeof password !== "string" || password.length === 0 || password.length > 200) {
    return next(
      new AppError("validation_failed", {
        status: 400,
        message: "Enter your password.",
        fields: { password: "Enter your password." },
      })
    );
  }
  return next();
}

/** POST /api/auth/register — create an unverified account and email a code. */
router.post("/register", sendIpLimit, requireTurnstile("signup"), async (req, res, next) => {
  try {
    const result = await userAuth.registerUser({
      email: req.body?.email,
      password: req.body?.password,
      displayName: req.body?.displayName,
      ipHash: ipOf(req),
    });
    return res.status(201).json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
});

/** POST /api/auth/verify-email — consume the registration code. */
router.post("/verify-email", verifyIpLimit, (req, res, next) => {
  try {
    const result = userAuth.verifyUserEmail({
      email: req.body?.email,
      code: req.body?.code,
      ipHash: ipOf(req),
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
});

/** POST /api/auth/resend-verification — generic success, no enumeration. */
router.post("/resend-verification", sendIpLimit, async (req, res, next) => {
  try {
    const result = await userAuth.resendVerificationCode({
      email: req.body?.email,
      ipHash: ipOf(req),
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
});

/** POST /api/auth/login — email + password sign-in. */
router.post(
  "/login",
  loginIpLimit,
  loginEmailLimit,
  requireLoginFields,
  requireTurnstile("login"),
  async (req, res, next) => {
    try {
      const session = await userAuth.loginUser({
        email: req.body.email,
        password: req.body.password,
        ipHash: ipOf(req),
        userAgent: (req.get("user-agent") || "").slice(0, 300),
      });

      reset(`user-login-ip:${ipOf(req)}`);
      reset(`user-login-email:${normalizeEmail(req.body.email)}`);

      res.set("Set-Cookie", userSessionCookie(session.token, config.userSessionTtlSeconds));
      return res.json({
        ok: true,
        user: session.user,
        csrfToken: session.csrfToken,
        expiresInSeconds: session.expiresInSeconds,
      });
    } catch (error) {
      return next(error);
    }
  }
);

/** POST /api/auth/logout — revoke the current session and clear the cookie. */
router.post("/logout", requireUserSession, requireUserCsrf, (req, res, next) => {
  try {
    userAuth.logoutUser({
      userId: req.user.id,
      email: req.user.email,
      sessionId: req.userSession.session_id,
      ipHash: ipOf(req),
    });
    res.set("Set-Cookie", clearUserSessionCookie());
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

/** GET /api/auth/me — restores the signed-in account after a refresh. */
router.get("/me", requireUserSession, (req, res, next) => {
  try {
    return res.json({
      ok: true,
      user: userAuth.getProfile(req.user.id),
      // The session-bound CSRF token is re-issued here so a page restored by
      // the cookie (new tab, restarted browser, cleared storage) can write
      // again without forcing a re-login. Only same-origin JS can read this
      // response (CORS), and the token is useless without the session cookie.
      csrfToken: userAuth.sessionCsrfToken(req.userSession),
    });
  } catch (error) {
    return next(error);
  }
});

/** POST /api/auth/forgot-password — always generic success. */
router.post(
  "/forgot-password",
  sendIpLimit,
  requireTurnstile("password_reset"),
  async (req, res, next) => {
  try {
    const result = await userAuth.forgotPassword({
      email: req.body?.email,
      ipHash: ipOf(req),
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
});

/** POST /api/auth/reset-password — consume the reset code, revoke sessions. */
router.post("/reset-password", verifyIpLimit, async (req, res, next) => {
  try {
    await userAuth.resetPassword({
      email: req.body?.email,
      code: req.body?.code,
      newPassword: req.body?.newPassword,
      ipHash: ipOf(req),
    });
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

export default router;
