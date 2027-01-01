/**
 * Dual-bucket quota engine (Phase 20).
 *
 * Two independent buckets:
 *   1. Daily request count   — reservation ledger, resets each quota day,
 *                              never carries over.
 *   2. Daily token allowance — per-day grant minus carried debt minus usage;
 *                              unused allowance is forfeited, debt carries
 *                              forward and is repaid first from each new day.
 *
 * Invariants:
 *   - Consumption is read exclusively from ai_usage_events (immutable).
 *   - Debt is never stored as a mutable "remaining" field: a bucket stores the
 *     day's grant and the opening debt; balance is always computed.
 *   - A request admitted while balance > 0 is allowed to finish even if it
 *     overshoots; the overshoot becomes next-day debt automatically.
 *   - Reservation row snapshots the policy/limits/quota day at request start.
 *   - Settlement is idempotent (guarded by status='reserved' + unique ledger
 *     request id).
 */

import { getDb, transaction } from "../database/index.js";
import * as repo from "../repositories/aiQuota.js";

const nowSql = () =>
  new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "").slice(0, 19);

// A request counts toward the daily request bucket once it was admitted, even
// if it later failed. A `released` reservation only counts when it settled
// real/estimated consumption (e.g. client cancelled after partial delivery);
// pre-provider releases (validation/quota rejections, orphan cleanup with no
// usage) do not consume a request slot.
const BILLABLE_PREDICATE =
  "(status IN ('reserved', 'committed', 'failed') OR (status = 'released' AND COALESCE(charged_tokens, 0) > 0))";

export const QUOTA_MODES = Object.freeze(["inherit", "custom", "unlimited", "disabled"]);

// --- Timezone-aware quota day ----------------------------------------------

function readTimezone() {
  try {
    const value = getDb()
      .prepare("SELECT value FROM ai_settings WHERE key = 'quota_timezone'")
      .get()?.value;
    if (value && isValidTimeZone(value)) return value;
  } catch {
    /* fall through to UTC */
  }
  return "UTC";
}

export function isValidTimeZone(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 64) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

function tzParts(date, timeZone) {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = Object.fromEntries(formatter.formatToParts(date).map((p) => [p.type, p.value]));
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

export function addDays(day, count) {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + count)).toISOString().slice(0, 10);
}

export function quotaDayAt(date, timeZone) {
  const tz = timeZone && isValidTimeZone(timeZone) ? timeZone : "UTC";
  if (tz === "UTC") return date.toISOString().slice(0, 10);
  const p = tzParts(date, tz);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/** Current quota day, reset boundary and seconds remaining in the zone. */
export function quotaTimeInfo(now = new Date(), timeZone = null) {
  const tz = timeZone ?? readTimezone();
  const day = quotaDayAt(now, tz);
  let nextResetAt;
  if (tz === "UTC") {
    nextResetAt = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
    );
  } else {
    const [y, m, d] = day.split("-").map(Number);
    const localMidnightAsUtc = Date.UTC(y, m - 1, d + 1, 0, 0, 0);
    const offsetAt = (instant) => {
      const p = tzParts(instant, tz);
      return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) -
        Math.floor(instant.getTime() / 1000) * 1000;
    };
    const offset = offsetAt(now);
    let candidate = new Date(localMidnightAsUtc - offset);
    const offsetAtCandidate = offsetAt(candidate);
    if (offsetAtCandidate !== offset) candidate = new Date(localMidnightAsUtc - offsetAtCandidate);
    nextResetAt = candidate;
  }
  const secondsUntilReset = Math.max(1, Math.ceil((nextResetAt.getTime() - now.getTime()) / 1000));
  return {
    timezone: tz,
    day,
    nextResetAt: nextResetAt.toISOString(),
    secondsUntilReset,
    retryAfterSeconds: secondsUntilReset,
  };
}

// --- Policy resolution ------------------------------------------------------

/**
 * Effective quota policy for a user. Unset dimensions inherit the current
 * global defaults; `unlimited` and `disabled` are explicit modes (never
 * encoded as zero).
 */
export function resolveQuotaPolicy(userId, settings) {
  const globalRequests = Number(settings?.daily_requests_per_user ?? 0);
  const globalTokens = Number(settings?.daily_tokens_per_user ?? 0);
  if (userId == null) {
    return {
      mode: "inherit",
      daily_requests_limit: globalRequests,
      daily_tokens_limit: globalTokens,
      request_source: "global",
      token_source: "global",
      policy: null,
    };
  }
  const row = repo.getPolicyRow(userId);
  let mode = row?.mode ?? "inherit";
  let requestsLimit = row?.daily_requests_limit ?? null;
  let tokensLimit = row?.daily_tokens_limit ?? null;
  if (!row) {
    // Compatibility with pre-migration overrides written directly by tools.
    const legacy = repo.getLegacyOverride(userId);
    if (legacy && (legacy.daily_requests_per_user != null || legacy.daily_tokens_per_user != null)) {
      mode = "custom";
      requestsLimit = legacy.daily_requests_per_user ?? null;
      tokensLimit = legacy.daily_tokens_per_user ?? null;
    }
  }
  if (mode === "unlimited") {
    return {
      mode,
      daily_requests_limit: null,
      daily_tokens_limit: null,
      request_source: "unlimited",
      token_source: "unlimited",
      policy: row ?? null,
    };
  }
  if (mode === "disabled") {
    return {
      mode,
      daily_requests_limit: 0,
      daily_tokens_limit: 0,
      request_source: "disabled",
      token_source: "disabled",
      policy: row ?? null,
    };
  }
  return {
    mode,
    daily_requests_limit: requestsLimit ?? globalRequests,
    daily_tokens_limit: tokensLimit ?? globalTokens,
    request_source: requestsLimit != null ? "custom" : "global",
    token_source: tokensLimit != null ? "custom" : "global",
    policy: row ?? null,
  };
}

// --- Token bucket -----------------------------------------------------------

export function usageTokensForDay(userId, day, { includeExempt = false } = {}) {
  if (includeExempt) {
    const row = getDb()
      .prepare(
        `SELECT COALESCE(SUM(total_tokens), 0) AS tokens
           FROM ai_usage_events
          WHERE user_id = ? AND quota_day = ?`
      )
      .get(userId, day);
    return Number(row?.tokens ?? 0);
  }
  // Consumption admitted under an unlimited (or disabled) policy snapshot never
  // creates or deepens debt, even if the policy changes later the same day.
  const row = getDb()
    .prepare(
      `SELECT COALESCE(SUM(u.total_tokens), 0) AS tokens
         FROM ai_usage_events u
         LEFT JOIN ai_chat_quota_reservations r ON r.request_id = u.request_id
        WHERE u.user_id = ? AND u.quota_day = ?
          AND (r.request_id IS NULL OR r.policy_mode IS NULL
               OR r.policy_mode NOT IN ('unlimited', 'disabled'))`
    )
    .get(userId, day);
  return Number(row?.tokens ?? 0);
}

export function usedRequestsForDay(userId, day) {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM ai_chat_quota_reservations
        WHERE user_id = ? AND quota_day = ? AND ${BILLABLE_PREDICATE}`
    )
    .get(userId, day);
  return Number(row?.n ?? 0);
}

export function usedRequestEventsForDay(userId, day) {
  const row = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM ai_usage_events WHERE user_id = ? AND quota_day = ?"
    )
    .get(userId, day);
  return Number(row?.n ?? 0);
}

function balanceOf(bucket, usedTokens) {
  return (
    Number(bucket.allowance_tokens ?? 0) +
    Number(bucket.adjustment_tokens ?? 0) +
    Number(bucket.waived_tokens ?? 0) -
    Number(bucket.debt_opening ?? 0) -
    usedTokens
  );
}

function recordGrant(userId, day, allowance) {
  repo.insertLedger({
    userId,
    day,
    entryType: "grant",
    amount: allowance,
    reason: "daily_allowance",
    idempotencyKey: `grant:${userId}:${day}`,
  });
}

function recordAutoRepay(userId, day, amount) {
  if (amount <= 0) return;
  repo.insertLedger({
    userId,
    day,
    entryType: "auto_repay",
    amount,
    reason: "debt_auto_repayment",
    idempotencyKey: `repay:${userId}:${day}`,
  });
}

/**
 * Materialises the bucket for `day` (and any intervening debt-repayment days
 * since the last materialised bucket) inside the caller's transaction.
 * Unused allowance from earlier days is forfeited; only debt carries forward.
 */
export function ensureBucket(userId, day, policy, { currentDay = day, now = new Date() } = {}) {
  if (userId == null) return null;
  if (policy.mode === "unlimited" || policy.mode === "disabled") return null;
  // The materialisation writes a bucket row, a grant ledger row and (for
  // carried debt) one auto-repayment row per intervening day. All of it is
  // one atomic unit so a crash can never leave a half-created day.
  return transaction(() => materialiseBucket(userId, day, policy, { currentDay, now }));
}

function materialiseBucket(userId, day, policy, { currentDay = day, now = new Date() }) {
  const allowance = Math.max(0, Number(policy.daily_tokens_limit ?? 0));

  const existing = repo.bucketForDay(userId, day);
  if (existing) {
    if (day === currentDay && existing.allowance_tokens !== allowance) {
      const before = existing.allowance_tokens;
      repo.updateBucketAllowance(userId, day, allowance, policy.mode);
      repo.insertLedger({
        userId,
        day,
        entryType: "policy_change",
        amount: allowance - before,
        reason: `allowance_changed:${before}->${allowance}`,
        idempotencyKey: `policy:${userId}:${day}:${allowance}:${Date.now()}`,
      });
      return repo.bucketForDay(userId, day);
    }
    return existing;
  }

  let debtOpening = 0;
  const latest = repo.latestBucket(userId);
  const latestBefore = latest && latest.quota_day < day ? latest : null;
  if (latestBefore) {
    let debt = Math.max(0, -balanceOf(latestBefore, usageTokensForDay(userId, latestBefore.quota_day)));
    let cursor = addDays(latestBefore.quota_day, 1);
    let guard = 0;
    while (debt > 0 && cursor < day && guard < 3700) {
      // Days spent on an unlimited/disabled policy neither grant an allowance
      // nor repay debt: they are skipped entirely, so switching modes can never
      // erase the debt that existed before or after the exempt period.
      const historicalMode = repo.policyModeAt(userId, cursor) ?? policy.mode;
      const exemptDay = historicalMode === "unlimited" || historicalMode === "disabled";
      if (!exemptDay) {
        repo.insertBucketRow({
          userId,
          day: cursor,
          allowance,
          debtOpening: debt,
          mode: historicalMode,
        });
        recordGrant(userId, cursor, allowance);
        if (debt > 0) {
          const repay = Math.min(debt, allowance);
          recordAutoRepay(userId, cursor, repay);
          debt = Math.max(0, debt - allowance);
        }
      }
      cursor = addDays(cursor, 1);
      guard += 1;
    }
    debtOpening = debt;
  }

  repo.insertBucketRow({
    userId,
    day,
    allowance,
    debtOpening,
    mode: policy.mode,
  });
  recordGrant(userId, day, allowance);
  if (debtOpening > 0) recordAutoRepay(userId, day, Math.min(debtOpening, allowance));
  return repo.bucketForDay(userId, day);
}

/**
 * Computes today's/per-day token bucket view. Balance = allowance +
 * adjustments + waivers - opening debt - day's usage.
 */
export function evaluateTokenStatus(userId, { day, policy, currentDay = day, materialize = true }) {
  if (policy.mode === "unlimited") {
    return {
      unlimited: true,
      disabled: false,
      bucket: null,
      allowance: null,
      used: usageTokensForDay(userId, day, { includeExempt: true }),
      balance: null,
      available: null,
      debt: 0,
      debt_opening: 0,
      adjustment_tokens: 0,
      waived_tokens: 0,
      policy_mode: "unlimited",
    };
  }
  if (policy.mode === "disabled") {
    return {
      unlimited: false,
      disabled: true,
      bucket: null,
      allowance: 0,
      used: usageTokensForDay(userId, day),
      balance: 0,
      available: 0,
      debt: 0,
      debt_opening: 0,
      adjustment_tokens: 0,
      waived_tokens: 0,
      policy_mode: "disabled",
    };
  }
  const bucket = materialize
    ? ensureBucket(userId, day, policy, { currentDay })
    : repo.bucketForDay(userId, day);
  const used = usageTokensForDay(userId, day);
  const effectiveBucket =
    bucket ?? { allowance_tokens: policy.daily_tokens_limit ?? 0, debt_opening: 0, adjustment_tokens: 0, waived_tokens: 0 };
  const balance = balanceOf(effectiveBucket, used);
  return {
    unlimited: false,
    disabled: false,
    bucket: effectiveBucket,
    allowance: Number(effectiveBucket.allowance_tokens ?? 0),
    used,
    balance,
    available: Math.max(0, balance),
    debt: Math.max(0, -balance),
    debt_opening: Number(effectiveBucket.debt_opening ?? 0),
    adjustment_tokens: Number(effectiveBucket.adjustment_tokens ?? 0),
    waived_tokens: Number(effectiveBucket.waived_tokens ?? 0),
    policy_mode: policy.mode,
  };
}

// --- Admission + settlement -------------------------------------------------

/**
 * Atomic admission for one new chat request:
 *   policy check -> request-count bucket -> token bucket -> global cap ->
 *   reservation insert (with policy/day snapshot).
 * All checks and the INSERT share one SQLite transaction.
 */
export function reserveQuotaSlot({ requestId, userId, conversationId, settings, now = new Date() }) {
  const time = quotaTimeInfo(now);
  const day = time.day;
  return transaction(() => {
    const policy = resolveQuotaPolicy(userId, settings);
    const usedRequests = usedRequestsForDay(userId, day);
    if (policy.mode === "disabled") {
      return {
        ok: false,
        reason: "user_disabled",
        time,
        policyMode: "disabled",
        usedRequests,
      };
    }
    if (policy.mode !== "unlimited") {
      if (
        policy.daily_requests_limit != null &&
        usedRequests >= policy.daily_requests_limit
      ) {
        return {
          ok: false,
          reason: "user_quota",
          time,
          policyMode: policy.mode,
          usedRequests,
          limit: policy.daily_requests_limit,
        };
      }
      const tokenStatus = evaluateTokenStatus(userId, {
        day,
        policy,
        currentDay: day,
        materialize: true,
      });
      if (tokenStatus.balance <= 0) {
        return {
          ok: false,
          reason: tokenStatus.debt > 0 ? "token_debt" : "token_quota",
          time,
          policyMode: policy.mode,
          tokenStatus,
          usedRequests,
        };
      }
    }
    const globalLimit = Number(settings?.daily_requests_global ?? 1000);
    const globalUsed = getDb()
      .prepare(
        `SELECT COUNT(*) AS n FROM ai_chat_quota_reservations
          WHERE quota_day = ? AND ${BILLABLE_PREDICATE}`
      )
      .get(day).n;
    if (globalUsed >= globalLimit) {
      return { ok: false, reason: "global_quota", time, policyMode: policy.mode, usedRequests };
    }
    const ts = nowSql();
    getDb()
      .prepare(
        `INSERT INTO ai_chat_quota_reservations
           (request_id, user_id, conversation_id, quota_day, status, policy_mode,
            daily_requests_limit, daily_tokens_limit, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'reserved', ?, ?, ?, ?, ?)`
      )
      .run(
        requestId,
        userId,
        conversationId ?? null,
        day,
        policy.mode,
        policy.daily_requests_limit ?? null,
        policy.daily_tokens_limit ?? null,
        ts,
        ts
      );
    return {
      ok: true,
      time,
      quotaDay: day,
      policyMode: policy.mode,
      policy: {
        mode: policy.mode,
        daily_requests_limit: policy.daily_requests_limit,
        daily_tokens_limit: policy.daily_tokens_limit,
      },
      usedRequests: usedRequests + 1,
    };
  });
}

/**
 * Settles a reservation exactly once. Retrying after the first settlement is a
 * no-op, so a retried/recovered request can never be double-charged.
 *
 * charged_tokens records the settled amount whenever real (or estimated) usage
 * is supplied — including a cancelled/truncated turn with partial consumption.
 */
export function settleReservation(
  requestId,
  { status, usage = null, usageSource = null, reason = null, now = new Date() }
) {
  const ts = nowSql();
  return transaction(() => {
    const db = getDb();
    const reservation = db
      .prepare("SELECT * FROM ai_chat_quota_reservations WHERE request_id = ?")
      .get(requestId);
    if (!reservation) return { settled: false, missing: true };
    if (reservation.status !== "reserved") {
      return {
        settled: false,
        already: {
          status: reservation.status,
          charged_tokens: reservation.charged_tokens ?? 0,
          usage_source: reservation.usage_source ?? null,
        },
      };
    }
    const tokens = Math.max(0, Math.floor(Number(usage?.total_tokens ?? 0) || 0));
    const charged = tokens;
    db.prepare(
      `UPDATE ai_chat_quota_reservations
          SET status = ?, release_reason = COALESCE(?, release_reason),
              charged_tokens = ?, usage_source = ?, settled_at = ?, updated_at = ?
        WHERE request_id = ? AND status = 'reserved'`
    ).run(status, reason, charged, usageSource, ts, ts, requestId);

    if (charged > 0 && reservation.policy_mode !== "unlimited") {
      repo.insertLedger({
        userId: reservation.user_id,
        day: reservation.quota_day,
        entryType: "usage",
        amount: -charged,
        requestId,
        reason: `settlement:${usageSource ?? "provider"}`,
      });
    }
    void now;
    return {
      settled: true,
      status,
      charged_tokens: charged,
      quota_day: reservation.quota_day,
    };
  });
}

// --- User-facing quota status ----------------------------------------------

export function getUserQuotaStatus(userId, { settings, now = new Date() }) {
  const time = quotaTimeInfo(now);
  const day = time.day;
  const policy = resolveQuotaPolicy(userId, settings);
  const usedRequests = usedRequestsForDay(userId, day);

  if (policy.mode === "disabled") {
    return {
      ok: true,
      quota_day: day,
      timezone: time.timezone,
      resets_at: time.nextResetAt,
      retry_after_seconds: time.secondsUntilReset,
      policy_mode: "disabled",
      requests: { used: usedRequests, limit: 0, remaining: 0, unlimited: false },
      tokens: {
        used: usageTokensForDay(userId, day),
        allowance: 0,
        balance: 0,
        remaining: 0,
        debt: 0,
        unlimited: false,
      },
      blocked: { reason: "user_disabled" },
    };
  }

  if (policy.mode === "unlimited") {
    return {
      ok: true,
      quota_day: day,
      timezone: time.timezone,
      resets_at: time.nextResetAt,
      retry_after_seconds: time.secondsUntilReset,
      policy_mode: "unlimited",
      requests: { used: usedRequests, limit: null, remaining: null, unlimited: true },
      tokens: {
        used: usageTokensForDay(userId, day, { includeExempt: true }),
        allowance: null,
        balance: null,
        remaining: null,
        debt: 0,
        unlimited: true,
      },
      blocked: null,
    };
  }

  const tokens = evaluateTokenStatus(userId, { day, policy, currentDay: day, materialize: true });
  const limit = policy.daily_requests_limit;
  const requestsRemaining = limit == null ? null : Math.max(0, limit - usedRequests);
  let blocked = null;
  if (usedRequests >= limit) {
    blocked = { reason: "user_quota" };
  } else if (tokens.balance <= 0) {
    blocked = { reason: tokens.debt > 0 ? "token_debt" : "token_quota" };
  }

  let recovery = null;
  if (blocked?.reason === "user_quota") {
    recovery = {
      kind: "daily_reset",
      days_until_clear: 0,
      estimated_at: time.nextResetAt,
    };
  } else if (blocked?.reason === "token_debt") {
    const dailyAllowance = Math.max(1, Number(tokens.allowance ?? 1));
    const days = Math.max(1, Math.ceil(tokens.debt / dailyAllowance));
    const [y, m, d] = day.split("-").map(Number);
    const estimated = new Date(Date.UTC(y, m - 1, d + days)).toISOString();
    recovery = {
      kind: "debt_repayment",
      days_until_clear: days,
      estimated_at: estimated,
      daily_allowance: tokens.allowance,
    };
  } else if (blocked?.reason === "token_quota") {
    recovery = { kind: "daily_reset", days_until_clear: 1, estimated_at: time.nextResetAt };
  }

  return {
    ok: true,
    quota_day: day,
    timezone: time.timezone,
    resets_at: time.nextResetAt,
    retry_after_seconds: time.secondsUntilReset,
    policy_mode: policy.mode,
    requests: {
      used: usedRequests,
      limit,
      remaining: requestsRemaining,
      unlimited: false,
    },
    tokens: {
      used: tokens.used,
      allowance: tokens.allowance,
      balance: tokens.balance,
      remaining: tokens.available,
      debt: tokens.debt,
      debt_opening: tokens.debt_opening,
      adjustment: tokens.adjustment_tokens,
      waived: tokens.waived_tokens,
      unlimited: false,
    },
    blocked,
    recovery,
  };
}

// --- Admin operations -------------------------------------------------------

export function setUserQuotaPolicy({
  userId,
  mode,
  dailyRequestsLimit = null,
  dailyTokensLimit = null,
  adminId = null,
  reason = null,
  now = new Date(),
}) {
  return transaction(() => {
    const before = repo.getPolicyRow(userId);
    const previousMode = before?.mode ?? "inherit";
    const next = repo.upsertPolicy({
      userId,
      mode,
      dailyRequestsLimit: mode === "custom" ? dailyRequestsLimit : null,
      dailyTokensLimit: mode === "custom" ? dailyTokensLimit : null,
      adminId,
    });
    const changed =
      previousMode !== next.mode ||
      (before?.daily_requests_limit ?? null) !== (next.daily_requests_limit ?? null) ||
      (before?.daily_tokens_limit ?? null) !== (next.daily_tokens_limit ?? null);
    if (changed) {
      // Append-only history: used for audit and to replay gap days correctly.
      // It never touches buckets or usage, so existing debt is preserved.
      const day = quotaTimeInfo(now).day;
      repo.insertLedger({
        userId,
        day,
        entryType: "policy_change",
        amount: 0,
        adminId,
        reason: `mode:${next.mode}`,
        idempotencyKey: `policy:${userId}:${day}:${Date.now()}:${Math.floor(Math.random() * 1e9)}`,
      });
      void reason;
    }
    return { before, after: next, previous_mode: previousMode };
  });
}

/** Manual adjustment of today's available tokens (positive credit / negative debit). */
export function adjustTodayTokens({ userId, amount, reason, idempotencyKey, adminId, settings, now = new Date() }) {
  const time = quotaTimeInfo(now);
  const day = time.day;
  return transaction(() => {
    const existingLedger = repo.findLedgerByIdempotencyKey(idempotencyKey);
    if (existingLedger) {
      return {
        idempotent_replay: true,
        entry: existingLedger,
        quota_day: day,
      };
    }
    const policy = resolveQuotaPolicy(userId, settings);
    if (policy.mode === "disabled" || policy.mode === "unlimited") {
      return { error: "policy_not_applicable", policyMode: policy.mode };
    }
    ensureBucket(userId, day, policy, { currentDay: day });
    repo.addBucketAdjustment(userId, day, amount);
    const inserted = repo.insertLedger({
      userId,
      day,
      entryType: "admin_adjust",
      amount,
      adminId,
      reason,
      idempotencyKey,
    });
    const status = evaluateTokenStatus(userId, { day, policy, currentDay: day, materialize: false });
    return {
      idempotent_replay: false,
      inserted,
      quota_day: day,
      adjustment: amount,
      balance: status.balance,
      debt: status.debt,
    };
  });
}

/** Waives outstanding token debt (capped at the debt that exists right now). */
export function waiveUserDebt({ userId, amount = null, reason, idempotencyKey, adminId, settings, now = new Date() }) {
  const time = quotaTimeInfo(now);
  const day = time.day;
  return transaction(() => {
    const existingLedger = repo.findLedgerByIdempotencyKey(idempotencyKey);
    if (existingLedger) {
      return { idempotent_replay: true, entry: existingLedger, quota_day: day };
    }
    const policy = resolveQuotaPolicy(userId, settings);
    if (policy.mode === "unlimited") {
      return { error: "unlimited_has_no_debt", policyMode: policy.mode };
    }
    if (policy.mode === "disabled") {
      return { error: "policy_not_applicable", policyMode: policy.mode };
    }
    ensureBucket(userId, day, policy, { currentDay: day });
    const before = evaluateTokenStatus(userId, { day, policy, currentDay: day, materialize: false });
    const outstanding = before.debt;
    if (outstanding <= 0) {
      return { error: "no_outstanding_debt", quota_day: day, debt: 0 };
    }
    const requested = amount == null ? outstanding : Math.floor(Number(amount));
    if (!Number.isInteger(requested) || requested <= 0) {
      return { error: "invalid_amount" };
    }
    const waived = Math.min(requested, outstanding);
    repo.addBucketWaiver(userId, day, waived);
    repo.insertLedger({
      userId,
      day,
      entryType: "debt_waiver",
      amount: waived,
      adminId,
      reason,
      idempotencyKey,
    });
    const after = evaluateTokenStatus(userId, { day, policy, currentDay: day, materialize: false });
    return {
      idempotent_replay: false,
      quota_day: day,
      waived_tokens: waived,
      debt_before: outstanding,
      debt_after: after.debt,
      balance_after: after.balance,
    };
  });
}
