import { getDb } from "../database/index.js";

/**
 * Storage for administrator login codes.
 *
 * This table is intentionally unrelated to email_verification_codes and to
 * emailProofToken: a visitor proof can never become an admin credential, and
 * consuming a visitor code can never consume an admin login code.
 */

export function insertCode({ email, codeHash, expiresAt, ipHash = null }) {
  try {
    const info = getDb()
      .prepare(
        `INSERT INTO admin_login_codes (email, code_hash, expires_at, ip_hash)
         VALUES (?, ?, ?, ?)`
      )
      .run(email, codeHash, expiresAt, ipHash);
    return { ok: true, id: Number(info.lastInsertRowid) };
  } catch (error) {
    if (typeof error?.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT")) {
      return { ok: false, reason: "conflict" };
    }
    throw error;
  }
}

export function invalidateLiveCodes(email) {
  return getDb()
    .prepare(
      `UPDATE admin_login_codes
          SET invalidated_at = datetime('now')
        WHERE email = ? AND consumed_at IS NULL AND invalidated_at IS NULL`
    )
    .run(email).changes;
}

export function findLiveCode(email) {
  return getDb()
    .prepare(
      `SELECT id, code_hash, attempts, expires_at
         FROM admin_login_codes
        WHERE email = ? AND consumed_at IS NULL AND invalidated_at IS NULL
          AND expires_at > datetime('now')
        ORDER BY id DESC LIMIT 1`
    )
    .get(email);
}

export function findLatestCode(email) {
  return getDb()
    .prepare(
      `SELECT id, consumed_at, invalidated_at, expires_at
         FROM admin_login_codes
        WHERE email = ? ORDER BY id DESC LIMIT 1`
    )
    .get(email);
}

export function incrementAttempts(id) {
  const updated = getDb()
    .prepare(
      `UPDATE admin_login_codes SET attempts = attempts + 1
        WHERE id = ? AND consumed_at IS NULL AND invalidated_at IS NULL`
    )
    .run(id);
  if (updated.changes === 0) return null;
  return getDb().prepare("SELECT attempts FROM admin_login_codes WHERE id = ?").get(id).attempts;
}

export function invalidateCode(id) {
  return getDb()
    .prepare(
      `UPDATE admin_login_codes SET invalidated_at = datetime('now')
        WHERE id = ? AND consumed_at IS NULL`
    )
    .run(id).changes;
}

export function consumeCode(id) {
  return getDb()
    .prepare(
      `UPDATE admin_login_codes SET consumed_at = datetime('now')
        WHERE id = ? AND consumed_at IS NULL AND invalidated_at IS NULL
          AND expires_at > datetime('now')`
    )
    .run(id).changes === 1;
}

export function lastSentAt(email) {
  const row = getDb()
    .prepare("SELECT created_at FROM admin_login_codes WHERE email = ? ORDER BY id DESC LIMIT 1")
    .get(email);
  if (!row) return null;
  const elapsed = getDb()
    .prepare("SELECT CAST(strftime('%s', datetime('now')) - strftime('%s', ?) AS INTEGER) AS n")
    .get(row.created_at).n;
  return Number(elapsed);
}
