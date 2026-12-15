import { getDb } from "../database/index.js";

/**
 * Data access for administrators and sessions.
 *
 * Every SQL statement lives here; routes and services never build SQL from
 * user input. All statements are prepared, so values are bound as parameters
 * and cannot be interpreted as SQL.
 */

const SELECT_ADMIN = `
  SELECT id, username, password_hash, display_name, role, disabled,
         email, email_verified_at, created_at, updated_at, last_login_at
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
}) {
  const info = getDb()
    .prepare(
      `INSERT INTO administrators
         (username, password_hash, display_name, role, email)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(username || email, passwordHash, displayName || null, role, email);
  return Number(info.lastInsertRowid);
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

/** Public-safe admin list: no password hashes. */
export function listAdmins() {
  return getDb()
    .prepare(
      `SELECT id, username, display_name, role, disabled,
              email, email_verified_at, created_at, updated_at, last_login_at
         FROM administrators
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

export function countOwners() {
  return getDb()
    .prepare("SELECT COUNT(*) AS n FROM administrators WHERE role = 'owner' AND disabled = 0")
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

export function setAdminPassword(id, passwordHash) {
  return getDb()
    .prepare(
      `UPDATE administrators
          SET password_hash = ?, updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(passwordHash, id).changes;
}

export function setAdminDisabled(id, disabled) {
  return getDb()
    .prepare(
      `UPDATE administrators
          SET disabled = ?, updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(disabled ? 1 : 0, id).changes;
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
    .run(id, adminId, expiresAt, maxExpiresAt, ipHash || null, userAgent || null, csrfHash);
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
              s.csrf_hash     AS csrf_hash
         FROM admin_sessions s
         JOIN administrators a ON a.id = s.admin_id
        WHERE s.id = ?
          AND s.revoked_at IS NULL
          AND s.expires_at     > datetime('now')
          AND s.max_expires_at > datetime('now')`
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

// --- Audit ----------------------------------------------------------------

export function insertAudit({
  adminId = null,
  action,
  targetType = null,
  targetId = null,
  detail = null,
  ipHash = null,
}) {
  getDb()
    .prepare(
      `INSERT INTO admin_audit_log
         (admin_id, action, target_type, target_id, detail, ip_hash)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      adminId,
      action,
      targetType,
      targetId === null ? null : String(targetId),
      detail === null ? null : JSON.stringify(detail),
      ipHash
    );
}

export function listAudit({ limit = 50, offset = 0, action = null, from = null, to = null } = {}) {
  const where = [];
  const params = [];
  if (action) {
    where.push("l.action = ?");
    params.push(action);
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
                      l.action, l.target_type, l.target_id, l.detail, l.created_at
                 FROM admin_audit_log l
                 LEFT JOIN administrators a ON a.id = l.admin_id
                ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
                ORDER BY l.id DESC
                LIMIT ? OFFSET ?`;
  return getDb().prepare(sql).all(...params, limit, offset);
}
