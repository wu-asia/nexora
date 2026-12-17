import { getDb, transaction } from "../database/index.js";
import { grantDefaults } from "./adminPermissions.js";
import { identitySnapshot, redactSecrets, sourceUserAgent } from "../utils/auditIdentity.js";

/**
 * Data access for administrators and sessions.
 *
 * Every SQL statement lives here; routes and services never build SQL from
 * user input. All statements are prepared, so values are bound as parameters
 * and cannot be interpreted as SQL.
 */

const SELECT_ADMIN = `
  SELECT id, username, password_hash, display_name, role, disabled,
         email, email_verified_at, created_at, updated_at, last_login_at,
         must_change_password, password_updated_at, deleted_at
    FROM administrators
`;

export function findAdminByUsername(username) {
  return getDb()
    .prepare(`${SELECT_ADMIN} WHERE username = ? COLLATE NOCASE`)
    .get(username);
}

export function findAdminById(id) {
  return getDb().prepare(`${SELECT_ADMIN} WHERE id = ?`).get(id);
}

/** Email is the identifier used by the console login flow. */
export function findAdminByEmail(email) {
  return getDb()
    .prepare(`${SELECT_ADMIN} WHERE email = ? COLLATE NOCASE`)
    .get(email);
}

/**
 * Creates an email-first account. `password_hash` stays NOT NULL for backward
 * compatibility; a random digest means the legacy password path cannot be
 * used for this account.
 *
 * `username` defaults to the address (the pre-existing behaviour for accounts
 * created before usernames were user-chosen). When the console supplies one it
 * is stored exactly as typed — uniqueness is enforced case-insensitively by
 * idx_admin_username_nocase, not by rewriting the value.
 */
export function insertAdminByEmail({
  email,
  username = null,
  displayName = null,
  role = "admin",
  passwordHash,
  mustChangePassword = false,
}) {
  const info = getDb()
    .prepare(
      `INSERT INTO administrators
         (username, password_hash, display_name, role, email,
          must_change_password, password_updated_at)
       VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`
    )
    .run(
      username || email,
      passwordHash,
      displayName || null,
      role,
      email,
      mustChangePassword ? 1 : 0
    );
  const id = Number(info.lastInsertRowid);
  // Ordinary Admins start with the documented minimal baseline. Owners derive
  // all authority from their role and intentionally have no grant rows.
  if (role === "admin") grantDefaults(id);
  return id;
}

export function markEmailVerified(id) {
  getDb()
    .prepare(
      `UPDATE administrators
          SET email_verified_at = datetime('now'), updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(id);
}

/** Public-safe admin list: no password hashes, no deleted rows by default. */
export function listAdmins({ includeDeleted = false } = {}) {
  const where = includeDeleted ? "" : "WHERE deleted_at IS NULL";
  return getDb()
    .prepare(
      `SELECT id, username, display_name, role, disabled,
              email, email_verified_at, created_at, updated_at, last_login_at,
              must_change_password, password_updated_at, deleted_at
         FROM administrators
         ${where}
        ORDER BY id ASC`
    )
    .all();
}

export function updateAdminRole(id, role) {
  return getDb()
    .prepare("UPDATE administrators SET role = ?, updated_at = datetime('now') WHERE id = ?")
    .run(role, id).changes;
}

export function deleteAdmin(id) {
  return getDb().prepare("DELETE FROM administrators WHERE id = ?").run(id).changes;
}

/**
 * Soft delete keeps the administrator row (and its id) so ticket replies,
 * status history and the audit log keep resolving the account name. Sessions
 * are revoked by the caller in the same transaction; `disabled` is also set
 * as a second line of defence for any legacy lookup that only checks it.
 */
export function softDeleteAdmin(id) {
  return getDb()
    .prepare(
      `UPDATE administrators
          SET deleted_at = datetime('now'),
              disabled = 1,
              updated_at = datetime('now')
        WHERE id = ? AND deleted_at IS NULL`
    )
    .run(id).changes;
}

export function countOwners() {
  return getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM administrators WHERE role = 'owner' AND disabled = 0 AND deleted_at IS NULL"
    )
    .get().n;
}

/** Every Owner row, including disabled ones (used by one-time bootstrap). */
export function countOwnerAccounts() {
  return getDb()
    .prepare("SELECT COUNT(*) AS n FROM administrators WHERE role = 'owner'")
    .get().n;
}

export function countAdmins() {
  return getDb().prepare("SELECT COUNT(*) AS n FROM administrators").get().n;
}

export function insertAdmin({ username, passwordHash, displayName, role = "admin" }) {
  const info = getDb()
    .prepare(
      `INSERT INTO administrators (username, password_hash, display_name, role)
       VALUES (?, ?, ?, ?)`
    )
    .run(username, passwordHash, displayName || null, role);
  return Number(info.lastInsertRowid);
}

export function setAdminPassword(id, passwordHash, { mustChangePassword = false } = {}) {
  return getDb()
    .prepare(
      `UPDATE administrators
          SET password_hash = ?,
              must_change_password = ?,
              password_updated_at = datetime('now'),
              updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(passwordHash, mustChangePassword ? 1 : 0, id).changes;
}

/**
 * Suspends or restores an administrator. Suspending revokes all existing
 * sessions in the same transaction, so restoring the account later never
 * silently revives them; the administrator must sign in again.
 */
export function setAdminDisabled(id, disabled) {
  return transaction(() => {
    const changed = getDb()
      .prepare(
        `UPDATE administrators
            SET disabled = ?, updated_at = datetime('now')
          WHERE id = ?`
      )
      .run(disabled ? 1 : 0, id).changes;
    if (disabled) revokeSessionsForAdmin(id);
    return changed;
  });
}

export function markAdminLogin(id) {
  getDb()
    .prepare(
      `UPDATE administrators
          SET last_login_at = datetime('now'), updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(id);
}

// --- Sessions -------------------------------------------------------------

export function insertSession({
  id,
  adminId,
  expiresAt,
  maxExpiresAt,
  ipHash,
  userAgent,
  csrfHash = null,
}) {
  getDb()
    .prepare(
      `INSERT INTO admin_sessions
         (id, admin_id, expires_at, max_expires_at, ip_hash, user_agent, csrf_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, adminId, expiresAt, maxExpiresAt, ipHash || null, sourceUserAgent(userAgent), csrfHash);
}

/**
 * Joins a session with its admin in one query. Expiry is evaluated in SQL so
 * a clock skew between app and database cannot keep a dead session alive.
 */
export function findValidSession(sessionId) {
  return getDb()
    .prepare(
      `SELECT s.id            AS session_id,
              s.admin_id      AS admin_id,
              s.expires_at    AS expires_at,
              s.max_expires_at AS max_expires_at,
              a.username      AS username,
              a.display_name  AS display_name,
              a.role          AS role,
              a.disabled      AS disabled,
              a.email         AS email,
              a.must_change_password AS must_change_password,
              s.csrf_hash     AS csrf_hash
         FROM admin_sessions s
         JOIN administrators a ON a.id = s.admin_id
        WHERE s.id = ?
          AND s.revoked_at IS NULL
          AND s.expires_at     > datetime('now')
          AND s.max_expires_at > datetime('now')
          AND a.deleted_at IS NULL`
    )
    .get(sessionId);
}

export function touchSession(sessionId, expiresAt) {
  getDb()
    .prepare(
      `UPDATE admin_sessions
          SET expires_at = ?, last_seen_at = datetime('now')
        WHERE id = ?`
    )
    .run(expiresAt, sessionId);
}

export function deleteSession(sessionId) {
  return getDb()
    .prepare("DELETE FROM admin_sessions WHERE id = ?")
    .run(sessionId).changes;
}

/** Soft revocation keeps the audit trail of when a session was ended. */
export function revokeSession(sessionId) {
  return getDb()
    .prepare(
      `UPDATE admin_sessions
          SET revoked_at = datetime('now')
        WHERE id = ? AND revoked_at IS NULL`
    )
    .run(sessionId).changes;
}

export function deleteExpiredSessions() {
  return getDb()
    .prepare(
      `DELETE FROM admin_sessions
        WHERE expires_at <= datetime('now')
           OR max_expires_at <= datetime('now')`
    )
    .run().changes;
}

export function deleteSessionsForAdmin(adminId) {
  return getDb()
    .prepare("DELETE FROM admin_sessions WHERE admin_id = ?")
    .run(adminId).changes;
}

/**
 * Soft-revokes every live session for an administrator. Rows are kept so the
 * audit trail of when sessions ended survives; revoked sessions can never be
 * reactivated by restoring an account.
 */
export function revokeSessionsForAdmin(adminId, { exceptSessionId = null } = {}) {
  if (exceptSessionId) {
    return getDb()
      .prepare(
        `UPDATE admin_sessions
            SET revoked_at = datetime('now')
          WHERE admin_id = ? AND revoked_at IS NULL AND id <> ?`
      )
      .run(adminId, exceptSessionId).changes;
  }
  return getDb()
    .prepare(
      `UPDATE admin_sessions
          SET revoked_at = datetime('now')
        WHERE admin_id = ? AND revoked_at IS NULL`
    )
    .run(adminId).changes;
}

/** Number of currently usable sessions for an administrator (detail view). */
export function countActiveSessions(adminId) {
  return getDb()
    .prepare(
      `SELECT COUNT(*) AS n
         FROM admin_sessions
        WHERE admin_id = ?
          AND revoked_at IS NULL
          AND expires_at > datetime('now')
          AND max_expires_at > datetime('now')`
    )
    .get(adminId).n;
}

/**
 * Session-management projection. It intentionally excludes csrf_hash and the
 * cookie token (only its SHA-256 digest is ever stored as `id`).
 */
const SESSION_PROJECTION = `
  SELECT s.id, s.admin_id, s.created_at, s.last_seen_at, s.expires_at,
         s.max_expires_at, s.revoked_at, s.ip_hash, s.user_agent,
         a.username, a.display_name, a.email, a.role, a.deleted_at,
         CASE WHEN s.revoked_at IS NOT NULL THEN 'revoked'
              WHEN s.expires_at <= datetime('now') OR s.max_expires_at <= datetime('now')
                THEN 'expired'
              ELSE 'active' END AS status
    FROM admin_sessions s
    JOIN administrators a ON a.id = s.admin_id
`;

function sessionFilters({ adminId = null, status = "active" } = {}) {
  const where = [];
  const params = [];
  if (adminId !== null && adminId !== undefined) {
    where.push("s.admin_id = ?");
    params.push(adminId);
  }
  if (status === "active") {
    where.push("s.revoked_at IS NULL");
    where.push("s.expires_at > datetime('now')");
    where.push("s.max_expires_at > datetime('now')");
  } else if (status === "revoked") {
    where.push("s.revoked_at IS NOT NULL");
  } else if (status === "expired") {
    where.push("s.revoked_at IS NULL");
    where.push("(s.expires_at <= datetime('now') OR s.max_expires_at <= datetime('now'))");
  } else if (status !== "all") {
    // Fail closed: an unknown status must never widen the result set.
    where.push("0 = 1");
  }
  return { clause: where.length ? `WHERE ${where.join(" AND ")}` : "", params };
}

export function listSessions({
  adminId = null,
  status = "active",
  limit = 50,
  offset = 0,
} = {}) {
  const { clause, params } = sessionFilters({ adminId, status });
  return getDb()
    .prepare(
      `${SESSION_PROJECTION}
       ${clause}
       ORDER BY COALESCE(s.revoked_at, s.last_seen_at, s.created_at) DESC, s.id DESC
       LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);
}

export function countSessions({ adminId = null, status = "active" } = {}) {
  const { clause, params } = sessionFilters({ adminId, status });
  return getDb()
    .prepare(
      `SELECT COUNT(*) AS n
         FROM admin_sessions s
         JOIN administrators a ON a.id = s.admin_id
         ${clause}`
    )
    .get(...params).n;
}

/** Full management record for one session id (the token digest). */
export function findSessionRecord(sessionId) {
  if (typeof sessionId !== "string" || !/^[a-f0-9]{32,128}$/i.test(sessionId)) return null;
  return getDb().prepare(`${SESSION_PROJECTION} WHERE s.id = ?`).get(sessionId) ?? null;
}

// --- Audit ----------------------------------------------------------------

export function insertAudit({
  adminId = null,
  action,
  targetType = null,
  targetId = null,
  detail = null,
  ipHash = null,
  outcome = "success",
  actorSnapshot = undefined,
  targetSnapshot = undefined,
  impersonationId = null,
  effectiveAdminId = null,
  effectiveAdminSnapshot = undefined,
  sessionId = null,
}) {
  // Identity is snapshotted at write time. Even if the administrator row is
  // later hard-deleted, the action remains attributable to a readable person.
  const actor =
    actorSnapshot === undefined
      ? identitySnapshot(adminId == null ? null : findAdminById(adminId))
      : actorSnapshot;
  let target = targetSnapshot;
  if (target === undefined && targetType === "admin" && targetId !== null && targetId !== undefined) {
    const parsed = Number.parseInt(String(targetId), 10);
    target = identitySnapshot(Number.isInteger(parsed) ? findAdminById(parsed) : null);
  }
  const safeOutcome = ["success", "failure", "revoked"].includes(outcome) ? outcome : "success";
  const safeDetail = detail === null || detail === undefined ? null : JSON.stringify(detail);
  const safeSummary = detail === null || detail === undefined ? null : JSON.stringify(redactSecrets(detail));
  // The effective admin is the impersonation target, snapshotted at write time
  // so the record stays readable after a hard delete. Never derive it from the
  // request body — only the validated impersonation context supplies it.
  let effective = effectiveAdminSnapshot;
  if (effective === undefined && effectiveAdminId !== null && effectiveAdminId !== undefined) {
    const parsed = Number.parseInt(String(effectiveAdminId), 10);
    effective = identitySnapshot(Number.isInteger(parsed) ? findAdminById(parsed) : null);
  }
  getDb()
    .prepare(
      `INSERT INTO admin_audit_log
         (admin_id, action, target_type, target_id, detail, ip_hash,
          outcome, actor_snapshot, target_snapshot, change_summary,
          impersonation_id, effective_admin_id, effective_admin_snapshot, session_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      adminId,
      action,
      targetType,
      targetId === null ? null : String(targetId),
      safeDetail,
      ipHash,
      safeOutcome,
      actor === null || actor === undefined ? null : JSON.stringify(actor),
      target === null || target === undefined ? null : JSON.stringify(target),
      safeSummary,
      Number.isInteger(impersonationId) ? impersonationId : null,
      Number.isInteger(Number(effectiveAdminId)) && effectiveAdminId !== null && effectiveAdminId !== undefined
        ? Number(effectiveAdminId)
        : null,
      effective === null || effective === undefined ? null : JSON.stringify(effective),
      sessionId === null || sessionId === undefined ? null : String(sessionId).slice(0, 128)
    );
}

export function listAudit({
  limit = 50,
  offset = 0,
  action = null,
  adminId = null,
  targetId = null,
  outcome = null,
  from = null,
  to = null,
} = {}) {
  const where = [];
  const params = [];
  if (action) {
    where.push("l.action = ?");
    params.push(action);
  }
  if (targetId !== null && targetId !== undefined) {
    where.push("l.target_id = ?");
    params.push(String(targetId));
  }
  if (adminId !== null && adminId !== undefined) {
    where.push("l.admin_id = ?");
    params.push(adminId);
  }
  if (outcome) {
    where.push("l.outcome = ?");
    params.push(outcome);
  }
  if (from) {
    where.push("l.created_at >= ?");
    params.push(from);
  }
  if (to) {
    where.push("l.created_at <= ?");
    params.push(to);
  }
  const sql = `SELECT l.id, l.admin_id, a.username, a.email AS admin_email,
                      l.action, l.target_type, l.target_id, l.detail,
                      l.outcome, l.actor_snapshot, l.target_snapshot,
                      l.change_summary, l.impersonation_id,
                      l.effective_admin_id, l.effective_admin_snapshot,
                      l.session_id, l.created_at
                 FROM admin_audit_log l
                 LEFT JOIN administrators a ON a.id = l.admin_id
                ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
                ORDER BY l.id DESC
                LIMIT ? OFFSET ?`;
  return getDb().prepare(sql).all(...params, limit, offset);
}

export function countAudit({ action = null, adminId = null, targetId = null, outcome = null, from = null, to = null } = {}) {
  const where = [];
  const params = [];
  if (action) {
    where.push("action = ?");
    params.push(action);
  }
  if (targetId !== null && targetId !== undefined) {
    where.push("target_id = ?");
    params.push(String(targetId));
  }
  if (adminId !== null && adminId !== undefined) {
    where.push("admin_id = ?");
    params.push(adminId);
  }
  if (outcome) {
    where.push("outcome = ?");
    params.push(outcome);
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
  return getDb().prepare(`SELECT COUNT(*) AS n FROM admin_audit_log ${clause}`).get(...params).n;
}
