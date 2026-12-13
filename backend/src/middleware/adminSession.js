/**
 * Session middleware for the admin console.
 *
 * Two credential channels are accepted:
 *   1. HttpOnly session cookie (the normal browser path);
 *   2. the legacy ADMIN_TOKEN bearer, kept as a break-glass channel.
 *
 * Cookie-authenticated write requests must also carry X-CSRF-Token and an
 * allowed Origin. The bearer path has no ambient browser credential and is
 * therefore not CSRF-exposed.
 */

import { config } from "../config/index.js";
import { BUILTIN_ORIGINS } from "./cors.js";
import { findSession, csrfMatches } from "../services/adminAuth.js";
import { safeTokenEquals } from "../utils/token.js";
import * as adminRepo from "../repositories/admins.js";

export function parseCookies(header = "") {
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

  if (config.legacyAdminTokenEnabled) {
    const match = /^Bearer\s+(.+)$/i.exec(req.get("authorization") || "");
    if (match && safeTokenEquals(match[1].trim(), config.adminToken)) {
      req.admin = {
        id: null,
        email: null,
        displayName: "Emergency token",
        role: "owner",
        auth: "bearer",
      };
      req.adminSession = null;
      return next();
    }
  }

  return unauthorized(res);
}

/** CSRF + Origin guard for cookie-authenticated writes. */
export function requireAdminCsrf(req, res, next) {
  if (req.admin?.auth !== "session") return next();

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
