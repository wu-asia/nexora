/**
 * Session middleware for the admin console.
 *
 * Console access requires a real server-side administrator session created by
 * an administrator login (database identity), delivered as an HttpOnly cookie.
 *
 * The legacy static ADMIN_TOKEN is deliberately NOT accepted here: it has no
 * administrator database identity, so it must never obtain an Owner/Admin
 * console principal or bypass CSRF/Origin checks. It remains an explicit,
 * separately gated bearer channel for the legacy contact-message routes only
 * (see middleware/requireAdmin.js).
 *
 * Cookie-authenticated write requests must also carry X-CSRF-Token and an
 * allowed Origin.
 */

import { config } from "../config/index.js";
import { BUILTIN_ORIGINS } from "./cors.js";
import { findSession, csrfMatches } from "../services/adminAuth.js";
import * as adminRepo from "../repositories/admins.js";

export function parseCookies(header = "") {
  const result = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    // A malformed percent-sequence must not crash the whole request; it only
    // fails to match any stored digest and is answered with 401.
    if (key) {
      try {
        result[key] = decodeURIComponent(value);
      } catch {
        result[key] = value;
      }
    }
  }
  return result;
}

export function sessionCookie(token, maxAgeSeconds) {
  const parts = [
    `${config.adminCookieName}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/api/admin",
    `SameSite=${config.adminCookieSameSite}`,
    `Max-Age=${Math.floor(maxAgeSeconds)}`,
  ];
  if (config.adminCookieSecure) parts.push("Secure");
  return parts.join("; ");
}

export function clearSessionCookie() {
  const parts = [
    `${config.adminCookieName}=`,
    "HttpOnly",
    "Path=/api/admin",
    "SameSite=" + config.adminCookieSameSite,
    "Max-Age=0",
  ];
  if (config.adminCookieSecure) parts.push("Secure");
  return parts.join("; ");
}

/** Short-lived, independent impersonation cookie. Never carries a real session. */
export function impersonationCookie(token, maxAgeSeconds) {
  const parts = [
    `${config.adminImpersonationCookieName}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "Path=/api/admin",
    `SameSite=${config.adminCookieSameSite}`,
    `Max-Age=${Math.floor(maxAgeSeconds)}`,
  ];
  if (config.adminCookieSecure) parts.push("Secure");
  return parts.join("; ");
}

export function clearImpersonationCookie() {
  const parts = [
    `${config.adminImpersonationCookieName}=`,
    "HttpOnly",
    "Path=/api/admin",
    "SameSite=" + config.adminCookieSameSite,
    "Max-Age=0",
  ];
  if (config.adminCookieSecure) parts.push("Secure");
  return parts.join("; ");
}

function unauthorized(res) {
  return res.status(401).json({
    ok: false,
    error: "unauthorized",
    message: "Please sign in to the admin console.",
  });
}

const ALLOWED_ORIGINS = new Set([
  ...config.allowedOrigins.map((value) => value.toLowerCase()),
  ...BUILTIN_ORIGINS.map((value) => value.toLowerCase()),
  config.publicOrigin.toLowerCase(),
]);

/** Attaches req.admin / req.adminSession or answers 401. */
export function requireAdminSession(req, res, next) {
  const cookieToken = parseCookies(req.get("cookie") || "")[config.adminCookieName];
  const session = findSession(cookieToken);

  if (session) {
    if (session.disabled) return unauthorized(res);
    req.admin = {
      id: session.admin_id,
      email: session.email,
      displayName: session.display_name,
      role: session.role,
      mustChangePassword: session.must_change_password === 1,
      auth: "session",
    };
    req.adminSession = session;
    adminRepo.touchSession(
      session.session_id,
      new Date(Date.now() + config.adminSessionTtlSeconds * 1000)
        .toISOString()
        .replace("T", " ")
        .replace(/\.\d{3}Z$/, "")
        .slice(0, 19)
    );
    return next();
  }

  return unauthorized(res);
}

/**
 * Blocks console access while an administrator must change an initial or
 * Owner-reset password. The flag is read live from the database on every
 * request (via the session join), so both password login and email-code login
 * are confined to /api/admin/auth/me, /change-password and /logout until the
 * password change succeeds.
 */
export function requirePasswordCurrent(req, res, next) {
  if (req.admin?.mustChangePassword) {
    return res.status(403).json({
      ok: false,
      error: "password_change_required",
      message: "You must change your password before using the console.",
    });
  }
  return next();
}

/**
 * CSRF + Origin guard for cookie-authenticated writes. Impersonated requests
 * are still cookie-authenticated (via the independent impersonation cookie)
 * and must pass the same check — skipping them would allow CSRF within an
 * active impersonation.
 */
export function requireAdminCsrf(req, res, next) {
  if (req.admin?.auth !== "session" && req.admin?.auth !== "impersonation") return next();

  const origin = req.get("origin");
  if (origin && !ALLOWED_ORIGINS.has(origin.replace(/\/+$/, "").toLowerCase())) {
    return res.status(403).json({
      ok: false,
      error: "csrf_failed",
      message: "The request origin is not allowed.",
    });
  }

  const token = req.get("x-csrf-token") || "";
  if (!csrfMatches(req.adminSession, token)) {
    return res.status(403).json({
      ok: false,
      error: "csrf_failed",
      message: "The security token is missing or invalid. Please refresh and retry.",
    });
  }
  return next();
}
