import express from "express";
import { config } from "../config/index.js";
import { isDbUp, LATEST_VERSION, getDb } from "../database/index.js";

const router = express.Router();

const startedAt = Date.now();

function snapshot() {
  const dbUp = isDbUp();

  let schemaVersion = null;
  if (dbUp) {
    try {
      schemaVersion = getDb().pragma("user_version", { simple: true });
    } catch {
      schemaVersion = null;
    }
  }

  const schemaOk = schemaVersion === LATEST_VERSION;
  return { healthy: dbUp && schemaOk, dbUp, schemaOk, schemaVersion };
}

/**
 * GET /health
 *
 * Liveness + readiness in one cheap call. Deliberately minimal: uptime, a
 * coarse database flag and the schema version. It never exposes the database
 * path, row counts, file size, environment values or dependency versions.
 *
 * 200 — process is up, the database answers a trivial query, schema matches.
 * 503 — anything below that; a load balancer should stop routing here.
 */
router.get("/health", (_req, res) => {
  const { healthy, dbUp, schemaOk, schemaVersion } = snapshot();

  res.status(healthy ? 200 : 503).json({
    ok: healthy,
    status: healthy ? "ok" : "degraded",
    uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
    db: dbUp ? "up" : "down",
    schema: schemaOk ? "ok" : "outdated",
    schemaVersion,
    version: LATEST_VERSION,
    environment: config.isProduction ? "production" : "development",
  });
});

/**
 * HEAD /health — same status code, no body, for uptime monitors that only
 * inspect the response code.
 */
router.head("/health", (_req, res) => {
  const { healthy } = snapshot();
  res.status(healthy ? 200 : 503).end();
});

export default router;
