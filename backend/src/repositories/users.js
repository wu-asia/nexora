import { getDb } from "../database/index.js";

/**
 * Data access for registered user accounts and security events.
 *
 * All SQL lives here; every statement is prepared with bound parameters.
 * `password_hash` is selected only for authentication and is never included in
 * a public projection.
 */

const USER_COLUMNS = `
  id, email, email_verified_at, password_hash, display_name, status,
  failed_login_count, locked_until, created_at, updated_at, last_login_at
`;

export function findUserByEmail(email) {
  return getDb()
    .prepare(`SELECT ${USER_COLUMNS} FROM users WHERE email = ? COLLATE NOCASE`)
    .get(email);
}

export function findUserById(id) {
  return getDb().prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?`).get(id);
}

export function insertUser({ email, passwordHash, displayName = null }) {
  const info = getDb()
    .prepare(
      `INSERT INTO users (email, password_hash, display_name)
       VALUES (?, ?, ?)`
    )
    .run(email, passwordHash, displayName);
  return Number(info.lastInsertRowid);
}

export function updateUnverifiedRegistration({ id, passwordHash, displayName }) {
  return getDb()
    .prepare(
      `UPDATE users
          SET password_hash = ?, display_name = ?, updated_at = datetime('now')
        WHERE id = ? AND email_verified_at IS NULL`
    )
    .run(passwordHash, displayName, id).changes;
}

export function markEmailVerified(id) {
  return getDb()
    .prepare(
      `UPDATE users
          SET email_verified_at = datetime('now'), updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(id).changes;
}

export function updateDisplayName(id, displayName) {
  return getDb()
    .prepare(
      `UPDATE users
          SET display_name = ?, updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(displayName, id).changes;
}

export function setPasswordHash(id, passwordHash) {
  return getDb()
    .prepare(
      `UPDATE users
          SET password_hash = ?, updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(passwordHash, id).changes;
}

export function markLogin(id) {
  return getDb()
    .prepare(
      `UPDATE users
          SET last_login_at = datetime('now'),
              failed_login_count = 0,
              updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(id).changes;
}

export function setStatus(id, status) {
  return getDb()
    .prepare(
      `UPDATE users
          SET status = ?, updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(status, id).changes;
}

export function insertEvent({
  userId = null,
  email = null,
  action,
  detail = null,
  ipHash = null,
}) {
  getDb()
    .prepare(
      `INSERT INTO user_events (user_id, email, action, detail, ip_hash)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(
      userId,
      email,
      action,
      detail === null ? null : JSON.stringify(detail),
      ipHash
    );
}

/** Public-safe projection: no password hash, no internal lock state. */
export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    emailVerified: Boolean(row.email_verified_at),
    createdAt: row.created_at,
  };
}
