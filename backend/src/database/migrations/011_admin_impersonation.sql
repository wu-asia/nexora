-- Migration 011 — secure, auditable Owner -> Admin impersonation
-- (Owner/Admin Phase 5)
--
-- Impersonation uses its OWN short-lived session table and its OWN cookie. It
-- never reuses, modifies or forges an ordinary administrator login session:
-- the Owner's real session cookie stays valid and untouched, so ending an
-- impersonation simply clears the impersonation cookie and returns the browser
-- to the Owner's own console.
--
-- Only digests of the impersonation token and its CSRF token are stored.
-- Passwords, password hashes, verification codes, session cookies and CSRF
-- values are never written here or to the audit table.
--
-- Concurrency policy: ONE active impersonation per Owner, enforced by a
-- partial unique index so no application race can create a second one.
--
-- No existing migration is changed and no production data is touched here.

CREATE TABLE IF NOT EXISTS admin_impersonations (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_admin_id    INTEGER NOT NULL REFERENCES administrators(id) ON DELETE RESTRICT,
  target_admin_id   INTEGER NOT NULL REFERENCES administrators(id) ON DELETE RESTRICT,
  owner_session_id  TEXT    NOT NULL,   -- digest of the Owner session that authorised the start
  token_hash        TEXT    NOT NULL UNIQUE,  -- SHA-256 of the impersonation cookie token
  csrf_hash         TEXT    NOT NULL,         -- SHA-256 of the impersonation CSRF token
  reason            TEXT    NOT NULL,
  read_only         INTEGER NOT NULL DEFAULT 0 CHECK (read_only IN (0, 1)),
  started_at        TEXT    NOT NULL DEFAULT (datetime('now')),
  expires_at        TEXT    NOT NULL,
  ended_at          TEXT,
  end_reason        TEXT,
  voluntary_end     INTEGER NOT NULL DEFAULT 0 CHECK (voluntary_end IN (0, 1)),
  ended_by_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  ip_hash           TEXT,
  user_agent        TEXT,
  owner_snapshot    TEXT    NOT NULL,   -- readable identity, survives hard deletion
  target_snapshot   TEXT    NOT NULL,
  CHECK (owner_admin_id <> target_admin_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_imp_one_active_per_owner
  ON admin_impersonations(owner_admin_id) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_imp_token
  ON admin_impersonations(token_hash);
CREATE INDEX IF NOT EXISTS idx_imp_owner_started
  ON admin_impersonations(owner_admin_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_imp_target_started
  ON admin_impersonations(target_admin_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_imp_active_expiry
  ON admin_impersonations(expires_at) WHERE ended_at IS NULL;

-- Audit rows gained during impersonation keep the REAL actor (Owner) in
-- admin_id / actor_snapshot and record the effective target separately.
ALTER TABLE admin_audit_log ADD COLUMN impersonation_id INTEGER;
ALTER TABLE admin_audit_log ADD COLUMN effective_admin_id INTEGER;
ALTER TABLE admin_audit_log ADD COLUMN effective_admin_snapshot TEXT;
ALTER TABLE admin_audit_log ADD COLUMN session_id TEXT;

CREATE INDEX IF NOT EXISTS idx_audit_impersonation
  ON admin_audit_log(impersonation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_effective_admin
  ON admin_audit_log(effective_admin_id, created_at DESC);

-- The capability to start impersonation is Owner-only by policy and can never
-- be granted to an ordinary Administrator (Phase 3 owner_only semantics).
INSERT OR IGNORE INTO admin_permissions
  (key, group_name, description, owner_only, created_at)
VALUES
  ('admins.impersonate', 'admins',
   'Start an audited, temporary impersonation of an ordinary Administrator', 1,
   datetime('now'));
