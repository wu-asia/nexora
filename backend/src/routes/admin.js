import express from "express";
import { getDb } from "../database/index.js";
import { requireAdmin } from "../middleware/requireAdmin.js";

/**
 * Legacy contact-message admin routes (static bearer token only).
 *
 * These are NOT part of the Owner/Admin console: the token carries no database
 * administrator identity, role or Owner authority, and the routes are disabled
 * by default unless ADMIN_TOKEN_ENABLED=true with a non-empty ADMIN_TOKEN.
 */

const router = express.Router();

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;

function clampInt(value, { min, max, fallback }) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

// Every legacy route is gated. A request answers 503 unless ADMIN_TOKEN is
// non-empty AND ADMIN_TOKEN_ENABLED=true (disabled by default).
router.use(requireAdmin);

/**
 * GET /api/admin/messages?limit=20&offset=0&status=new
 * Paginated list, newest first. Message bodies are truncated in the list
 * view so a single response stays small.
 */
router.get("/messages", (req, res, next) => {
  try {
    const limit = clampInt(req.query.limit, {
      min: 1,
      max: MAX_LIMIT,
      fallback: DEFAULT_LIMIT,
    });
    const offset = clampInt(req.query.offset, {
      min: 0,
      max: 1_000_000,
      fallback: 0,
    });
    const status = ["new", "read", "archived"].includes(req.query.status)
      ? req.query.status
      : null;

    const database = getDb();

    const where = status ? "WHERE status = ?" : "";
    const params = status ? [status] : [];

    const total = database
      .prepare(`SELECT COUNT(*) AS n FROM contact_messages ${where}`)
      .get(...params).n;

    const rows = database
      .prepare(
        `SELECT id, name, email, service, subject,
                substr(message, 1, 200) AS message_preview,
                length(message) AS message_length,
                status, created_at
           FROM contact_messages
           ${where}
           ORDER BY created_at DESC, id DESC
           LIMIT ? OFFSET ?`
      )
      .all(...params, limit, offset);

    res.json({ ok: true, total, limit, offset, messages: rows });
  } catch (error) {
    next(error);
  }
});

/** GET /api/admin/messages/:id — full record. */
router.get("/messages/:id", (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ ok: false, error: "invalid_id" });
    }

    const row = getDb()
      .prepare(
        `SELECT id, name, email, service, subject, message,
                status, created_at
           FROM contact_messages
          WHERE id = ?`
      )
      .get(id);

    if (!row) {
      return res.status(404).json({ ok: false, error: "not_found" });
    }

    return res.json({ ok: true, message: row });
  } catch (error) {
    return next(error);
  }
});

/**
 * PATCH /api/admin/messages/:id — update workflow status only.
 * This is the single write operation exposed to admin tooling.
 */
router.patch("/messages/:id", (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ ok: false, error: "invalid_id" });
    }

    const status = req.body?.status;
    if (!["new", "read", "archived"].includes(status)) {
      return res.status(400).json({ ok: false, error: "invalid_status" });
    }

    const info = getDb()
      .prepare("UPDATE contact_messages SET status = ? WHERE id = ?")
      .run(status, id);

    if (info.changes === 0) {
      return res.status(404).json({ ok: false, error: "not_found" });
    }

    return res.json({ ok: true, id, status });
  } catch (error) {
    return next(error);
  }
});

export default router;
