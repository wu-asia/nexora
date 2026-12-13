-- Migration 003 — email verification
--
-- Adds the storage for email verification codes:
--   email_verification_codes  one row per issued code (hash only, never the code)
--   email_send_log            append-only send ledger: daily quota + cooldown
--
-- Timestamps follow migrations 001/002: TEXT in ISO-8601 UTC
-- ('YYYY-MM-DD HH:MM:SS'), so string comparison and date() behave the same
-- way as in every other table.
--
-- Design notes that matter:
--
--   * code_hash is salted, not a bare SHA-256. A 6-digit code has only 10^6
--     possible values — an unsalted digest is reversible with a trivial
--     lookup table. The salt is IP_SALT, held in the environment, so a stolen
--     database alone does not reveal live codes.
--
--   * A partial unique index allows exactly ONE active code per address.
--     "Requesting a new code invalidates the old one" is therefore enforced by
--     SQLite, not by application logic that could race with itself.
--
--   * email_send_log is separate from the rate_limits table on purpose.
--     rate_limits uses relative fixed windows; the daily quota is a UTC
--     calendar day, and it must survive an attacker changing IP. Counting rows
--     in this table gives an exact, auditable answer.
--
--   * quota_day stores the UTC date as 'YYYY-MM-DD' so the daily query is a
--     plain equality on an indexed column instead of a function call that
--     would defeat the index.

-- ---------------------------------------------------------------------------
-- Verification codes
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS email_verification_codes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  email          TEXT    NOT NULL,              -- normalised: trimmed, lower-case
  code_hash      TEXT    NOT NULL,              -- sha256(salt:email:code)
  purpose        TEXT    NOT NULL DEFAULT 'verify'
                         CHECK (purpose IN ('verify')),
  expires_at     TEXT    NOT NULL,
  attempts       INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  -- Set when the code has been used successfully. A consumed code never
  -- verifies again, and cannot be re-consumed by a concurrent request.
  consumed_at    TEXT,
  -- Set when the code is voided: superseded by a newer code, or burned after
  -- too many wrong attempts. Kept rather than deleted so the audit trail
  -- survives.
  invalidated_at TEXT,
  ip_hash        TEXT,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- At most one live code per address. Both "consumed" and "invalidated" remove
-- a row from this index, which is what makes supersede-safe even under a race:
-- two simultaneous requests cannot both insert an active row.
CREATE UNIQUE INDEX IF NOT EXISTS idx_vcode_live_email
  ON email_verification_codes(email)
  WHERE consumed_at IS NULL AND invalidated_at IS NULL;

-- Lookup path for verification: newest live code for an address.
CREATE INDEX IF NOT EXISTS idx_vcode_email_created
  ON email_verification_codes(email, created_at DESC);

-- Sweep path for expired rows.
CREATE INDEX IF NOT EXISTS idx_vcode_expires
  ON email_verification_codes(expires_at);

-- ---------------------------------------------------------------------------
-- Send ledger
-- ---------------------------------------------------------------------------
-- One row per send attempt that reached the provider, successful or not.
-- Failed attempts are recorded too, so "the provider is down" cannot be used
-- as a way to retry without limit.
CREATE TABLE IF NOT EXISTS email_send_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  email      TEXT    NOT NULL,
  quota_day  TEXT    NOT NULL,                  -- UTC 'YYYY-MM-DD'
  outcome    TEXT    NOT NULL
                     CHECK (outcome IN ('sent', 'failed')),
  reason     TEXT,                              -- provider/transport reason, never a code
  ip_hash    TEXT,
  created_at TEXT    NOT NULL DEFAULT (datetime('now'))
);

-- Daily quota count: WHERE email = ? AND quota_day = ? hits this index.
CREATE INDEX IF NOT EXISTS idx_sendlog_email_day
  ON email_send_log(email, quota_day);

-- Cooldown lookup: the most recent send for an address.
CREATE INDEX IF NOT EXISTS idx_sendlog_email_created
  ON email_send_log(email, created_at DESC);
