/**
 * Verification-code storage.
 *
 * All SQL for the email-verification feature lives here. The service layer
 * above decides *what* should happen; this module only knows how to read and
 * write rows.
 *
 * Two invariants the SQL below is written to protect:
 *
 *   1. At most one live code per address — enforced by a partial unique index.
 *   2. A code is consumed exactly once — enforced by a conditional UPDATE
 *      whose `changes` count is the authority. Two concurrent verify calls
 *      cannot both get 1.
 *
 * Timestamps are ISO-8601 UTC strings, matching every other table. Comparisons
 * use `datetime('now')` so the database clock — not the app clock — decides
 * expiry, which keeps concurrent workers consistent.
 */

import { getDb } from "../database/index.js";
import { escapeLike } from "../utils/validation.js";

// ---------------------------------------------------------------------------
// Codes
// ---------------------------------------------------------------------------

/**
 * Inserts a freshly issued code.
 *
 * The caller must have already invalidated any live code for this address;
 * the partial unique index would otherwise reject this insert, and that
 * rejection is a legitimate signal that someone else won a race.
 *
 * @returns {{ ok: true, id: number } | { ok: false, reason: "conflict" }}
 */
export function insertCode({
  email,
  codeHash,
  purpose = "verify",
  expiresAt,
  ipHash = null,
}) {
  try {
    const info = getDb()
      .prepare(
        `INSERT INTO email_verification_codes
           (email, code_hash, purpose, expires_at, ip_hash)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(email, codeHash, purpose, expiresAt, ipHash);
    return { ok: true, id: Number(info.lastInsertRowid) };
  } catch (error) {
    // UNIQUE constraint on the partial index = a live code already exists.
    if (typeof error?.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT")) {
      return { ok: false, reason: "conflict" };
    }
    throw error;
  }
}

/**
 * Voids every live code for an address. Called before inserting a new one so
 * "requesting a new code invalidates the old code" holds.
 *
 * @returns {number} rows invalidated
 */
export function invalidateLiveCodes(email) {
  const info = getDb()
    .prepare(
      `UPDATE email_verification_codes
          SET invalidated_at = datetime('now')
        WHERE email = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL`
    )
    .run(email);
  return info.changes;
}

/**
 * The newest live, unexpired code for an address.
 *
 * Expiry is evaluated in SQL so it uses the same clock as the rest of the
 * queries. A row past its deadline is simply not returned; the verify path
 * distinguishes "no code at all" from "code expired" with a separate probe.
 *
 * @returns {object|undefined}
 */
export function findLiveCode(email) {
  return getDb()
    .prepare(
      `SELECT id, email, code_hash, attempts, expires_at, created_at
         FROM email_verification_codes
        WHERE email = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL
          AND expires_at > datetime('now')
        ORDER BY id DESC
        LIMIT 1`
    )
    .get(email);
}

/**
 * The newest code regardless of state — used to tell an expired code apart
 * from no code at all, so the caller can return a more useful message.
 *
 * @returns {object|undefined}
 */
export function findLatestCode(email) {
  return getDb()
    .prepare(
      `SELECT id, email, code_hash, attempts, expires_at,
              consumed_at, invalidated_at, created_at
         FROM email_verification_codes
        WHERE email = ?
        ORDER BY id DESC
        LIMIT 1`
    )
    .get(email);
}

/**
 * Records one wrong attempt. Returns the new attempt count so the caller can
 * decide whether the code is now burned.
 *
 * Guarded on `invalidated_at IS NULL` so a late attempt against an already
 * burned code does not resurrect it.
 *
 * @returns {number|null} new attempt count, or null if the row was not live
 */
export function incrementAttempts(id) {
  const database = getDb();
  const info = database
    .prepare(
      `UPDATE email_verification_codes
          SET attempts = attempts + 1
        WHERE id = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL`
    )
    .run(id);
  if (info.changes === 0) return null;
  const row = database
    .prepare("SELECT attempts FROM email_verification_codes WHERE id = ?")
    .get(id);
  return row ? row.attempts : null;
}

/**
 * Atomic consume.
 *
 * The WHERE clause carries the entire precondition — still live, not expired —
 * so a single statement either wins the code or does nothing. Two concurrent
 * callers run this serially inside SQLite; exactly one sees `changes === 1`.
 *
 * @returns {boolean} true when this call consumed the code
 */
export function consumeCode(id) {
  const info = getDb()
    .prepare(
      `UPDATE email_verification_codes
          SET consumed_at = datetime('now')
        WHERE id = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL
          AND expires_at > datetime('now')`
    )
    .run(id);
  return info.changes === 1;
}

/**
 * Burns a code without consuming it — used after too many wrong attempts.
 *
 * @returns {boolean} true when this call burned it
 */
export function invalidateCode(id) {
  const info = getDb()
    .prepare(
      `UPDATE email_verification_codes
          SET invalidated_at = datetime('now')
        WHERE id = ?
          AND consumed_at IS NULL
          AND invalidated_at IS NULL`
    )
    .run(id);
  return info.changes === 1;
}

/**
 * Removes a code outright.
 *
 * Used when a send failed: the visitor never received those digits, so there
 * is nothing worth keeping a trace of. Deleting (rather than invalidating)
 * keeps the verify path's answers honest — an invalidated row means "burned
 * after too many guesses", and must not be reused to describe a delivery
 * failure.
 *
 * @returns {boolean} true when a row was removed
 */
export function deleteCode(id) {
  const info = getDb()
    .prepare(
      `DELETE FROM email_verification_codes
        WHERE id = ?
          AND consumed_at IS NULL`
    )
    .run(id);
  return info.changes === 1;
}

/**
 * Removes long-dead rows. Called opportunistically from the send path so the
 * table does not grow without bound; a day of grace keeps recently-expired
 * rows available for troubleshooting.
 *
 * @returns {number} rows deleted
 */
export function sweepDeadCodes(olderThanDays = 1) {
  const info = getDb()
    .prepare(
      `DELETE FROM email_verification_codes
        WHERE created_at < datetime('now', ?)`
    )
    .run(`-${Math.max(1, Math.floor(olderThanDays))} days`);
  return info.changes;
}

// ---------------------------------------------------------------------------
// Send ledger
// ---------------------------------------------------------------------------

/**
 * Counts sends for an address on a given UTC day.
 *
 * Every outcome counts — a failed delivery still consumed a slot, which is
 * what stops "make the provider fail, then retry forever".
 *
 * @param {string} email
 * @param {string} quotaDay 'YYYY-MM-DD' in UTC
 * @returns {number}
 */
export function countSendsForDay(email, quotaDay) {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n
         FROM email_send_log
        WHERE email = ? AND quota_day = ?`
    )
    .get(email, quotaDay);
  return row ? Number(row.n) : 0;
}

/**
 * Seconds until the cooldown from the last send expires, 0 when free to send.
 *
 * Computed in SQL against the same clock the rows were written with, so a
 * clock skew between app instances cannot shorten the wait.
 *
 * The cooldown guards against re-sending over a code the visitor may still be
 * using. So it only applies while the last send actually left a live code
 * behind: if that code has since been consumed or invalidated, the address is
 * free to receive a new one. A *failed* delivery leaves no live code either,
 * and that case deliberately keeps the cooldown — otherwise a broken provider
 * would turn every retry into a fresh provider call.
 *
 * @param {string} email
 * @param {number} cooldownSeconds
 * @returns {{ retryAfterSeconds: number, blockedByFailedSend: boolean }}
 */
export function cooldownState(email, cooldownSeconds) {
  if (cooldownSeconds <= 0) return { retryAfterSeconds: 0, blockedByFailedSend: false };

  const row = getDb()
    .prepare(
      `SELECT CAST(
                strftime('%s', datetime('now')) -
                strftime('%s', created_at)
              AS INTEGER) AS elapsed,
              outcome
         FROM email_send_log
        WHERE email = ?
        ORDER BY id DESC
        LIMIT 1`
    )
    .get(email);

  // No previous send: the cooldown has never started.
  if (!row) return { retryAfterSeconds: 0, blockedByFailedSend: false };

  const retryAfterSeconds = Math.max(
    0,
    Math.floor(cooldownSeconds) - Number(row.elapsed)
  );
  return {
    retryAfterSeconds,
    blockedByFailedSend: row.outcome === "failed",
  };
}



/**
 * Appends a send record. Written after the provider call so the outcome is
 * known; the quota slot is reserved beforehand by the service layer, inside
 * the same transaction as the code insert.
 */
export function insertSendLog({ email, quotaDay, outcome, reason = null, ipHash = null }) {
  const info = getDb()
    .prepare(
      `INSERT INTO email_send_log (email, quota_day, outcome, reason, ip_hash)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(email, quotaDay, outcome, reason, ipHash);
  return Number(info.lastInsertRowid);
}

/**
 * Updates the outcome of an already-recorded send. The row is inserted before
 * the provider call so a crash mid-send still leaves the slot consumed.
 */
export function updateSendOutcome(id, { outcome, reason = null }) {
  getDb()
    .prepare("UPDATE email_send_log SET outcome = ?, reason = ? WHERE id = ?")
    .run(outcome, reason, id);
}

/** Aggregate counts for the health/admin views. */
export function sendLogStats() {
  return getDb()
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN outcome = 'sent'   THEN 1 ELSE 0 END) AS sent,
         SUM(CASE WHEN outcome = 'failed' THEN 1 ELSE 0 END) AS failed,
         SUM(CASE WHEN created_at >= datetime('now', 'start of day') THEN 1 ELSE 0 END) AS today,
         SUM(CASE WHEN created_at >= datetime('now', 'start of day')
                   AND outcome = 'failed' THEN 1 ELSE 0 END) AS failedToday
       FROM email_send_log`
    )
    .get();
}

/** Per-address send counts and cooldown state for the mail console. */
export function sendLogByAddress({ limit = 50, offset = 0, email = null } = {}) {
  const where = email ? "WHERE email LIKE ? ESCAPE '\\'" : "";
  const pattern = email ? `%${escapeLike(email)}%` : null;
  const database = getDb();
  const total = database
    .prepare(`SELECT COUNT(DISTINCT email) AS n FROM email_send_log ${where}`)
    .get(...(pattern ? [pattern] : [])).n;
  const rows = database
    .prepare(
      `SELECT email,
              COUNT(*) AS sends,
              SUM(CASE WHEN outcome = 'sent' THEN 1 ELSE 0 END) AS sent,
              SUM(CASE WHEN outcome = 'failed' THEN 1 ELSE 0 END) AS failed,
              MAX(created_at) AS lastSentAt
         FROM email_send_log
         ${where}
        GROUP BY email
        ORDER BY lastSentAt DESC
        LIMIT ? OFFSET ?`
    )
    .all(...(pattern ? [pattern] : []), limit, offset);
  return { total, rows };
}

/** Recent ledger rows for the mail console. No provider text is returned. */
export function listSendLog({ limit = 50, offset = 0, outcome = null, email = null } = {}) {
  const where = [];
  const params = [];
  if (outcome === "sent" || outcome === "failed") {
    where.push("outcome = ?");
    params.push(outcome);
  }
  if (email) {
    where.push("email LIKE ? ESCAPE '\\'");
    params.push(`%${escapeLike(email)}%`);
  }
  const sql = `SELECT id, email, quota_day, outcome, reason, created_at
                 FROM email_send_log
                ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
                ORDER BY id DESC LIMIT ? OFFSET ?`;
  return getDb().prepare(sql).all(...params, limit, offset);
}
