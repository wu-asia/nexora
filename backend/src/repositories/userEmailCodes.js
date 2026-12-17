import { getDb } from "../database/index.js";

/**
 * Data access for user registration / password-reset codes and their send
 * ledger. Mirrors the visitor verification repository but is a separate table
 * and quota so the two flows never interfere.
 */

/** UTC calendar day as 'YYYY-MM-DD'. */
export function quotaDayFor(date = new Date()) {
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

// --- Codes -----------------------------------------------------------------

export function insertCode({ email, purpose, codeHash, expiresAt, ipHash = null }) {
  try {
    const info = getDb()
      .prepare(
        `INSERT INTO user_email_codes
           (email, purpose, code_hash, expires_at, ip_hash)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(email, purpose, codeHash, expiresAt, ipHash);
    return { ok: true, id: Number(info.lastInsertRowid) };
  } catch (error) {
    if (
      typeof error?.code === "string" &&
      error.code.startsWith("SQLITE_CONSTRAINT")
    ) {
      return { ok: false, reason: "conflict" };
    }
    throw error;
  }
}

export function invalidateLiveCodes(email, purpose) {
  return getDb()
    .prepare(
      `UPDATE user_email_codes
          SET invalidated_at = datetime('now')
        WHERE email = ?
          AND purpose = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL`
    )
    .run(email, purpose).changes;
}

export function findLiveCode(email, purpose) {
  return getDb()
    .prepare(
      `SELECT id, email, purpose, code_hash, attempts, expires_at, created_at
         FROM user_email_codes
        WHERE email = ?
          AND purpose = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL
          AND expires_at > datetime('now')
        ORDER BY id DESC
        LIMIT 1`
    )
    .get(email, purpose);
}

export function findLatestCode(email, purpose) {
  return getDb()
    .prepare(
      `SELECT id, email, purpose, code_hash, attempts, expires_at,
              consumed_at, invalidated_at, created_at
         FROM user_email_codes
        WHERE email = ?
          AND purpose = ?
        ORDER BY id DESC
        LIMIT 1`
    )
    .get(email, purpose);
}

export function incrementAttempts(id) {
  const database = getDb();
  const info = database
    .prepare(
      `UPDATE user_email_codes
          SET attempts = attempts + 1
        WHERE id = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL`
    )
    .run(id);
  if (info.changes === 0) return null;
  const row = database
    .prepare("SELECT attempts FROM user_email_codes WHERE id = ?")
    .get(id);
  return row ? row.attempts : null;
}

export function consumeCode(id) {
  const info = getDb()
    .prepare(
      `UPDATE user_email_codes
          SET consumed_at = datetime('now')
        WHERE id = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL
          AND expires_at > datetime('now')`
    )
    .run(id);
  return info.changes === 1;
}

export function invalidateCode(id) {
  const info = getDb()
    .prepare(
      `UPDATE user_email_codes
          SET invalidated_at = datetime('now')
        WHERE id = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL`
    )
    .run(id);
  return info.changes === 1;
}

export function deleteCode(id) {
  const info = getDb()
    .prepare(
      `DELETE FROM user_email_codes
        WHERE id = ?
          AND consumed_at IS NULL`
    )
    .run(id);
  return info.changes === 1;
}

export function sweepDeadCodes(olderThanDays = 1) {
  const info = getDb()
    .prepare(
      `DELETE FROM user_email_codes
        WHERE created_at < datetime('now', ?)`
    )
    .run(`-${Math.max(1, Math.floor(olderThanDays))} days`);
  return info.changes;
}

// --- Send ledger -----------------------------------------------------------

export function insertSendLog({
  email,
  purpose,
  quotaDay,
  outcome,
  reason = null,
  ipHash = null,
}) {
  const info = getDb()
    .prepare(
      `INSERT INTO user_email_send_log
         (email, purpose, quota_day, outcome, reason, ip_hash)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(email, purpose, quotaDay, outcome, reason, ipHash);
  return Number(info.lastInsertRowid);
}

export function updateSendOutcome(id, { outcome, reason = null }) {
  getDb()
    .prepare("UPDATE user_email_send_log SET outcome = ?, reason = ? WHERE id = ?")
    .run(outcome, reason, id);
}

export function countSendsForDay(email, purpose, quotaDay) {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n
         FROM user_email_send_log
        WHERE email = ? AND purpose = ? AND quota_day = ?`
    )
    .get(email, purpose, quotaDay);
  return row ? Number(row.n) : 0;
}

/**
 * Seconds until the cooldown from the most recent request for this address and
 * purpose expires (0 when free). Counts every recorded request, including
 * skipped ones, so the response time/status cannot reveal whether an address
 * is registered.
 */
export function cooldownRetryAfter(email, purpose, cooldownSeconds) {
  if (cooldownSeconds <= 0) return 0;
  const row = getDb()
    .prepare(
      `SELECT CAST(
                strftime('%s', datetime('now')) - strftime('%s', created_at)
              AS INTEGER) AS elapsed
         FROM user_email_send_log
        WHERE email = ? AND purpose = ?
        ORDER BY id DESC
        LIMIT 1`
    )
    .get(email, purpose);
  if (!row) return 0;
  return Math.max(0, Math.floor(cooldownSeconds) - Number(row.elapsed));
}
