import { getDb } from "../database/index.js";
import { redactSecrets } from "../utils/auditIdentity.js";

/**
 * Append-only security-event trail for administrator accounts.
 * Rows are never updated or deleted by application code; cancellation of a
 * session writes a new `session_revoked` event instead.
 */
export function insertLoginEvent({
  adminId = null,
  adminSnapshot = null,
  event,
  method = null,
  result,
  reason = null,
  emailAttempt = null,
  sessionId = null,
  ipHash = null,
  userAgent = null,
  detail = null,
}) {
  if (!adminSnapshot) {
    throw new Error("adminSnapshot is required for a login-history entry");
  }
  const safeDetail = detail === null || detail === undefined ? null : JSON.stringify(redactSecrets(detail));
  getDb()
    .prepare(
      `INSERT INTO admin_login_history
         (admin_id, admin_snapshot, event, method, result, reason,
          email_attempt, session_id, ip_hash, user_agent, detail)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      adminId,
      JSON.stringify(adminSnapshot),
      event,
      method,
      result,
      reason,
      emailAttempt,
      sessionId,
      ipHash,
      userAgent,
      safeDetail
    );
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

/**
 * `adminId` is always supplied by the service layer after it has applied the
 * actor scope; the repository deliberately has no notion of ownership.
 */
export function listLoginHistory({
  adminId = null,
  event = null,
  result = null,
  from = null,
  to = null,
  limit = 50,
  offset = 0,
} = {}) {
  const where = [];
  const params = [];
  if (adminId !== null && adminId !== undefined) {
    where.push("admin_id = ?");
    params.push(adminId);
  }
  if (event) {
    where.push("event = ?");
    params.push(event);
  }
  if (result) {
    where.push("result = ?");
    params.push(result);
  }
  if (from) {
    where.push("created_at >= ?");
    params.push(from);
  }
  if (to) {
    where.push("created_at <= ?");
    params.push(to);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  return getDb()
    .prepare(
      `SELECT id, admin_id, admin_snapshot, event, method, result, reason,
              email_attempt, session_id, ip_hash, user_agent, detail, created_at
         FROM admin_login_history
         ${clause}
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...params, clampInt(limit, 50, 1, 100), clampInt(offset, 0, 0, 1_000_000));
}

export function countLoginHistory({ adminId = null, event = null, result = null, from = null, to = null } = {}) {
  const where = [];
  const params = [];
  if (adminId !== null && adminId !== undefined) {
    where.push("admin_id = ?");
    params.push(adminId);
  }
  if (event) {
    where.push("event = ?");
    params.push(event);
  }
  if (result) {
    where.push("result = ?");
    params.push(result);
  }
  if (from) {
    where.push("created_at >= ?");
    params.push(from);
  }
  if (to) {
    where.push("created_at <= ?");
    params.push(to);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  return getDb()
    .prepare(`SELECT COUNT(*) AS n FROM admin_login_history ${clause}`)
    .get(...params).n;
}
