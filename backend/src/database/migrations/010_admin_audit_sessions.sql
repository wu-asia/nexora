-- Migration 010 — admin login history, auditable identity snapshots and
-- session-management indexes (Owner/Admin Phase 4)
--
-- Extends the existing append-only admin_audit_log instead of replacing it:
--   * actor_snapshot / target_snapshot preserve readable identity even if an
--     administrator row is later hard-deleted (soft delete already kept it);
--   * outcome distinguishes success, failure and revoked operations;
--   * change_summary is a small JSON mirror of the existing detail column,
--     kept separate so clients can render status without parsing free text.
--
-- admin_login_history is a scoped security trail. It records security events
-- (password/code sign-in, failed sign-in, logout, session revocation, password
-- and lifecycle changes) with only a salted IP hash, a truncated User-Agent
-- and non-secret reason codes. Never store passwords, codes, session cookies,
-- CSRF tokens or their hashes here.
--
-- No existing migration is modified and no production data is touched here.

ALTER TABLE admin_audit_log ADD COLUMN actor_snapshot TEXT;
ALTER TABLE admin_audit_log ADD COLUMN target_snapshot TEXT;
ALTER TABLE admin_audit_log ADD COLUMN outcome TEXT NOT NULL DEFAULT 'success'
  CHECK (outcome IN ('success', 'failure', 'revoked'));
ALTER TABLE admin_audit_log ADD COLUMN change_summary TEXT;

-- Backfill readable identity for pre-Phase-4 rows. JSON1 is part of SQLite's
-- standard build used by both supported drivers.
UPDATE admin_audit_log AS l
   SET actor_snapshot = json_object(
         'id', a.id,
         'username', a.username,
         'displayName', a.display_name,
         'email', a.email,
         'role', a.role
       )
  FROM administrators AS a
 WHERE l.admin_id = a.id
   AND l.actor_snapshot IS NULL;

UPDATE admin_audit_log AS l
   SET target_snapshot = json_object(
         'id', a.id,
         'username', a.username,
         'displayName', a.display_name,
         'email', a.email,
         'role', a.role
       )
  FROM administrators AS a
 WHERE l.target_type = 'admin'
   AND l.target_id = CAST(a.id AS TEXT)
   AND l.target_snapshot IS NULL;

CREATE TABLE IF NOT EXISTS admin_login_history (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id       INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  admin_snapshot TEXT    NOT NULL,
  event          TEXT    NOT NULL
                         CHECK (event IN (
                           'login_success', 'login_failure', 'logout',
                           'session_revoked', 'password_changed',
                           'password_reset', 'account_suspended',
                           'account_restored'
                         )),
  method         TEXT    CHECK (method IS NULL OR method IN ('password', 'email_code', 'session', 'system')),
  result         TEXT    NOT NULL CHECK (result IN ('success', 'failure', 'revoked')),
  reason         TEXT,                    -- error code only, never a secret
  email_attempt  TEXT,                    -- normalised address for unknown-account failures
  session_id     TEXT,                    -- stored session id (SHA-256 digest), never a token
  ip_hash        TEXT,                    -- salted hash, never a raw IP
  user_agent     TEXT,                    -- truncated to 300 characters by the writer
  detail         TEXT,                    -- small JSON metadata, never credentials
  created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_admin_login_history_admin_created
  ON admin_login_history(admin_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_login_history_event_created
  ON admin_login_history(event, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_login_history_created
  ON admin_login_history(created_at DESC);

-- Supports owner-wide and per-admin session filtering with status ordering.
CREATE INDEX IF NOT EXISTS idx_admin_sessions_admin_created
  ON admin_sessions(admin_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_last_seen
  ON admin_sessions(last_seen_at DESC);

-- Supports actor/target/outcome filtered audit queries.
CREATE INDEX IF NOT EXISTS idx_audit_action_created
  ON admin_audit_log(action, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_outcome_created
  ON admin_audit_log(outcome, created_at DESC);
