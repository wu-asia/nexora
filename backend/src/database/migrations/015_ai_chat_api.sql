-- Migration 015 — AI Phase 4 user chat API
--
-- Additive only on top of migration 014. No existing column is altered, no
-- existing row is updated or deleted except the one-time backfill of the newly
-- added public_id column (which is NULL until this migration runs), and no
-- provider/model/credential/conversation/message is seeded.
--
-- Design notes:
--   * ai_conversations.public_id is an opaque, unguessable handle returned to
--     clients. Ownership is still enforced in SQL by user_id; the public id
--     only removes trivial enumeration of integer primary keys.
--   * ai_messages.request_id links a stored message to one logical Gateway
--     request (the same id used as the upstream Idempotency-Key), so a pending
--     assistant message can be resolved to completed/failed deterministically.
--   * ai_chat_quota_reservations is an atomic per-request ledger. The daily
--     request quota check and the reservation INSERT happen in ONE SQLite
--     transaction, so concurrent requests cannot all pass the same count.
ALTER TABLE ai_conversations ADD COLUMN public_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_conversations_public_id
  ON ai_conversations(public_id) WHERE public_id IS NOT NULL;

UPDATE ai_conversations
   SET public_id = 'cnv_' || lower(hex(randomblob(12)))
 WHERE public_id IS NULL;

ALTER TABLE ai_messages ADD COLUMN request_id TEXT;

CREATE INDEX IF NOT EXISTS idx_ai_messages_request_id
  ON ai_messages(request_id);

CREATE TABLE IF NOT EXISTS ai_chat_quota_reservations (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id      TEXT    NOT NULL UNIQUE,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  conversation_id INTEGER REFERENCES ai_conversations(id) ON DELETE SET NULL,
  quota_day       TEXT    NOT NULL,          -- UTC 'YYYY-MM-DD'
  status          TEXT    NOT NULL DEFAULT 'reserved'
                          CHECK (status IN ('reserved', 'committed', 'failed', 'released')),
  release_reason TEXT,
  created_at      TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at      TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ai_chat_reservations_user_day
  ON ai_chat_quota_reservations(user_id, quota_day, status);
CREATE INDEX IF NOT EXISTS idx_ai_chat_reservations_day_status
  ON ai_chat_quota_reservations(quota_day, status);

INSERT OR IGNORE INTO ai_settings (key, value, value_type, description) VALUES
  ('daily_requests_global', '1000', 'integer', 'Global cap on AI chat requests per UTC day.');
