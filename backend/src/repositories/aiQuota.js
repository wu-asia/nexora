/**
 * Admin-facing reads/writes for the quota policy, token ledger and debt views.
 * Core admission/settlement stays in src/ai/quota.js; this file only provides
 * SQL accessors. Consumption itself is always read from ai_usage_events.
 */

import { getDb, transaction } from "../database/index.js";

const nowSql = () =>
  new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "").slice(0, 19);

export function getPolicyRow(userId) {
  if (userId == null) return null;
  return (
    getDb().prepare("SELECT * FROM ai_user_quota_policies WHERE user_id = ?").get(userId) ??
    null
  );
}

export function getLegacyOverride(userId) {
  if (userId == null) return null;
  return (
    getDb().prepare("SELECT * FROM ai_user_quota_overrides WHERE user_id = ?").get(userId) ??
    null
  );
}

/**
 * Upserts a user's quota policy and mirrors custom numeric limits into the
 * legacy ai_user_quota_overrides table (kept for compatibility with earlier
 * admin/read paths). Debt buckets and the token ledger are never touched here.
 */
export function upsertPolicy({ userId, mode, dailyRequestsLimit, dailyTokensLimit, adminId }) {
  return transaction(() => {
    const ts = nowSql();
    getDb()
      .prepare(
        `INSERT INTO ai_user_quota_policies
           (user_id, mode, daily_requests_limit, daily_tokens_limit,
            updated_by_admin_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           mode = excluded.mode,
           daily_requests_limit = excluded.daily_requests_limit,
           daily_tokens_limit = excluded.daily_tokens_limit,
           updated_by_admin_id = excluded.updated_by_admin_id,
           updated_at = excluded.updated_at`
      )
      .run(
        userId,
        mode,
        dailyRequestsLimit ?? null,
        dailyTokensLimit ?? null,
        adminId ?? null,
        ts,
        ts
      );

    if (mode === "custom" && (dailyRequestsLimit != null || dailyTokensLimit != null)) {
      getDb()
        .prepare(
          `INSERT INTO ai_user_quota_overrides
             (user_id, daily_tokens_per_user, daily_requests_per_user,
              updated_by_admin_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id) DO UPDATE SET
             daily_tokens_per_user = excluded.daily_tokens_per_user,
             daily_requests_per_user = excluded.daily_requests_per_user,
             updated_by_admin_id = excluded.updated_by_admin_id,
             updated_at = excluded.updated_at`
        )
        .run(userId, dailyTokensLimit ?? null, dailyRequestsLimit ?? null, adminId ?? null, ts, ts);
    } else {
      getDb().prepare("DELETE FROM ai_user_quota_overrides WHERE user_id = ?").run(userId);
    }
    return getPolicyRow(userId);
  });
}

export function latestBucket(userId) {
  return (
    getDb()
      .prepare(
        "SELECT * FROM ai_token_daily_buckets WHERE user_id = ? ORDER BY quota_day DESC LIMIT 1"
      )
      .get(userId) ?? null
  );
}

export function bucketForDay(userId, day) {
  return (
    getDb()
      .prepare("SELECT * FROM ai_token_daily_buckets WHERE user_id = ? AND quota_day = ?")
      .get(userId, day) ?? null
  );
}

export function insertBucketRow({
  userId,
  day,
  allowance,
  debtOpening,
  adjustment = 0,
  waived = 0,
  mode,
}) {
  const ts = nowSql();
  getDb()
    .prepare(
      `INSERT OR IGNORE INTO ai_token_daily_buckets
         (user_id, quota_day, allowance_tokens, debt_opening, adjustment_tokens,
          waived_tokens, policy_mode, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(userId, day, allowance, debtOpening, adjustment, waived, mode, ts, ts);
  return bucketForDay(userId, day);
}

export function updateBucketAllowance(userId, day, allowance, mode) {
  getDb()
    .prepare(
      `UPDATE ai_token_daily_buckets
          SET allowance_tokens = ?, policy_mode = ?, updated_at = ?
        WHERE user_id = ? AND quota_day = ?`
    )
    .run(allowance, mode, nowSql(), userId, day);
}

export function addBucketAdjustment(userId, day, delta) {
  getDb()
    .prepare(
      `UPDATE ai_token_daily_buckets
          SET adjustment_tokens = adjustment_tokens + ?, updated_at = ?
        WHERE user_id = ? AND quota_day = ?`
    )
    .run(delta, nowSql(), userId, day);
}

export function addBucketWaiver(userId, day, amount) {
  getDb()
    .prepare(
      `UPDATE ai_token_daily_buckets
          SET waived_tokens = waived_tokens + ?, updated_at = ?
        WHERE user_id = ? AND quota_day = ?`
    )
    .run(amount, nowSql(), userId, day);
}

export function insertLedger({
  userId,
  day,
  entryType,
  amount,
  requestId = null,
  adminId = null,
  reason = null,
  idempotencyKey = null,
}) {
  const result = getDb()
    .prepare(
      `INSERT OR IGNORE INTO ai_token_ledger
         (user_id, quota_day, entry_type, amount, request_id, admin_id, reason,
          idempotency_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(userId, day, entryType, amount, requestId, adminId, reason, idempotencyKey, nowSql());
  return result.changes > 0;
}

export function findLedgerByIdempotencyKey(key) {
  if (!key) return null;
  return (
    getDb().prepare("SELECT * FROM ai_token_ledger WHERE idempotency_key = ?").get(key) ?? null
  );
}

export function listLedgerForUser(userId, { from, to, limit = 100 } = {}) {
  const clauses = ["user_id = ?"];
  const params = [userId];
  if (from) {
    clauses.push("quota_day >= ?");
    params.push(from);
  }
  if (to) {
    clauses.push("quota_day <= ?");
    params.push(to);
  }
  const safeLimit = Math.min(Math.max(Number(limit) || 100, 1), 500);
  return getDb()
    .prepare(
      `SELECT l.*, a.username AS admin_username
         FROM ai_token_ledger l
         LEFT JOIN administrators a ON a.id = l.admin_id
        WHERE ${clauses.join(" AND ")}
        ORDER BY l.id DESC
        LIMIT ?`
    )
    .all(...params, safeLimit);
}

/**
 * One row per user whose latest materialised bucket has a negative balance
 * (outstanding debt). Balance is computed, never stored.
 */
export function listDebtors({ limit = 200 } = {}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 500);
  return getDb()
    .prepare(
      `SELECT * FROM (
         SELECT b.user_id, b.quota_day AS latest_day, b.allowance_tokens,
                b.debt_opening, b.adjustment_tokens, b.waived_tokens, b.policy_mode,
                b.allowance_tokens + b.adjustment_tokens + b.waived_tokens - b.debt_opening
                  - COALESCE((SELECT SUM(u.total_tokens) FROM ai_usage_events u
                               LEFT JOIN ai_chat_quota_reservations r ON r.request_id = u.request_id
                               WHERE u.user_id = b.user_id AND u.quota_day = b.quota_day
                                 AND (r.request_id IS NULL OR r.policy_mode IS NULL
                                      OR r.policy_mode NOT IN ('unlimited', 'disabled'))), 0)
                  AS balance,
                COALESCE((SELECT SUM(u.total_tokens) FROM ai_usage_events u
                           LEFT JOIN ai_chat_quota_reservations r ON r.request_id = u.request_id
                           WHERE u.user_id = b.user_id AND u.quota_day = b.quota_day
                             AND (r.request_id IS NULL OR r.policy_mode IS NULL
                                  OR r.policy_mode NOT IN ('unlimited', 'disabled'))), 0)
                  AS usage_tokens
           FROM ai_token_daily_buckets b
           JOIN (SELECT user_id, MAX(quota_day) AS max_day
                   FROM ai_token_daily_buckets GROUP BY user_id) latest
             ON latest.user_id = b.user_id AND latest.max_day = b.quota_day
       ) WHERE balance < 0
       ORDER BY balance ASC
       LIMIT ?`
    )
    .all(safeLimit)
    .map((row) => ({ ...row, debt_tokens: Math.abs(row.balance) }));
}

export function listBucketsForUser(userId, limit = 60) {
  const safeLimit = Math.min(Math.max(Number(limit) || 60, 1), 366);
  return getDb()
    .prepare(
      `SELECT * FROM ai_token_daily_buckets WHERE user_id = ? ORDER BY quota_day DESC LIMIT ?`
    )
    .all(userId, safeLimit);
}

export function listReservationsForUser(userId, limit = 50) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  return getDb()
    .prepare(
      `SELECT request_id, conversation_id, quota_day, status, policy_mode,
              daily_requests_limit, daily_tokens_limit, charged_tokens, usage_source,
              release_reason, settled_at, created_at, updated_at
         FROM ai_chat_quota_reservations
        WHERE user_id = ?
        ORDER BY id DESC
        LIMIT ?`
    )
    .all(userId, safeLimit);
}

/** Aggregate ledger totals by entry type for one user (audit view only). */
export function ledgerTotals(userId) {
  const rows = getDb()
    .prepare(
      `SELECT entry_type, COUNT(*) AS entries, COALESCE(SUM(amount), 0) AS total
         FROM ai_token_ledger
        WHERE user_id = ?
        GROUP BY entry_type`
    )
    .all(userId);
  const out = {};
  for (const row of rows) out[row.entry_type] = { entries: row.entries, total: row.total };
  return out;
}

/** Last recorded policy mode change at or before `day` (gap-day replay). */
export function policyModeAt(userId, day) {
  const row = getDb()
    .prepare(
      `SELECT reason FROM ai_token_ledger
        WHERE user_id = ? AND entry_type = 'policy_change' AND quota_day <= ?
        ORDER BY quota_day DESC, id DESC LIMIT 1`
    )
    .get(userId, day);
  if (!row?.reason) return null;
  const match = /^mode:(inherit|custom|unlimited|disabled)/.exec(String(row.reason));
  return match ? match[1] : null;
}

export function sumOutstandingDebt() {
  const rows = listDebtors({ limit: 500 });
  return rows.reduce((total, row) => total + row.debt_tokens, 0);
}

export function listDebtHistory(limit = 30) {
  const safeLimit = Math.min(Math.max(Number(limit) || 30, 1), 100);
  return getDb()
    .prepare(
      `SELECT quota_day,
              SUM(CASE WHEN entry_type = 'grant' THEN amount ELSE 0 END) AS granted_tokens,
              SUM(CASE WHEN entry_type = 'auto_repay' THEN amount ELSE 0 END) AS repaid_tokens,
              SUM(CASE WHEN entry_type = 'debt_waiver' THEN amount ELSE 0 END) AS waived_tokens,
              SUM(CASE WHEN entry_type = 'admin_adjust' THEN amount ELSE 0 END) AS adjusted_tokens
         FROM ai_token_ledger
        WHERE entry_type IN ('grant', 'auto_repay', 'debt_waiver', 'admin_adjust')
        GROUP BY quota_day
        ORDER BY quota_day DESC
        LIMIT ?`
    )
    .all(safeLimit);
}

export function countLegacyOverrides() {
  return getDb().prepare("SELECT COUNT(*) AS n FROM ai_user_quota_overrides").get().n;
}
