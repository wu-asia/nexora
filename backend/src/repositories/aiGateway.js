/**
 * Gateway telemetry and usage-ledger persistence (Phase 3).
 *
 * One ai_request_logs row is written per upstream attempt; at most one
 * ai_usage_events row is written per logical request_id (enforced by the
 * unique partial index from migration 014) so retries/failover can never
 * double-charge the user's quota or cost ledger.
 */

import { getDb, transaction } from "../database/index.js";

const nowSql = () =>
  new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "").slice(0, 19);

export function insertRequestLog(entry) {
  return getDb()
    .prepare(
      `INSERT INTO ai_request_logs
         (request_id, user_id, conversation_id, provider_id, model_id, policy_id,
          protocol, status, http_status, error_code, error_category,
          prompt_tokens, completion_tokens, total_tokens, latency_ms,
          attempt, is_fallback, streaming, ip_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      entry.request_id ?? null,
      entry.user_id ?? null,
      entry.conversation_id ?? null,
      entry.provider_id ?? null,
      entry.model_id ?? null,
      entry.policy_id ?? null,
      entry.protocol ?? "openai-compatible",
      entry.status ?? "failed",
      entry.http_status ?? null,
      entry.error_code ?? null,
      entry.error_category ?? "none",
      entry.prompt_tokens ?? 0,
      entry.completion_tokens ?? 0,
      entry.total_tokens ?? 0,
      entry.latency_ms ?? null,
      entry.attempt ?? 1,
      entry.is_fallback ? 1 : 0,
      entry.streaming ? 1 : 0,
      entry.ip_hash ?? null,
      nowSql()
    );
}

/**
 * Owner-set per-user daily allowance supersedes the global ai_settings
 * defaults. Read live on every completion so a quota change takes effect on
 * the next request without a restart. Actual consumption is still counted
 * exclusively from ai_usage_events.
 */
export function effectiveUserDailyQuota(userId, settings) {
  if (userId == null) {
    return {
      daily_requests_per_user: settings.daily_requests_per_user,
      daily_tokens_per_user: settings.daily_tokens_per_user,
    };
  }
  const policy = getDb()
    .prepare(
      `SELECT mode, daily_requests_limit, daily_tokens_limit
         FROM ai_user_quota_policies
        WHERE user_id = ?`
    )
    .get(userId);
  if (policy) {
    if (policy.mode === "unlimited") {
      return {
        daily_requests_per_user: Number.MAX_SAFE_INTEGER,
        daily_tokens_per_user: Number.MAX_SAFE_INTEGER,
      };
    }
    if (policy.mode === "disabled") {
      return { daily_requests_per_user: 0, daily_tokens_per_user: 0 };
    }
    if (policy.mode === "custom") {
      return {
        daily_requests_per_user:
          policy.daily_requests_limit ?? settings.daily_requests_per_user,
        daily_tokens_per_user: policy.daily_tokens_limit ?? settings.daily_tokens_per_user,
      };
    }
  }
  // Pre-migration compatibility: read the legacy override table directly.
  const override = getDb()
    .prepare(
      `SELECT daily_requests_per_user, daily_tokens_per_user
         FROM ai_user_quota_overrides
        WHERE user_id = ?`
    )
    .get(userId);
  return {
    daily_requests_per_user:
      override?.daily_requests_per_user ?? settings.daily_requests_per_user,
    daily_tokens_per_user:
      override?.daily_tokens_per_user ?? settings.daily_tokens_per_user,
  };
}

export function countUserUsageToday(userId, quotaDay) {
  if (userId == null) return { requests: 0, tokens: 0 };
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS tokens
         FROM ai_usage_events
        WHERE user_id = ? AND quota_day = ?`
    )
    .get(userId, quotaDay);
  return { requests: row.requests, tokens: row.tokens };
}

/** INSERT OR IGNORE + unique partial index = at most one charge per request_id. */
export function insertUsageEvent(entry) {
  const result = getDb()
    .prepare(
      `INSERT OR IGNORE INTO ai_usage_events
         (request_id, user_id, conversation_id, message_id, request_log_id,
          provider_id, model_id, event_type, quota_day, prompt_tokens,
          completion_tokens, total_tokens, estimated_cost_micros, usage_source, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      entry.request_id ?? null,
      entry.user_id ?? null,
      entry.conversation_id ?? null,
      entry.message_id ?? null,
      entry.request_log_id ?? null,
      entry.provider_id ?? null,
      entry.model_id ?? null,
      entry.event_type ?? "completion",
      entry.quota_day,
      entry.prompt_tokens ?? 0,
      entry.completion_tokens ?? 0,
      entry.total_tokens ?? 0,
      entry.estimated_cost_micros ?? 0,
      entry.usage_source ?? null,
      nowSql()
    );
  return result.changes > 0;
}

export function estimateCostMicros(model, usage) {
  if (!model) return 0;
  const promptPrice = Number(model.input_price_per_million ?? 0);
  const completionPrice = Number(model.output_price_per_million ?? 0);
  if (!Number.isFinite(promptPrice) || !Number.isFinite(completionPrice)) return 0;
  return Math.max(
    0,
    Math.round(
      (usage.prompt_tokens ?? 0) * promptPrice +
        (usage.completion_tokens ?? 0) * completionPrice
    )
  );
}

export function recordGatewayOutcome({
  requestId,
  userId,
  conversationId,
  attempts,
  outcome,
  error,
  quotaDay = null,
  usage: usageOverride = null,
  usageSource: usageSourceOverride = null,
}) {
  return transaction(() => {
    let lastLogId = null;
    for (const attempt of attempts) {
      const info = insertRequestLog({
        ...attempt,
        request_id: requestId,
        user_id: userId ?? null,
        conversation_id: conversationId ?? null,
      });
      if (attempt.attempt === attempts.length) lastLogId = Number(info.lastInsertRowid);
    }
    // The quota day is the request's start day, supplied by the caller, so a
    // request that completes after midnight is still settled to its own day.
    const day = quotaDay || new Date().toISOString().slice(0, 10);
    const model = outcome?.model ?? null;
    const usage = outcome?.usage ??
      usageOverride ?? { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 };
    const usageSource = outcome?.usage_source ?? usageSourceOverride ?? null;
    return insertUsageEvent({
      request_id: requestId,
      user_id: userId ?? null,
      conversation_id: conversationId ?? null,
      request_log_id: lastLogId,
      provider_id: model?.provider_id ?? null,
      model_id: model?.id ?? null,
      event_type: outcome ? "completion" : "error",
      quota_day: day,
      prompt_tokens: usage.prompt_tokens,
      completion_tokens: usage.completion_tokens,
      total_tokens: usage.total_tokens,
      estimated_cost_micros: outcome ? estimateCostMicros(model, usage) : 0,
      usage_source: usageSource,
      error_code: error?.code ?? null,
    });
  });
}

/**
 * Upgrades a previously recorded zero-token error usage event with an
 * estimated partial consumption (interpreted cancelled/truncated streams).
 * Only touches rows that still carry zero tokens, so it is idempotent.
 */
export function upgradeEstimatedUsage({ requestId, usage, usageSource }) {
  if (!requestId || !usage || !(usage.total_tokens > 0)) return false;
  const result = getDb()
    .prepare(
      `UPDATE ai_usage_events
          SET prompt_tokens = ?, completion_tokens = ?, total_tokens = ?, usage_source = ?
        WHERE request_id = ? AND total_tokens = 0`
    )
    .run(
      usage.prompt_tokens ?? 0,
      usage.completion_tokens ?? 0,
      usage.total_tokens ?? 0,
      usageSource ?? "estimated_partial",
      requestId
    );
  return result.changes > 0;
}
