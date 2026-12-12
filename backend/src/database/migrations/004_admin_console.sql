-- Migration 004 — admin console foundation
--
-- Extends the admin scaffolding introduced in 002 with what the console
-- actually needs:
--   * an email-based administrator whitelist (email verification + sessions)
--   * CSRF hashes and explicit revocation on sessions
--   * a dedicated table for admin login codes, deliberately separate from
--     visitor verification codes and from emailProofToken
--   * a single-row, database-backed email policy plus per-address overrides
--
-- Existing rows in administrators, admin_sessions, feedback and
-- email_verification_codes are preserved. Every statement is idempotent; the
-- version guard in database/index.js applies this file exactly once.

-- ---------------------------------------------------------------------------
-- Administrator identity
-- ---------------------------------------------------------------------------
-- `password_hash` stays NOT NULL for backward compatibility with accounts
-- created by the original username/password design. Email-first accounts get
-- a random, unusable hash; login is only possible via a one-time code.
ALTER TABLE administrators ADD COLUMN email TEXT;
ALTER TABLE administrators ADD COLUMN email_verified_at TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_email
  ON administrators(email COLLATE NOCASE)
  WHERE email IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_admin_role ON administrators(role);

-- ---------------------------------------------------------------------------
-- Sessions: CSRF binding + explicit revocation
-- ---------------------------------------------------------------------------
ALTER TABLE admin_sessions ADD COLUMN csrf_hash TEXT;
ALTER TABLE admin_sessions ADD COLUMN revoked_at TEXT;

CREATE INDEX IF NOT EXISTS idx_session_revoked ON admin_sessions(revoked_at);

-- ---------------------------------------------------------------------------
-- Admin login codes
-- ---------------------------------------------------------------------------
-- These are NEVER stored in email_verification_codes: a visitor proof token
-- must not be able to open an admin session, and a visitor code must not be
-- consumed by an admin login. The salted hash uses a distinct domain prefix.
CREATE TABLE IF NOT EXISTS admin_login_codes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  email          TEXT    NOT NULL,              -- normalised administrator address
  code_hash      TEXT    NOT NULL,              -- sha256(ipSalt:admin-login:email:code)
  expires_at     TEXT    NOT NULL,
  attempts       INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  consumed_at    TEXT,
  invalidated_at TEXT,
  ip_hash        TEXT,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_code_live_email
  ON admin_login_codes(email)
  WHERE consumed_at IS NULL AND invalidated_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_admin_code_email_created
  ON admin_login_codes(email, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_code_expires ON admin_login_codes(expires_at);

-- ---------------------------------------------------------------------------
-- Email policy
-- ---------------------------------------------------------------------------
-- One row, id = 1. Defaults are exactly the existing product limits:
-- 3 codes per address per UTC day, 5 minutes between sends, 10 sends per IP
-- per hour, 0 meaning no global daily ceiling, and sending not paused.
CREATE TABLE IF NOT EXISTS email_policy (
  id                  INTEGER PRIMARY KEY CHECK (id = 1),
  daily_limit_per_email INTEGER NOT NULL DEFAULT 3 CHECK (daily_limit_per_email >= 1),
  cooldown_seconds      INTEGER NOT NULL DEFAULT 300 CHECK (cooldown_seconds >= 0),
  ip_send_limit         INTEGER NOT NULL DEFAULT 10 CHECK (ip_send_limit >= 1),
  ip_window_seconds     INTEGER NOT NULL DEFAULT 3600 CHECK (ip_window_seconds >= 60),
  global_daily_limit    INTEGER NOT NULL DEFAULT 0 CHECK (global_daily_limit >= 0),
  paused                INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  updated_at            TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_by            INTEGER REFERENCES administrators(id) ON DELETE SET NULL
);

INSERT OR IGNORE INTO email_policy (id) VALUES (1);

-- Per-address overrides exist so an owner can grant a named administrator a
-- higher (or unlimited when daily_limit IS NULL) allowance without weakening
-- the global default for everyone else. IP throttling is never overridden.
CREATE TABLE IF NOT EXISTS email_policy_overrides (
  email             TEXT PRIMARY KEY COLLATE NOCASE,
  daily_limit       INTEGER CHECK (daily_limit IS NULL OR daily_limit >= 1),
  cooldown_seconds  INTEGER CHECK (cooldown_seconds IS NULL OR cooldown_seconds >= 0),
  note              TEXT,
  updated_at        TEXT NOT NULL DEFAULT (datetime('now')),
  updated_by        INTEGER REFERENCES administrators(id) ON DELETE SET NULL
);
