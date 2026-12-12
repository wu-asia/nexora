-- Nexora contact form schema (migration 001)
-- Applied once, tracked by PRAGMA user_version = 1.

CREATE TABLE IF NOT EXISTS contact_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  email      TEXT NOT NULL,
  service    TEXT NOT NULL,
  subject    TEXT,
  message    TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'new',
  ip_hash    TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_msg_created ON contact_messages(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_msg_status  ON contact_messages(status);

-- Fixed-window rate limiting. Rows are swept lazily on each check.
CREATE TABLE IF NOT EXISTS rate_limits (
  key        TEXT PRIMARY KEY,
  count      INTEGER NOT NULL,
  window_end TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_window ON rate_limits(window_end);
