import { config } from "../config/index.js";
import { safeTokenEquals } from "../utils/token.js";

/**
 * Legacy static bearer-token guard for the original contact-message admin
 * endpoints ONLY (`/api/admin/messages*`).
 *
 * This channel is deliberately separate from the console session system:
 *   - it is disabled unless ADMIN_TOKEN is non-empty AND
 *     ADMIN_TOKEN_ENABLED=true (the default is disabled);
 *   - it carries no database administrator identity, role, or Owner authority
 *     and is never accepted by /api/admin/console or /api/admin/auth;
 *   - disabling it never locks anyone out of the console — Owner/Admin access
 *     is recovered through the explicit `npm run admin:bootstrap-owner`
 *     procedure (recipient of the allow-listed account's email) plus the normal
 *     email/password session login.
 *
 * If the channel is not explicitly enabled the route does not exist — it
 * answers 503 rather than exposing messages without auth.
 */
export function requireAdmin(req, res, next) {
  if (!config.legacyAdminTokenEnabled) {
    return res.status(503).json({
      ok: false,
      error: "admin_disabled",
      message: "The legacy admin channel is not enabled.",
    });
  }

  const header = req.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(header);
  const provided = match ? match[1].trim() : "";

  if (!provided || !safeTokenEquals(provided, config.adminToken)) {
    res.set("WWW-Authenticate", 'Bearer realm="nexora-admin"');
    return res.status(401).json({
      ok: false,
      error: "unauthorized",
      message: "Authentication required.",
    });
  }

  return next();
}
