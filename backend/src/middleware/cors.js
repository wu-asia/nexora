import cors from "cors";
import { config } from "../config/index.js";

/**
 * CORS with an explicit allow-list.
 *
 * The frontend lives on Cloudflare Pages and talks to this API on a different
 * origin, so browser requests are cross-origin by design. Rules:
 *   - only origins listed in ALLOWED_ORIGINS are allowed (hard-coded hosts on
 *     top of the env list, so a misconfigured .env cannot lock the site out);
 *   - requests without an Origin header (curl, health checks, server-to-server)
 *     pass through — they are not subject to CORS;
 *   - credentials are enabled ONLY for the explicit allow-list, because the
 *     admin console uses an HttpOnly session cookie. Cross-site requests from
 *     any other origin are rejected by the browser; the console adds a CSRF
 *     token and an Origin check as defence in depth.
 */
export const BUILTIN_ORIGINS = [
  "https://nexora.christina.dpdns.org",
  "https://nexora-lfb.pages.dev",
];

export function buildCorsOptions() {
  const allowList = new Set([...config.allowedOrigins, ...BUILTIN_ORIGINS]);

  return {
    origin(origin, callback) {
      if (!origin) return callback(null, true);
      const normalized = origin.replace(/\/+$/, "").toLowerCase();
      const allowed = [...allowList].some(
        (item) => item.toLowerCase() === normalized
      );
      return callback(null, allowed);
    },
    methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "X-Requested-With",
      "X-CSRF-Token",
    ],
    exposedHeaders: ["Retry-After"],
    credentials: true,
    maxAge: 86400,
    optionsSuccessStatus: 204,
  };
}

export function corsMiddleware() {
  return cors(buildCorsOptions());
}

/**
 * Response headers applied to every response.
 * - no-store: ticket data, admin data and health state must never be cached
 *   by an intermediary (Cloudflare, corporate proxy, browser disk cache).
 *   Health is included because a cached "ok" would hide an outage.
 * - nosniff / no-referrer / DENY are cheap hardening.
 */
export function securityHeaders(req, res, next) {
  res.set("Cache-Control", "no-store, max-age=0");
  res.set("Pragma", "no-cache");
  res.set("X-Content-Type-Options", "nosniff");
  res.set("Referrer-Policy", "no-referrer");
  res.set("X-Frame-Options", "DENY");
  next();
}

/**
 * Rejects requests whose Content-Type is not JSON on write endpoints.
 * A browser form post (text/plain, application/x-www-form-urlencoded) is thus
 * rejected before it reaches the parser, which removes a whole class of
 * cross-site form-submission tricks.
 */
export function requireJsonBody(req, res, next) {
  if (!["POST", "PATCH", "PUT"].includes(req.method)) return next();
  const type = (req.get("content-type") || "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") {
    return res.status(415).json({
      ok: false,
      error: "unsupported_media_type",
      message: "Content-Type must be application/json.",
    });
  }
  return next();
}
