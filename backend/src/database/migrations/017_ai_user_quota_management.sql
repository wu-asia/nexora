-- Migration 017 — Owner-managed per-user AI quota controls (Phase 19)
--
-- Additive only on top of migration 016. No existing table or column is
-- altered, no existing row is updated or deleted, and no credential or user
-- content is seeded.
--
-- Design notes:
--   * Actual consumption remains exclusively recorded in ai_usage_events by
--     the Gateway. These two tables NEVER contain consumption records and are
--     never used to fabricate usage events.
--   * ai_user_quota_overrides holds an optional per-user daily allowance that
--     supersedes the global ai_settings defaults. Absence of a row means the
--     global default applies.
--   * ai_user_quota_adjustments is an append-only audit trail of Owner quota
--     changes (before/after values, reason, operator, idempotency key). Each
--     adjustment is applied once inside a transaction; the unique key prevents
--     duplicate submissions from concurrent or retried requests.
--   * Both tables reference users(id) with ON DELETE CASCADE so removing a
--     user removes their quota controls without leaving orphan rows.

CREATE TABLE IF NOT EXISTS ai_user_quota_overrides (
  user_id                 INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  daily_tokens_per_user   INTEGER CHECK (daily_tokens_per_user IS NULL OR daily_tokens_per_user > 0),
  daily_requests_per_user INTEGER CHECK (daily_requests_per_user IS NULL OR daily_requests_per_user > 0),
  updated_by_admin_id     INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  created_at              TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at              TEXT    NOT NULL DEFAULT (datetime('now')),
  CHECK (daily_tokens_per_user IS NOT NULL OR daily_requests_per_user IS NOT NULL)
);

CREATE TABLE IF NOT EXISTS ai_user_quota_adjustments (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id            INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  admin_id           INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  field              TEXT    NOT NULL CHECK (field IN ('daily_tokens_per_user', 'daily_requests_per_user')),
  before_value       INTEGER NOT NULL CHECK (before_value >= 0),
  after_value        INTEGER NOT NULL CHECK (after_value > 0),
  reason             TEXT    NOT NULL,
  idempotency_key    TEXT    NOT NULL UNIQUE,
  created_at         TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_user_quota_adjustments_user_created
  ON ai_user_quota_adjustments(user_id, created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_ai_user_quota_adjustments_admin_created
  ON ai_user_quota_adjustments(admin_id, created_at DESC);
