import express from "express";
import { isDbUp } from "../db/index.js";

const router = express.Router();

const startedAt = Date.now();

/**
 * GET /health
 *
 * Deliberately minimal: uptime plus a coarse database flag.
 * Never exposes the database path, version, row counts or file size.
 */
router.get("/health", (_req, res) => {
  const db = isDbUp();
  const healthy = db;

  res.status(healthy ? 200 : 503).json({
    ok: healthy,
    uptime: Math.round((Date.now() - startedAt) / 1000),
    db: db ? "up" : "down",
  });
});

export default router;
