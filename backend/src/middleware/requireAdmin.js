import { config } from "../config/index.js";
import { safeTokenEquals } from "../utils/token.js";

/**
 * Legacy static bearer-token guard, kept for the original contact-message
 * admin endpoints and as an emergency access channel.
 *
 * The support centre uses username/password sessions (see Phase 5); this
 * middleware stays deliberately independent of that so disabling the static
 * token can never lock an operator out of nothing but the old routes.
 *
 * If ADMIN_TOKEN is unset (or ADMIN_TOKEN_ENABLED=false) the route does not
 * exist — it answers 503 rather than exposing messages without auth.
 */
export function requireAdmin(req, res, next) {
  if (!config.legacyAdminTokenEnabled) {
    return res.status(503).json({
      ok: false,
      error: "admin_disabled",
      message: "Admin access is not configured.",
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
