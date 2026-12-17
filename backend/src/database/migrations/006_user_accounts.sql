-- Migration 006 — registered user accounts
--
-- Additive only: four new tables plus two nullable columns on feedback.
-- Existing guest ticket rows keep user_id NULL and remain reachable through
-- the credential-pair (reference + access token) lookup unchanged.
--
-- Design notes:
--   * users.email is stored normalised (trimmed, lower-cased) and carries a
--     case-insensitive unique index, so uniqueness is enforced by SQLite.
--   * user_email_codes is separate from email_verification_codes because that
--     table's CHECK only allows purpose='verify' and its live-code index is
--     per email without a purpose column: sharing it would let a registration
--     code invalidate a visitor's verification code.
--   * user_email_send_log is a separate quota ledger so registration and
--     password-reset mail do not consume the visitor verification allowance.
--   * user_sessions mirrors admin_sessions: the primary key is the SHA-256 of
--     the cookie token, never the token itself.

-- ---------------------------------------------------------------------------
-- Users
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  email              TEXT    NOT NULL,              -- normalised: trimmed, lower-case
  email_verified_at  TEXT,                          -- NULL until the emailed code is verified
  password_hash      TEXT    NOT NULL,              -- scrypt$N$r$p$salt$key
  display_name       TEXT,
  status             TEXT    NOT NULL DEFAULT 'active'
                             CHECK (status IN ('active', 'suspended')),
  failed_login_count INTEGER NOT NULL DEFAULT 0 CHECK (failed_login_count >= 0),
  locked_until       TEXT,
  created_at         TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at         TEXT    NOT NULL DEFAULT (datetime('now')),
  last_login_at      TEXT
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_email_nocase
  ON users(email COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS idx_users_status ON users(status);

-- ---------------------------------------------------------------------------
-- User sessions
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_sessions (
  id             TEXT    PRIMARY KEY,               -- sha256(cookie token)
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  expires_at     TEXT    NOT NULL,                  -- idle expiry, extended on use
  max_expires_at TEXT    NOT NULL,                  -- absolute cap
  last_seen_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  csrf_hash      TEXT,                              -- sha256(csrf token)
  revoked_at     TEXT,
  ip_hash        TEXT,
  user_agent     TEXT
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_expires ON user_sessions(expires_at);

-- ---------------------------------------------------------------------------
-- User email codes (registration + password reset)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_email_codes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  email          TEXT    NOT NULL,
  purpose        TEXT    NOT NULL CHECK (purpose IN ('register', 'reset')),
  code_hash      TEXT    NOT NULL,                  -- sha256(ipSalt:user-<purpose>:email:code)
  expires_at     TEXT    NOT NULL,
  attempts       INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  consumed_at    TEXT,
  invalidated_at TEXT,
  ip_hash        TEXT,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- One live code per address per purpose; register and reset never void each other.
CREATE UNIQUE INDEX IF NOT EXISTS idx_user_code_live
  ON user_email_codes(email, purpose)
  WHERE consumed_at IS NULL AND invalidated_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_user_code_email_created
  ON user_email_codes(email, purpose, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_code_expires ON user_email_codes(expires_at);

-- ---------------------------------------------------------------------------
-- User email send ledger (daily quota + cooldown)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_email_send_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT    NOT NULL,
  purpose    TEXT    NOT NULL CHECK (purpose IN ('register', 'reset')),
  quota_day  TEXT    NOT NULL,                      -- UTC 'YYYY-MM-DD'
  outcome    TEXT    NOT NULL CHECK (outcome IN ('sent', 'failed', 'skipped')),
  reason     TEXT,
  ip_hash    TEXT,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_user_sendlog_email_day
  ON user_email_send_log(email, purpose, quota_day);
CREATE INDEX IF NOT EXISTS idx_user_sendlog_email_created
  ON user_email_send_log(email, purpose, created_at DESC);

-- ---------------------------------------------------------------------------
-- User security events (no secrets, no codes, no session tokens)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS user_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  email      TEXT,
  action     TEXT    NOT NULL,
  detail     TEXT,                                  -- small JSON
  ip_hash    TEXT,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_user_events_user ON user_events(user_id, id DESC);

-- ---------------------------------------------------------------------------
-- Ticket ownership
-- ---------------------------------------------------------------------------
-- Nullable so every pre-existing guest ticket is untouched. ON DELETE SET NULL
-- keeps the ticket history if an account is ever removed, falling back to the
-- guest credential path.
ALTER TABLE feedback ADD COLUMN user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE feedback ADD COLUMN claimed_at TEXT;

CREATE INDEX IF NOT EXISTS idx_feedback_user
  ON feedback(user_id, created_at DESC);
