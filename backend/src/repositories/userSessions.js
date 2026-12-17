import { getDb } from "../database/index.js";

/**
 * Data access for registered-user sessions.
 *
 * The primary key is sha256(cookie token), so a database leak does not hand
 * out usable session credentials. Expiry, revocation and account status are
 * all evaluated in SQL — the single source of truth for validity.
 */

export function insertSession({
  id,
  userId,
  expiresAt,
  maxExpiresAt,
  ipHash = null,
  userAgent = null,
  csrfHash = null,
}) {
  getDb()
    .prepare(
      `INSERT INTO user_sessions
         (id, user_id, expires_at, max_expires_at, ip_hash, user_agent, csrf_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(id, userId, expiresAt, maxExpiresAt, ipHash, userAgent, csrfHash);
}

export function findValidSession(sessionId) {
  return getDb()
    .prepare(
      `SELECT s.id             AS session_id,
              s.user_id        AS user_id,
              s.expires_at     AS expires_at,
              s.max_expires_at AS max_expires_at,
              s.csrf_hash      AS csrf_hash,
              u.email          AS email,
              u.display_name   AS display_name,
              u.status         AS status,
              u.email_verified_at AS email_verified_at
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.id = ?
          AND s.revoked_at IS NULL
          AND s.expires_at     > datetime('now')
          AND s.max_expires_at > datetime('now')
          AND u.status = 'active'`
    )
    .get(sessionId);
}

export function touchSession(sessionId, expiresAt) {
  getDb()
    .prepare(
      `UPDATE user_sessions
          SET expires_at = ?, last_seen_at = datetime('now')
        WHERE id = ?`
    )
    .run(expiresAt, sessionId);
}

export function revokeSession(sessionId) {
  return getDb()
    .prepare(
      `UPDATE user_sessions
          SET revoked_at = datetime('now')
        WHERE id = ? AND revoked_at IS NULL`
    )
    .run(sessionId).changes;
}

export function revokeAllForUser(userId) {
  return getDb()
    .prepare(
      `UPDATE user_sessions
          SET revoked_at = datetime('now')
        WHERE user_id = ? AND revoked_at IS NULL`
    )
    .run(userId).changes;
}

export function revokeOtherSessions(userId, keepSessionId) {
  return getDb()
    .prepare(
      `UPDATE user_sessions
          SET revoked_at = datetime('now')
        WHERE user_id = ? AND id <> ? AND revoked_at IS NULL`
    )
    .run(userId, keepSessionId).changes;
}

export function deleteExpiredSessions() {
  return getDb()
    .prepare(
      `DELETE FROM user_sessions
        WHERE expires_at <= datetime('now')
           OR max_expires_at <= datetime('now')`
    )
    .run().changes;
}
