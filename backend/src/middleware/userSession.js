/**
 * Session + CSRF middleware for registered user accounts.
 *
 * Deliberately independent from middleware/adminSession.js. The two cookie
 * jars (nexora_admin on Path=/api/admin and nexora_user on Path=/api) never
 * read each other's credentials, so an administrator session grants no user
 * identity and vice versa.
 *
 * Cookie-authenticated writes must carry X-CSRF-Token and, when the browser
 * sends one, an Origin in the configured allow-list.
 */

import { config } from "../config/index.js";
import { BUILTIN_ORIGINS } from "./cors.js";
import { findUserSession, userCsrfMatches, touchUserSession } from "../services/userAuth.js";

export const USER_COOKIE_PATH = "/api";

export function parseUserCookies(header = "") {
  const result = {};
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    const key = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (key) result[key] = decodeURIComponent(value);
  }
  return result;
}

export function userSessionCookie(token, maxAgeSeconds) {
  const parts = [
    `${config.userCookieName}=${encodeURIComponent(token)}`,
    "HttpOnly",
    `Path=${USER_COOKIE_PATH}`,
    `SameSite=${config.userCookieSameSite}`,
    `Max-Age=${Math.floor(maxAgeSeconds)}`,
  ];
  if (config.userCookieSecure) parts.push("Secure");
  return parts.join("; ");
}

export function clearUserSessionCookie() {
  const parts = [
    `${config.userCookieName}=`,
    "HttpOnly",
    `Path=${USER_COOKIE_PATH}`,
    `SameSite=${config.userCookieSameSite}`,
    "Max-Age=0",
  ];
  if (config.userCookieSecure) parts.push("Secure");
  return parts.join("; ");
}

function unauthorized(res) {
  return res.status(401).json({
    ok: false,
    error: "unauthorized",
    message: "Please sign in to your account.",
  });
}

const ALLOWED_ORIGINS = new Set([
  ...config.allowedOrigins.map((value) => value.toLowerCase()),
  ...BUILTIN_ORIGINS.map((value) => value.toLowerCase()),
  config.publicOrigin.toLowerCase(),
]);

/** Attaches req.user / req.userSession or answers 401. */
export function requireUserSession(req, res, next) {
  const cookieToken =
    parseUserCookies(req.get("cookie") || "")[config.userCookieName];
  const session = findUserSession(cookieToken);

  if (!session) return unauthorized(res);

  req.user = {
    id: session.user_id,
    email: session.email,
    displayName: session.display_name,
  };
  req.userSession = session;

  touchUserSession(session.session_id);
  return next();
}

/**
 * Origin allow-list check, shared by the CSRF guard and the AI chat router
 * (which also applies it to GETs). Requests without an Origin header (curl,
 * health checks, server-to-server) are not subject to CORS and pass through.
 */
export function userOriginAllowed(origin) {
  if (!origin) return true;
  return ALLOWED_ORIGINS.has(origin.replace(/\/+$/, "").toLowerCase());
}

/** CSRF + Origin guard for state-changing user requests. */
export function requireUserCsrf(req, res, next) {
  if (!userOriginAllowed(req.get("origin"))) {
    return res.status(403).json({
      ok: false,
      error: "csrf_failed",
      message: "The request origin is not allowed.",
    });
  }

  const token = req.get("x-csrf-token") || "";
  if (!userCsrfMatches(req.userSession, token)) {
    return res.status(403).json({
      ok: false,
      error: "csrf_failed",
      message: "The security token is missing or invalid. Please refresh and retry.",
    });
  }
  return next();
}
