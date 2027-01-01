/**
 * Data access for the AI Admin API (Phase 2).
 *
 * Reads and writes only the nine AI tables introduced by migration 012 and
 * the additive columns/settings from migration 013. No plaintext API key is
 * ever read out or returned by this module; secret rows are used solely for
 * ciphertext rotation/retirement and masked-hint rendering.
 */

import { getDb, transaction } from "../database/index.js";
import { invalidateAiConfigCache } from "../ai/configCache.js";

const nowSql = () =>
  new Date().toISOString().replace("T", " ").replace(/\.\d{3}Z$/, "").slice(0, 19);

// --- Providers -------------------------------------------------------------

export function listProviders() {
  return getDb()
    .prepare("SELECT * FROM ai_providers ORDER BY id ASC")
    .all();
}

export function findProvider(id) {
  return getDb()
    .prepare("SELECT * FROM ai_providers WHERE id = ?")
    .get(id);
}

export function findProviderByName(name) {
  return getDb()
    .prepare("SELECT * FROM ai_providers WHERE name = ?")
    .get(name);
}

export function insertProvider({
  name,
  display_name,
  provider_type,
  protocol,
  base_url,
  enabled,
  timeout_ms,
  priority = 100,
  notes = null,
}) {
  const result = getDb()
    .prepare(
      `INSERT INTO ai_providers
         (name, display_name, provider_type, protocol, base_url, enabled,
          status, timeout_ms, priority, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      name,
      display_name,
      provider_type,
      protocol,
      base_url,
      enabled ? 1 : 0,
      enabled ? "active" : "inactive",
      timeout_ms,
      priority,
      notes,
      nowSql(),
      nowSql()
    );
  invalidateAiConfigCache();
  return findProvider(Number(result.lastInsertRowid));
}

export function updateProvider(id, patch) {
  const fields = [];
  const values = [];
  const mapping = {
    display_name: "display_name",
    provider_type: "provider_type",
    protocol: "protocol",
    base_url: "base_url",
    enabled: "enabled",
    status: "status",
    health_status: "health_status",
    timeout_ms: "timeout_ms",
    priority: "priority",
    notes: "notes",
    last_checked_at: "last_checked_at",
  };
  for (const [key, column] of Object.entries(mapping)) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      fields.push(`${column} = ?`);
      values.push(patch[key]);
    }
  }
  if (fields.length === 0) return findProvider(id);
  fields.push("updated_at = ?");
  values.push(nowSql(), id);
  getDb().prepare(`UPDATE ai_providers SET ${fields.join(", ")} WHERE id = ?`).run(...values);
  invalidateAiConfigCache();
  return findProvider(id);
}

export function deleteProvider(id) {
  const deleted = getDb().prepare("DELETE FROM ai_providers WHERE id = ?").run(id).changes > 0;
  if (deleted) invalidateAiConfigCache();
  return deleted;
}

export function countProviderModels(providerId) {
  return getDb()
    .prepare("SELECT COUNT(*) AS n FROM ai_models WHERE provider_id = ?")
    .get(providerId).n;
}

// --- Secrets (ciphertext only) ---------------------------------------------

export function activeSecretForProvider(providerId) {
  return getDb()
    .prepare(
      `SELECT * FROM ai_provider_secrets
        WHERE provider_id = ? AND status = 'active'
        ORDER BY secret_version DESC LIMIT 1`
    )
    .get(providerId);
}

export function insertSecret({
  provider_id,
  ciphertext,
  iv,
  auth_tag,
  algorithm,
  key_version,
  key_hint,
}) {
  return transaction(() => {
    const db = getDb();
    const previous = activeSecretForProvider(provider_id);
    const maxRow = db
      .prepare(
        "SELECT COALESCE(MAX(secret_version), 0) AS max_version FROM ai_provider_secrets WHERE provider_id = ?"
      )
      .get(provider_id);
    const nextVersion = (maxRow?.max_version ?? 0) + 1;
    if (previous) {
      db.prepare(
        `UPDATE ai_provider_secrets
            SET status = 'retired', retired_at = ?, updated_at = ?,
                ciphertext = '', iv = '', auth_tag = ''
          WHERE id = ?`
      ).run(nowSql(), nowSql(), previous.id);
    }
    const result = db
      .prepare(
        `INSERT INTO ai_provider_secrets
           (provider_id, secret_version, encryption_key_version, algorithm,
            ciphertext, iv, auth_tag, key_hint, status, activated_at,
            created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)`
      )
      .run(
        provider_id,
        nextVersion,
        key_version,
        algorithm,
        ciphertext,
        iv,
        auth_tag,
        key_hint,
        nowSql(),
        nowSql(),
        nowSql()
      );
    const row = db
      .prepare("SELECT * FROM ai_provider_secrets WHERE id = ?")
      .get(Number(result.lastInsertRowid));
    invalidateAiConfigCache();
    return row;
  });
}

/** Retires the active credential and wipes its ciphertext material. */
export function deleteActiveSecret(providerId) {
  return transaction(() => {
    const db = getDb();
    const active = activeSecretForProvider(providerId);
    if (!active) return null;
    db.prepare(
      `UPDATE ai_provider_secrets
          SET status = 'retired', retired_at = ?, updated_at = ?,
              ciphertext = '', iv = '', auth_tag = '', key_hint = NULL
        WHERE id = ?`
    ).run(nowSql(), nowSql(), active.id);
    invalidateAiConfigCache();
    return active;
  });
}

// --- Models ----------------------------------------------------------------

export function listModels({ providerId = null } = {}) {
  const db = getDb();
  if (providerId != null) {
    return db
      .prepare(
        `SELECT m.*, p.name AS provider_name
           FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id
          WHERE m.provider_id = ?
          ORDER BY m.provider_id, m.priority, m.id`
      )
      .all(providerId);
  }
  return db
    .prepare(
      `SELECT m.*, p.name AS provider_name
         FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id
        ORDER BY m.provider_id, m.priority, m.id`
    )
    .all();
}

export function findModel(id) {
  return getDb()
    .prepare(
      `SELECT m.*, p.name AS provider_name, p.provider_type AS provider_type,
              p.base_url AS provider_base_url, p.enabled AS provider_enabled,
              p.status AS provider_status, p.timeout_ms AS provider_timeout_ms,
              p.protocol AS provider_protocol
         FROM ai_models m JOIN ai_providers p ON p.id = m.provider_id
        WHERE m.id = ?`
    )
    .get(id);
}

export function findModelByProviderAndId(providerId, modelId) {
  return getDb()
    .prepare("SELECT * FROM ai_models WHERE provider_id = ? AND model_id = ?")
    .get(providerId, modelId);
}

export function insertModel({
  provider_id,
  model_id,
  display_name,
  enabled = 0,
  supports_streaming = 0,
  context_window = null,
  max_output_tokens = null,
  input_price_per_million = null,
  output_price_per_million = null,
  priority = 100,
  notes = null,
}) {
  const result = getDb()
    .prepare(
      `INSERT INTO ai_models
         (provider_id, model_id, display_name, enabled, supports_streaming,
          context_window, max_output_tokens, input_price_per_million,
          output_price_per_million, priority, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      provider_id,
      model_id,
      display_name,
      enabled ? 1 : 0,
      supports_streaming ? 1 : 0,
      context_window,
      max_output_tokens,
      input_price_per_million,
      output_price_per_million,
      priority,
      notes,
      nowSql(),
      nowSql()
    );
  invalidateAiConfigCache();
  return findModel(Number(result.lastInsertRowid));
}

export function updateModel(id, patch) {
  const fields = [];
  const values = [];
  const mapping = {
    display_name: "display_name",
    enabled: "enabled",
    supports_streaming: "supports_streaming",
    context_window: "context_window",
    max_output_tokens: "max_output_tokens",
    input_price_per_million: "input_price_per_million",
    output_price_per_million: "output_price_per_million",
    priority: "priority",
    last_verified_at: "last_verified_at",
    notes: "notes",
  };
  for (const [key, column] of Object.entries(mapping)) {
    if (Object.prototype.hasOwnProperty.call(patch, key)) {
      fields.push(`${column} = ?`);
      values.push(patch[key]);
    }
  }
  if (fields.length === 0) return findModel(id);
  fields.push("updated_at = ?");
  values.push(nowSql(), id);
  getDb().prepare(`UPDATE ai_models SET ${fields.join(", ")} WHERE id = ?`).run(...values);
  invalidateAiConfigCache();
  return findModel(id);
}

export function deleteModel(id) {
  const deleted = getDb().prepare("DELETE FROM ai_models WHERE id = ?").run(id).changes > 0;
  if (deleted) invalidateAiConfigCache();
  return deleted;
}

// --- Settings & routing policy ---------------------------------------------

export function getSettingsRows() {
  return getDb().prepare("SELECT * FROM ai_settings ORDER BY key").all();
}

export function getSetting(key) {
  return getDb().prepare("SELECT * FROM ai_settings WHERE key = ?").get(key);
}

export function upsertSetting({ key, value, value_type, updated_by_admin_id = null }) {
  const db = getDb();
  const ts = nowSql();
  db.prepare(
    `INSERT INTO ai_settings (key, value, value_type, updated_by_admin_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET
       value = excluded.value,
       value_type = excluded.value_type,
       updated_by_admin_id = excluded.updated_by_admin_id,
       updated_at = excluded.updated_at`
  ).run(key, String(value), value_type, updated_by_admin_id, ts, ts);
  invalidateAiConfigCache();
}

export function getDefaultPolicy() {
  return getDb()
    .prepare("SELECT * FROM ai_routing_policies WHERE name = 'default'")
    .get();
}

export function deleteDefaultPolicy() {
  const deleted = getDb()
    .prepare("DELETE FROM ai_routing_policies WHERE name = 'default'")
    .run().changes > 0;
  if (deleted) invalidateAiConfigCache();
  return deleted;
}

export function upsertDefaultPolicy({
  primary_model_id,
  fallback_model_id,
  enabled,
  timeout_ms,
  max_retries,
}) {
  const ts = nowSql();
  getDb()
    .prepare(
      `INSERT INTO ai_routing_policies
         (name, primary_model_id, fallback_model_id, enabled, max_retries,
          timeout_ms, allow_streaming, description, created_at, updated_at)
       VALUES ('default', ?, ?, ?, ?, ?, 0, 'Owner-managed default routing policy', ?, ?)
       ON CONFLICT(name) DO UPDATE SET
         primary_model_id = excluded.primary_model_id,
         fallback_model_id = excluded.fallback_model_id,
         enabled = excluded.enabled,
         max_retries = excluded.max_retries,
         timeout_ms = excluded.timeout_ms,
         updated_at = excluded.updated_at`
    )
    .run(
      primary_model_id,
      fallback_model_id,
      enabled ? 1 : 0,
      max_retries,
      timeout_ms,
      ts,
      ts
    );
  invalidateAiConfigCache();
}

// --- Telemetry -------------------------------------------------------------

const LOG_SORT_COLUMNS = new Set(["created_at", "latency_ms", "total_tokens", "id"]);

export function listRequestLogs(filters = {}) {
  const { where, params } = buildLogWhere(filters);
  const sort = LOG_SORT_COLUMNS.has(filters.sort) ? filters.sort : "created_at";
  const order = filters.order === "asc" ? "ASC" : "DESC";
  const limit = Math.min(Math.max(Number(filters.pageSize) || 25, 1), 100);
  const page = Math.max(Number(filters.page) || 1, 1);
  const offset = (page - 1) * limit;

  const rows = getDb()
    .prepare(
      `SELECT l.*, p.name AS provider_name, m.model_id AS model_name
         FROM ai_request_logs l
         LEFT JOIN ai_providers p ON p.id = l.provider_id
         LEFT JOIN ai_models m ON m.id = l.model_id
        ${where}
        ORDER BY l.${sort} ${order}, l.id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  return { rows, page, pageSize: limit, total: countRequestLogs(filters) };
}

function buildLogWhere(filters) {
  const clauses = [];
  const params = [];
  if (filters.from) {
    clauses.push("l.created_at >= ?");
    params.push(filters.from);
  }
  if (filters.to) {
    clauses.push("l.created_at <= ?");
    params.push(filters.to);
  }
  if (filters.status) {
    clauses.push("l.status = ?");
    params.push(filters.status);
  }
  if (filters.errorCategory) {
    clauses.push("l.error_category = ?");
    params.push(filters.errorCategory);
  }
  if (filters.providerId != null) {
    clauses.push("l.provider_id = ?");
    params.push(filters.providerId);
  }
  if (filters.modelId != null) {
    clauses.push("l.model_id = ?");
    params.push(filters.modelId);
  }
  if (filters.userId != null) {
    clauses.push("l.user_id = ?");
    params.push(filters.userId);
  }
  if (filters.streaming !== undefined && filters.streaming !== null) {
    clauses.push("l.streaming = ?");
    params.push(filters.streaming ? 1 : 0);
  }
  if (filters.requestId) {
    clauses.push("l.request_id = ?");
    params.push(filters.requestId);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "", params };
}

export function countRequestLogs(filters = {}) {
  const { where, params } = buildLogWhere(filters);
  return getDb()
    .prepare(`SELECT COUNT(*) AS n FROM ai_request_logs l ${where}`)
    .get(...params).n;
}

export function requestLogAggregates(filters = {}) {
  const { where, params } = buildLogWhere(filters);
  return getDb()
    .prepare(
      `SELECT
         COUNT(*) AS total_requests,
         SUM(CASE WHEN l.status = 'success' THEN 1 ELSE 0 END) AS success_count,
         SUM(CASE WHEN l.status = 'failed' THEN 1 ELSE 0 END) AS failed_count,
         SUM(CASE WHEN l.status = 'timeout' THEN 1 ELSE 0 END) AS timeout_count,
         SUM(CASE WHEN l.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_count,
         SUM(CASE WHEN l.is_fallback = 1 THEN 1 ELSE 0 END) AS fallback_count,
         AVG(l.latency_ms) AS avg_latency_ms,
         SUM(l.prompt_tokens) AS prompt_tokens,
         SUM(l.completion_tokens) AS completion_tokens,
         SUM(l.total_tokens) AS total_tokens
       FROM ai_request_logs l ${where}`
    )
    .get(...params);
}

export function breakdownByModel(filters = {}) {
  const { where, params } = buildLogWhere(filters);
  return getDb()
    .prepare(
      `SELECT l.model_id, m.model_id AS model_name, p.name AS provider_name,
              COUNT(*) AS requests,
              SUM(CASE WHEN l.status = 'success' THEN 1 ELSE 0 END) AS successes,
              SUM(l.total_tokens) AS total_tokens,
              AVG(l.latency_ms) AS avg_latency_ms
         FROM ai_request_logs l
         LEFT JOIN ai_models m ON m.id = l.model_id
         LEFT JOIN ai_providers p ON p.id = l.provider_id
        ${where}
        GROUP BY l.model_id
        ORDER BY requests DESC, l.model_id ASC`
    )
    .all(...params);
}

export function breakdownByErrorCategory(filters = {}) {
  const { where, params } = buildLogWhere(filters);
  return getDb()
    .prepare(
      `SELECT l.error_category, COUNT(*) AS requests
         FROM ai_request_logs l ${where}
        GROUP BY l.error_category
        ORDER BY requests DESC`
    )
    .all(...params);
}

export function usageAggregates(filters = {}) {
  const clauses = [];
  const params = [];
  if (filters.from) {
    clauses.push("u.created_at >= ?");
    params.push(filters.from);
  }
  if (filters.to) {
    clauses.push("u.created_at <= ?");
    params.push(filters.to);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return getDb()
    .prepare(
      `SELECT COUNT(*) AS events,
              COUNT(DISTINCT u.user_id) AS active_users,
              SUM(u.prompt_tokens) AS prompt_tokens,
              SUM(u.completion_tokens) AS completion_tokens,
              SUM(u.total_tokens) AS total_tokens,
              SUM(u.estimated_cost_micros) AS estimated_cost_micros
         FROM ai_usage_events u ${where}`
    )
    .get(...params);
}

export function usageByDay(filters = {}) {
  const clauses = [];
  const params = [];
  if (filters.from) {
    clauses.push("u.created_at >= ?");
    params.push(filters.from);
  }
  if (filters.to) {
    clauses.push("u.created_at <= ?");
    params.push(filters.to);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  return getDb()
    .prepare(
      `SELECT u.quota_day AS day, COUNT(*) AS events,
              SUM(u.total_tokens) AS total_tokens,
              SUM(u.estimated_cost_micros) AS estimated_cost_micros
         FROM ai_usage_events u ${where}
        GROUP BY u.quota_day
        ORDER BY u.quota_day DESC
        LIMIT 31`
    )
    .all(...params);
}

/**
 * Exact P50/P95 latency percentiles from measured request logs only. NULL
 * latencies (e.g. transport timeouts without a measurement) are excluded, so
 * a missing value is never silently rendered as 0 ms.
 */
export function latencyPercentiles(filters = {}) {
  const { where, params } = buildLogWhere(filters);
  const measured = where
    ? `${where} AND l.latency_ms IS NOT NULL`
    : "WHERE l.latency_ms IS NOT NULL";
  const row = getDb()
    .prepare(
      `WITH ranked AS (
         SELECT l.latency_ms AS latency_ms,
                ROW_NUMBER() OVER (ORDER BY l.latency_ms, l.id) AS rn,
                COUNT(*) OVER () AS total
           FROM ai_request_logs l ${measured}
       )
       SELECT MAX(CASE WHEN rn <= CAST(CEIL(total * 0.50) AS INTEGER) THEN latency_ms END) AS p50,
              MAX(CASE WHEN rn <= CAST(CEIL(total * 0.95) AS INTEGER) THEN latency_ms END) AS p95,
              MAX(total) AS measured_count
         FROM ranked`
    )
    .get(...params);
  return {
    p50_latency_ms: row?.p50 ?? null,
    p95_latency_ms: row?.p95 ?? null,
    measured_latency_count: row?.measured_count ?? 0,
  };
}

/** Daily request/trend aggregates from the same source as summary counts. */
export function dailyRequestTrend(filters = {}) {
  const { where, params } = buildLogWhere(filters);
  return getDb()
    .prepare(
      `SELECT substr(l.created_at, 1, 10) AS day,
              COUNT(*) AS requests,
              SUM(CASE WHEN l.status = 'success' THEN 1 ELSE 0 END) AS successes,
              SUM(CASE WHEN l.status != 'success' THEN 1 ELSE 0 END) AS failures,
              SUM(CASE WHEN l.status = 'timeout' THEN 1 ELSE 0 END) AS timeouts,
              SUM(CASE WHEN l.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
              SUM(CASE WHEN l.streaming = 1 THEN 1 ELSE 0 END) AS streaming_requests,
              AVG(l.latency_ms) AS avg_latency_ms,
              SUM(l.prompt_tokens) AS prompt_tokens,
              SUM(l.completion_tokens) AS completion_tokens,
              SUM(l.total_tokens) AS total_tokens
         FROM ai_request_logs l ${where}
        GROUP BY substr(l.created_at, 1, 10)
        ORDER BY day ASC
        LIMIT 366`
    )
    .all(...params)
    .map((row) => ({
      ...row,
      success_rate: row.requests
        ? Number(((row.successes / row.requests) * 100).toFixed(2))
        : 0,
      avg_latency_ms:
        row.avg_latency_ms == null ? null : Math.round(row.avg_latency_ms),
    }));
}

/** Stable anomaly taxonomy derived from ai_request_logs (no content, no stacks). */
export function anomalyBreakdown(filters = {}) {
  const { where, params } = buildLogWhere(filters);
  const rows = getDb()
    .prepare(
      `SELECT l.error_category, l.error_code, l.status, COUNT(*) AS count
         FROM ai_request_logs l ${where}
        GROUP BY l.error_category, l.error_code, l.status
        ORDER BY count DESC, l.error_category ASC`
    )
    .all(...params);
  const buckets = new Map();
  for (const row of rows) {
    const key = anomalyKey(row);
    const current = buckets.get(key.key) || {
      key: key.key,
      label: key.label,
      recoverable: key.recoverable,
      provider_fault: key.provider_fault,
      count: 0,
    };
    current.count += row.count;
    buckets.set(key.key, current);
  }
  return [...buckets.values()].sort((a, b) => b.count - a.count);
}

function anomalyKey(row) {
  if (row.status === "cancelled") {
    return { key: "user_cancelled", label: "User cancelled", recoverable: false, provider_fault: false };
  }
  const code = String(row.error_code ?? "").toUpperCase();
  if (code === "AI_REQUEST_TIMEOUT" || row.error_category === "timeout") {
    return { key: "provider_timeout", label: "Provider timeout", recoverable: true, provider_fault: true };
  }
  if (row.error_category === "network" || code === "AI_PROVIDER_UNAVAILABLE") {
    return { key: "network_failure", label: "Network / connection failure", recoverable: true, provider_fault: true };
  }
  if (row.error_category === "auth" || code === "AI_PROVIDER_AUTH_ERROR") {
    return { key: "auth_failure", label: "Provider authentication failure", recoverable: false, provider_fault: true };
  }
  if (code === "AI_QUOTA_EXCEEDED") {
    return { key: "no_quota", label: "No available quota", recoverable: false, provider_fault: false };
  }
  if (row.error_category === "rate_limit" || code === "AI_RATE_LIMITED") {
    return { key: "rate_limit", label: "Provider rate limit", recoverable: true, provider_fault: true };
  }
  if (code === "SSE_INTERRUPTED" || code === "AI_SSE_INTERRUPTED") {
    return { key: "sse_interrupt", label: "SSE connection interrupted", recoverable: true, provider_fault: true };
  }
  if (code === "RECOVERY_FAILED" || code === "AI_RECOVERY_FAILED") {
    return { key: "recovery_failure", label: "Request recovery failed", recoverable: false, provider_fault: false };
  }
  if (row.status === "success") {
    return { key: "normal_completion", label: "Normal completion", recoverable: false, provider_fault: false };
  }
  if (row.error_category === "validation" || code === "AI_INVALID_REQUEST") {
    return { key: "validation", label: "Invalid request", recoverable: false, provider_fault: false };
  }
  return { key: "internal_error", label: "Internal service error", recoverable: false, provider_fault: false };
}

/** Per-provider runtime health derived from existing telemetry; zero API calls. */
export function providerRuntimeStats(from) {
  const stats = getDb()
    .prepare(
      `SELECT l.provider_id,
              COUNT(*) AS requests,
              SUM(CASE WHEN l.status = 'success' THEN 1 ELSE 0 END) AS successes,
              SUM(CASE WHEN l.status != 'success' THEN 1 ELSE 0 END) AS failures,
              AVG(l.latency_ms) AS avg_latency_ms,
              MAX(CASE WHEN l.status = 'success' THEN l.created_at END) AS last_success_at,
              MAX(CASE WHEN l.status != 'success' THEN l.created_at END) AS last_failure_at
         FROM ai_request_logs l
        WHERE l.created_at >= ?
        GROUP BY l.provider_id`
    )
    .all(from);
  const lastErrors = getDb()
    .prepare(
      `SELECT provider_id, error_category, error_code, created_at
         FROM ai_request_logs
        WHERE created_at >= ? AND status != 'success' AND provider_id IS NOT NULL
        ORDER BY id DESC`
    )
    .all(from);
  const lastErrorByProvider = new Map();
  for (const row of lastErrors) {
    if (!lastErrorByProvider.has(row.provider_id)) {
      lastErrorByProvider.set(row.provider_id, row);
    }
  }
  return { stats, lastErrorByProvider };
}

/** Per-user usage overview; never selects conversation or message bodies. */
export function listAiUsageUsers(filters = {}) {
  const clauses = [];
  const params = [];
  if (filters.from) {
    clauses.push("u.created_at >= ?");
    params.push(filters.from);
  }
  if (filters.to) {
    clauses.push("u.created_at <= ?");
    params.push(filters.to);
  }
  if (filters.userId != null) {
    clauses.push("u.user_id = ?");
    params.push(filters.userId);
  }
  const where = clauses.length ? `WHERE ${clauses.join(" AND ")}` : "";
  const usage = getDb()
    .prepare(
      `SELECT u.user_id,
              COUNT(*) AS events,
              SUM(u.prompt_tokens) AS prompt_tokens,
              SUM(u.completion_tokens) AS completion_tokens,
              SUM(u.total_tokens) AS total_tokens,
              SUM(u.estimated_cost_micros) AS estimated_cost_micros,
              MAX(u.created_at) AS last_usage_at
         FROM ai_usage_events u ${where}
        GROUP BY u.user_id
        ORDER BY total_tokens DESC, u.user_id ASC
        LIMIT 200`
    )
    .all(...params);
  const requests = getDb()
    .prepare(
      `SELECT l.user_id,
              COUNT(*) AS requests,
              SUM(CASE WHEN l.status = 'success' THEN 1 ELSE 0 END) AS successes,
              SUM(CASE WHEN l.status != 'success' THEN 1 ELSE 0 END) AS failures
         FROM ai_request_logs l
        WHERE l.user_id IS NOT NULL
        GROUP BY l.user_id`
    )
    .all();
  const requestByUser = new Map(requests.map((r) => [r.user_id, r]));
  const overrides = getDb()
    .prepare("SELECT * FROM ai_user_quota_overrides")
    .all();
  const overrideByUser = new Map(overrides.map((o) => [o.user_id, o]));
  return usage.map((row) => ({
    user_id: row.user_id,
    period_events: row.events,
    period_prompt_tokens: row.prompt_tokens ?? 0,
    period_completion_tokens: row.completion_tokens ?? 0,
    period_total_tokens: row.total_tokens ?? 0,
    period_estimated_cost_micros: row.estimated_cost_micros ?? 0,
    cumulative_requests: requestByUser.get(row.user_id)?.requests ?? 0,
    cumulative_successes: requestByUser.get(row.user_id)?.successes ?? 0,
    cumulative_failures: requestByUser.get(row.user_id)?.failures ?? 0,
    last_usage_at: row.last_usage_at,
    override: overrideByUser.get(row.user_id) ?? null,
  }));
}

export function getUserDailyUsage(userId, quotaDay) {
  return getDb()
    .prepare(
      `SELECT COUNT(*) AS requests, COALESCE(SUM(total_tokens), 0) AS tokens
         FROM ai_usage_events
        WHERE user_id = ? AND quota_day = ?`
    )
    .get(userId, quotaDay);
}

export function getUserRecentRequestLogs(userId, limit = 50) {
  return getDb()
    .prepare(
      `SELECT l.id, l.request_id, l.status, l.error_category, l.error_code,
              l.prompt_tokens, l.completion_tokens, l.total_tokens,
              l.latency_ms, l.streaming, l.created_at,
              p.name AS provider_name, m.model_id AS model_name
         FROM ai_request_logs l
         LEFT JOIN ai_providers p ON p.id = l.provider_id
         LEFT JOIN ai_models m ON m.id = l.model_id
        WHERE l.user_id = ?
        ORDER BY l.id DESC
        LIMIT ?`
    )
    .all(userId, limit)
    .map((row) => ({
      ...row,
      error_summary:
        row.status === "success"
          ? null
          : [row.error_code, row.error_category].filter(Boolean).join(" / ") || row.status,
    }));
}

export function getUserCumulativeUsage(userId) {
  return getDb()
    .prepare(
      `SELECT COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
              COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
              COALESCE(SUM(total_tokens), 0) AS total_tokens,
              COALESCE(SUM(estimated_cost_micros), 0) AS estimated_cost_micros,
              COUNT(*) AS events
         FROM ai_usage_events
        WHERE user_id = ?`
    )
    .get(userId);
}

export function getUserUsageEvents(userId, from, to) {
  const clauses = ["u.user_id = ?"];
  const params = [userId];
  if (from) {
    clauses.push("u.created_at >= ?");
    params.push(from);
  }
  if (to) {
    clauses.push("u.created_at <= ?");
    params.push(to);
  }
  return getDb()
    .prepare(
      `SELECT u.id, u.quota_day, u.event_type, u.prompt_tokens,
              u.completion_tokens, u.total_tokens,
              u.estimated_cost_micros, u.request_id, u.created_at
         FROM ai_usage_events u
        WHERE ${clauses.join(" AND ")}
        ORDER BY u.id DESC
        LIMIT 100`
    )
    .all(...params);
}

export function getUserQuotaOverride(userId) {
  return getDb()
    .prepare("SELECT * FROM ai_user_quota_overrides WHERE user_id = ?")
    .get(userId) ?? null;
}

export function getUserQuotaAdjustments(userId) {
  return getDb()
    .prepare(
      `SELECT a.*, adm.username AS admin_username, adm.display_name AS admin_display_name
         FROM ai_user_quota_adjustments a
         LEFT JOIN administrators adm ON adm.id = a.admin_id
        WHERE a.user_id = ?
        ORDER BY a.id DESC
        LIMIT 100`
    )
    .all(userId);
}

export function findQuotaAdjustmentByIdempotencyKey(key) {
  return getDb()
    .prepare("SELECT * FROM ai_user_quota_adjustments WHERE idempotency_key = ?")
    .get(key) ?? null;
}

/**
 * Applies one Owner quota change atomically: writes the override row and an
 * append-only adjustment record in a single transaction. Usage events are
 * never inserted, updated or deleted here.
 */
export function applyUserQuotaAdjustment({
  userId,
  adminId,
  field,
  beforeValue,
  afterValue,
  reason,
  idempotencyKey,
}) {
  return transaction(() => {
    const existing = getUserQuotaOverride(userId);
    const patch = {
      ...(existing ?? {}),
      [field]: afterValue,
    };
    const ts = nowSql();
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
      .run(
        userId,
        patch.daily_tokens_per_user ?? null,
        patch.daily_requests_per_user ?? null,
        adminId ?? null,
        ts,
        ts
      );
    const result = getDb()
      .prepare(
        `INSERT INTO ai_user_quota_adjustments
           (user_id, admin_id, field, before_value, after_value, reason,
            idempotency_key, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        userId,
        adminId ?? null,
        field,
        beforeValue,
        afterValue,
        reason,
        idempotencyKey,
        ts
      );
    return {
      adjustmentId: Number(result.lastInsertRowid),
      override: getUserQuotaOverride(userId),
    };
  });
}
