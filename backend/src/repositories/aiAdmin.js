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
