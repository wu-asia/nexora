import { getDb } from "../database/index.js";

/**
 * Database-backed sending policy. Defaults live in migration 004; this module
 * only reads and validates updates. Callers must have passed the owner guard.
 */

const POLICY_COLUMNS = `id, daily_limit_per_email, cooldown_seconds,
  ip_send_limit, ip_window_seconds, global_daily_limit, paused, updated_at, updated_by`;

export function getPolicy() {
  return getDb().prepare(`SELECT ${POLICY_COLUMNS} FROM email_policy WHERE id = 1`).get();
}

export function updatePolicy(fields, adminId = null) {
  const allowed = new Set([
    "daily_limit_per_email",
    "cooldown_seconds",
    "ip_send_limit",
    "ip_window_seconds",
    "global_daily_limit",
    "paused",
  ]);
  const entries = Object.entries(fields).filter(([key]) => allowed.has(key));
  if (!entries.length) return getPolicy();

  const assignments = entries.map(([key]) => `${key} = ?`).join(", ");
  getDb()
    .prepare(
      `UPDATE email_policy
          SET ${assignments}, updated_at = datetime('now'), updated_by = ?
        WHERE id = 1`
    )
    .run(...entries.map(([, value]) => value), adminId);
  return getPolicy();
}

export function getOverride(email) {
  return getDb()
    .prepare(
      `SELECT email, daily_limit, cooldown_seconds, note, updated_at, updated_by
         FROM email_policy_overrides WHERE email = ? COLLATE NOCASE`
    )
    .get(email);
}

export function listOverrides() {
  return getDb()
    .prepare(
      `SELECT email, daily_limit, cooldown_seconds, note, updated_at
         FROM email_policy_overrides ORDER BY email ASC`
    )
    .all();
}

export function upsertOverride({ email, dailyLimit, cooldownSeconds, note, adminId }) {
  getDb()
    .prepare(
      `INSERT INTO email_policy_overrides
         (email, daily_limit, cooldown_seconds, note, updated_at, updated_by)
       VALUES (?, ?, ?, ?, datetime('now'), ?)
       ON CONFLICT(email) DO UPDATE SET
         daily_limit = excluded.daily_limit,
         cooldown_seconds = excluded.cooldown_seconds,
         note = excluded.note,
         updated_at = datetime('now'),
         updated_by = excluded.updated_by`
    )
    .run(email, dailyLimit ?? null, cooldownSeconds ?? null, note || null, adminId);
}

export function deleteOverride(email) {
  return getDb()
    .prepare("DELETE FROM email_policy_overrides WHERE email = ? COLLATE NOCASE")
    .run(email).changes;
}
