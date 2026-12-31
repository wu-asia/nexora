-- Migration 012 — AI module foundation (Nexora AI Phase 1)
--
-- Additive only: nine AI tables plus five owner-only permission catalogue
-- entries. No existing table is altered, no existing row is updated or
-- deleted, and no AI provider/model/secret/conversation row is seeded.
--
-- Design notes:
--   * Provider credentials live in ai_provider_secrets as AES-256-GCM
--     ciphertext + IV + authentication tag + key version. Plaintext keys are
--     NEVER stored in this database or in any log.
--   * Conversation content (ai_conversations / ai_messages) is separated from
--     operational telemetry (ai_request_logs) and accounting (ai_usage_events).
--     Deleting a conversation removes its messages (explicitly in a
--     transaction, reinforced by ON DELETE CASCADE) while call statistics and
--     usage totals keep their rows with the content link nulled out.
--   * Structured columns are used throughout; no opaque JSON blobs.
--   * All five new permission keys are owner_only = 1 and receive no grants,
--     so ordinary Administrators keep their exact pre-existing baseline.

-- ---------------------------------------------------------------------------
-- Provider definitions (no secrets here)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_providers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT    NOT NULL UNIQUE,          -- stable slug, e.g. 'njfu-ai-hub'
  display_name    TEXT    NOT NULL,
  protocol        TEXT    NOT NULL
                          CHECK (protocol IN ('openai-compatible', 'anthropic-compatible')),
  base_url        TEXT    NOT NULL,
  status          TEXT    NOT NULL DEFAULT 'inactive'
                          CHECK (status IN ('active', 'inactive', 'disabled')),
  health_status   TEXT    NOT NULL DEFAULT 'unknown'
                          CHECK (health_status IN ('unknown', 'healthy', 'degraded', 'unhealthy')),
  priority        INTEGER NOT NULL DEFAULT 100 CHECK (priority >= 0),
  last_checked_at TEXT,
  notes           TEXT,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_providers_status_priority
  ON ai_providers(status, priority, id);

-- ---------------------------------------------------------------------------
-- Provider API keys (encrypted at rest; never returned in plaintext)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_provider_secrets (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id           INTEGER NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
  secret_version        INTEGER NOT NULL DEFAULT 1 CHECK (secret_version >= 1),
  encryption_key_version INTEGER NOT NULL DEFAULT 1 CHECK (encryption_key_version >= 1),
  algorithm             TEXT    NOT NULL DEFAULT 'aes-256-gcm'
                                CHECK (algorithm IN ('aes-256-gcm')),
  ciphertext            TEXT    NOT NULL,          -- base64, AES-256-GCM output
  iv                    TEXT    NOT NULL,          -- base64, 12 random bytes
  auth_tag              TEXT    NOT NULL,          -- base64, 16-byte GCM tag
  key_hint              TEXT,                      -- masked tail only, never the key
  status                TEXT    NOT NULL DEFAULT 'active'
                                CHECK (status IN ('active', 'retired')),
  activated_at          TEXT,
  retired_at            TEXT,
  created_at            TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at            TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (provider_id, secret_version)
);

-- At most one active credential per provider; rotation inserts the next
-- secret_version and retires the previous one in a single transaction.
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_provider_secret_one_active
  ON ai_provider_secrets(provider_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_ai_provider_secret_provider_version
  ON ai_provider_secrets(provider_id, secret_version DESC);

-- ---------------------------------------------------------------------------
-- Models offered by a provider
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_models (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id         INTEGER NOT NULL REFERENCES ai_providers(id) ON DELETE CASCADE,
  model_id            TEXT    NOT NULL,            -- upstream model identifier
  display_name        TEXT    NOT NULL,
  enabled             INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  supports_streaming  INTEGER NOT NULL DEFAULT 0 CHECK (supports_streaming IN (0, 1)),
  context_window      INTEGER CHECK (context_window > 0),
  max_output_tokens   INTEGER CHECK (max_output_tokens > 0),
  input_price_per_million  REAL CHECK (input_price_per_million >= 0),
  output_price_per_million REAL CHECK (output_price_per_million >= 0),
  priority            INTEGER NOT NULL DEFAULT 100 CHECK (priority >= 0),
  last_verified_at    TEXT,
  notes               TEXT,
  created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT    NOT NULL DEFAULT (datetime('now')),
  UNIQUE (provider_id, model_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_models_provider_enabled
  ON ai_models(provider_id, enabled, priority, id);

-- ---------------------------------------------------------------------------
-- Model routing and fallback policy (single primary + single fallback; an
-- ordered multi-step chain can be added in a later migration without breaking
-- this contract)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_routing_policies (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  name                TEXT    NOT NULL UNIQUE,
  primary_model_id    INTEGER NOT NULL REFERENCES ai_models(id) ON DELETE RESTRICT,
  fallback_model_id   INTEGER REFERENCES ai_models(id) ON DELETE SET NULL,
  enabled             INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  max_retries         INTEGER NOT NULL DEFAULT 1 CHECK (max_retries BETWEEN 0 AND 5),
  timeout_ms          INTEGER NOT NULL DEFAULT 30000 CHECK (timeout_ms BETWEEN 1000 AND 120000),
  allow_streaming     INTEGER NOT NULL DEFAULT 0 CHECK (allow_streaming IN (0, 1)),
  description         TEXT,
  created_at          TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at          TEXT    NOT NULL DEFAULT (datetime('now')),
  CHECK (fallback_model_id IS NULL OR fallback_model_id <> primary_model_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_routing_policies_enabled
  ON ai_routing_policies(enabled, id);

-- ---------------------------------------------------------------------------
-- Global non-secret AI switches and quotas (typed scalar values)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_settings (
  key                  TEXT    PRIMARY KEY,
  value                TEXT    NOT NULL,
  value_type           TEXT    NOT NULL CHECK (value_type IN ('string', 'integer', 'boolean')),
  description          TEXT,
  updated_by_admin_id  INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  created_at           TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT    NOT NULL DEFAULT (datetime('now'))
);

INSERT OR IGNORE INTO ai_settings (key, value, value_type, description) VALUES
  ('chat_enabled',            'false',   'boolean', 'Master switch for user-facing AI chat.'),
  ('default_policy',          'default', 'string',  'Name of the active ai_routing_policies row.'),
  ('request_timeout_ms',      '30000',   'integer', 'Provider call timeout in milliseconds.'),
  ('max_output_tokens',       '2048',    'integer', 'Default maximum output tokens per completion.'),
  ('daily_requests_per_user', '20',      'integer', 'Maximum AI completion requests per user per UTC day.'),
  ('daily_tokens_per_user',   '200000',  'integer', 'Maximum total tokens per user per UTC day.');

-- ---------------------------------------------------------------------------
-- User conversations (long-lived content)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_conversations (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title            TEXT    NOT NULL DEFAULT 'New conversation',
  status           TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  model_id         INTEGER REFERENCES ai_models(id) ON DELETE SET NULL,
  policy_id        INTEGER REFERENCES ai_routing_policies(id) ON DELETE SET NULL,
  message_count    INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
  total_tokens     INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  last_message_at  TEXT,
  created_at       TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at       TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_conversations_user_updated
  ON ai_conversations(user_id, updated_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ai_conversations_user_status
  ON ai_conversations(user_id, status, updated_at DESC);

-- ---------------------------------------------------------------------------
-- Provider call telemetry (no conversation content)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_request_logs (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id            INTEGER REFERENCES users(id) ON DELETE SET NULL,
  conversation_id    INTEGER REFERENCES ai_conversations(id) ON DELETE SET NULL,
  provider_id        INTEGER REFERENCES ai_providers(id) ON DELETE SET NULL,
  model_id           INTEGER REFERENCES ai_models(id) ON DELETE SET NULL,
  policy_id          INTEGER REFERENCES ai_routing_policies(id) ON DELETE SET NULL,
  protocol           TEXT    NOT NULL CHECK (protocol IN ('openai-compatible', 'anthropic-compatible')),
  status             TEXT    NOT NULL CHECK (status IN ('success', 'failed', 'timeout', 'cancelled')),
  http_status        INTEGER,
  error_code         TEXT,
  error_category     TEXT    NOT NULL DEFAULT 'none'
                             CHECK (error_category IN ('none', 'validation', 'auth', 'rate_limit',
                                                       'timeout', 'upstream', 'network', 'internal')),
  prompt_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens  INTEGER NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  total_tokens       INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  latency_ms         INTEGER CHECK (latency_ms >= 0),
  attempt            INTEGER NOT NULL DEFAULT 1 CHECK (attempt >= 1),
  is_fallback        INTEGER NOT NULL DEFAULT 0 CHECK (is_fallback IN (0, 1)),
  streaming          INTEGER NOT NULL DEFAULT 0 CHECK (streaming IN (0, 1)),
  ip_hash            TEXT,
  created_at         TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_request_logs_created
  ON ai_request_logs(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ai_request_logs_user_created
  ON ai_request_logs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_request_logs_provider_status
  ON ai_request_logs(provider_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_request_logs_model_created
  ON ai_request_logs(model_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_request_logs_error_category
  ON ai_request_logs(error_category, created_at DESC);

-- ---------------------------------------------------------------------------
-- Message content (long-lived, deleted with its conversation)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_messages (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id    INTEGER NOT NULL REFERENCES ai_conversations(id) ON DELETE CASCADE,
  role               TEXT    NOT NULL CHECK (role IN ('system', 'user', 'assistant', 'tool')),
  content            TEXT    NOT NULL,
  status             TEXT    NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending', 'completed', 'failed', 'cancelled')),
  model_id           INTEGER REFERENCES ai_models(id) ON DELETE SET NULL,
  provider_id        INTEGER REFERENCES ai_providers(id) ON DELETE SET NULL,
  request_log_id     INTEGER REFERENCES ai_request_logs(id) ON DELETE SET NULL,
  prompt_tokens      INTEGER NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens  INTEGER NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  total_tokens       INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  latency_ms         INTEGER CHECK (latency_ms >= 0),
  error_code         TEXT,
  error_category     TEXT    CHECK (error_category IN ('validation', 'auth', 'rate_limit',
                                                       'timeout', 'upstream', 'network', 'internal')),
  created_at         TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at         TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_messages_conversation_id
  ON ai_messages(conversation_id, id);
CREATE INDEX IF NOT EXISTS idx_ai_messages_status
  ON ai_messages(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_messages_request_log
  ON ai_messages(request_log_id);

-- ---------------------------------------------------------------------------
-- Usage and cost ledger (independent of conversation content)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ai_usage_events (
  id                    INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id               INTEGER REFERENCES users(id) ON DELETE SET NULL,
  conversation_id       INTEGER REFERENCES ai_conversations(id) ON DELETE SET NULL,
  message_id            INTEGER REFERENCES ai_messages(id) ON DELETE SET NULL,
  request_log_id        INTEGER REFERENCES ai_request_logs(id) ON DELETE SET NULL,
  provider_id           INTEGER REFERENCES ai_providers(id) ON DELETE SET NULL,
  model_id              INTEGER REFERENCES ai_models(id) ON DELETE SET NULL,
  event_type            TEXT    NOT NULL CHECK (event_type IN ('completion', 'error')),
  quota_day             TEXT    NOT NULL,          -- UTC 'YYYY-MM-DD'
  prompt_tokens         INTEGER NOT NULL DEFAULT 0 CHECK (prompt_tokens >= 0),
  completion_tokens     INTEGER NOT NULL DEFAULT 0 CHECK (completion_tokens >= 0),
  total_tokens          INTEGER NOT NULL DEFAULT 0 CHECK (total_tokens >= 0),
  estimated_cost_micros INTEGER NOT NULL DEFAULT 0 CHECK (estimated_cost_micros >= 0),
  created_at            TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_user_day
  ON ai_usage_events(user_id, quota_day);
CREATE INDEX IF NOT EXISTS idx_ai_usage_day_model
  ON ai_usage_events(quota_day, model_id);
CREATE INDEX IF NOT EXISTS idx_ai_usage_created
  ON ai_usage_events(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ai_usage_request_log
  ON ai_usage_events(request_log_id);

-- ---------------------------------------------------------------------------
-- Owner-only AI permissions (catalogue only; no grants are inserted)
-- ---------------------------------------------------------------------------
INSERT OR IGNORE INTO admin_permissions
  (key, group_name, description, owner_only, created_at)
VALUES
  ('ai.providers.manage', 'ai', 'Configure AI providers and their encrypted API keys.', 1, datetime('now')),
  ('ai.models.manage',    'ai', 'Configure AI models and routing/fallback policies.', 1, datetime('now')),
  ('ai.settings.manage',  'ai', 'Change global AI switches, budgets and limits.', 1, datetime('now')),
  ('ai.logs.view',        'ai', 'View AI provider request logs and error telemetry.', 1, datetime('now')),
  ('ai.usage.view',       'ai', 'View AI token usage, quotas and cost ledgers.', 1, datetime('now'));
