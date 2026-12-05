import { config } from "../config.js";
import { safeTokenEquals } from "../lib/token.js";

/**
 * Bearer-token guard for admin routes.
 *
 * If ADMIN_TOKEN is not configured the route does not exist at all —
 * it answers 503 rather than exposing messages without auth.
 */
export function requireAdmin(req, res, next) {
  if (!config.adminEnabled) {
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
    return res.status(401).json({ ok: false, error: "unauthorized" });
  }

  return next();
}
