-- Migration 002 — feedback & support centre schema
--
-- Adds the support-centre domain next to the existing contact_messages table:
--   administrators   admin accounts (scrypt password hashes, never plaintext)
--   admin_sessions   server-side sessions (only a SHA-256 of the token is stored)
--   admin_audit_log  append-only record of privileged actions
--   feedback         one row per ticket (the visitor's opening message)
--   feedback_replies the thread: visitor messages, admin public replies, and
--                    admin-only internal notes
--   feedback_events  status transitions (who changed what, from → to)
--
-- Timestamps are TEXT in ISO-8601 UTC ('YYYY-MM-DD HH:MM:SS'), matching
-- migration 001 so ORDER BY / date() behave consistently across tables.
-- Every enum is mirrored by a CHECK constraint, so a bug in a route handler
-- cannot write a value the rest of the system does not understand.

-- ---------------------------------------------------------------------------
-- Administrators
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS administrators (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,           -- scrypt$N$r$p$salt$hash
  display_name  TEXT,                       -- optional, shown in the thread as author
  role          TEXT    NOT NULL DEFAULT 'admin'
                        CHECK (role IN ('admin', 'owner')),
  disabled      INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
  created_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at    TEXT    NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);

-- ---------------------------------------------------------------------------
-- Admin sessions
-- ---------------------------------------------------------------------------
-- `id` is the SHA-256 (hex) of the session token handed to the client, so a
-- leaked database does not leak usable session tokens.
CREATE TABLE IF NOT EXISTS admin_sessions (
  id             TEXT    PRIMARY KEY,
  admin_id       INTEGER NOT NULL REFERENCES administrators(id) ON DELETE CASCADE,
  created_at     TEXT    NOT NULL DEFAULT (datetime('now')),
  expires_at     TEXT    NOT NULL,          -- idle deadline, extended on use
  max_expires_at TEXT    NOT NULL,          -- absolute deadline, never extended
  last_seen_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  ip_hash        TEXT,
  user_agent     TEXT
);

CREATE INDEX IF NOT EXISTS idx_session_admin      ON admin_sessions(admin_id);
CREATE INDEX IF NOT EXISTS idx_session_expires    ON admin_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_session_maxexpires ON admin_sessions(max_expires_at);

-- ---------------------------------------------------------------------------
-- Audit log (append-only)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admin_audit_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id    INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  action      TEXT    NOT NULL,             -- login / login_failed / logout / ticket_status ...
  target_type TEXT,                         -- 'ticket' | 'admin' | NULL
  target_id   TEXT,                         -- ticket reference or admin id
  detail      TEXT,                         -- small JSON blob, never secrets
  ip_hash     TEXT,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_audit_created ON admin_audit_log(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_admin   ON admin_audit_log(admin_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- Feedback tickets
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS feedback (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  reference         TEXT    NOT NULL UNIQUE,  -- public code, e.g. NX-7HQ4K2
  type              TEXT    NOT NULL
                            CHECK (type IN ('bug', 'feature', 'question', 'other')),
  title             TEXT    NOT NULL,
  description       TEXT    NOT NULL,
  status            TEXT    NOT NULL DEFAULT 'new'
                            CHECK (status IN ('new', 'open', 'waiting', 'resolved', 'closed')),
  submitter_name    TEXT,                     -- optional; anonymous is allowed
  contact_email     TEXT,                     -- optional, stored lower-cased
  is_anonymous      INTEGER NOT NULL DEFAULT 0 CHECK (is_anonymous IN (0, 1)),
  -- SHA-256(access token). The plaintext token exists only in the response to
  -- the submission that created it (and once more if an admin re-issues one).
  access_token_hash TEXT    NOT NULL,
  token_issued_at   TEXT    NOT NULL DEFAULT (datetime('now')),
  admin_unread      INTEGER NOT NULL DEFAULT 0 CHECK (admin_unread IN (0, 1)),
  visit_count       INTEGER NOT NULL DEFAULT 0,
  ip_hash           TEXT,                     -- salted hash, never the raw IP
  user_agent        TEXT,
  created_at        TEXT    NOT NULL DEFAULT (datetime('now')),
  updated_at        TEXT    NOT NULL DEFAULT (datetime('now')),
  closed_at         TEXT
);

CREATE INDEX IF NOT EXISTS idx_feedback_status_updated ON feedback(status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_type           ON feedback(type);
CREATE INDEX IF NOT EXISTS idx_feedback_created        ON feedback(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedback_email          ON feedback(contact_email);

-- ---------------------------------------------------------------------------
-- Feedback thread entries
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS feedback_replies (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  feedback_id INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
  author_kind TEXT    NOT NULL CHECK (author_kind IN ('visitor', 'admin', 'system')),
  admin_id    INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  visibility  TEXT    NOT NULL DEFAULT 'public'
                      CHECK (visibility IN ('public', 'internal')),
  body        TEXT    NOT NULL,
  created_at  TEXT    NOT NULL DEFAULT (datetime('now')),
  -- Internal notes must belong to a real admin account; visitor messages
  -- can never be internal.
  CHECK (visibility = 'public' OR (author_kind = 'admin' AND admin_id IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_reply_ticket ON feedback_replies(feedback_id, id);
-- Covers the visitor-facing query, which always filters visibility = 'public'.
CREATE INDEX IF NOT EXISTS idx_reply_visible
  ON feedback_replies(feedback_id, visibility, id);

-- ---------------------------------------------------------------------------
-- Feedback status history
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS feedback_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  feedback_id INTEGER NOT NULL REFERENCES feedback(id) ON DELETE CASCADE,
  from_status TEXT    CHECK (from_status IS NULL OR from_status IN
                        ('new', 'open', 'waiting', 'resolved', 'closed')),
  to_status   TEXT    NOT NULL
                      CHECK (to_status IN ('new', 'open', 'waiting', 'resolved', 'closed')),
  actor_kind  TEXT    NOT NULL CHECK (actor_kind IN ('visitor', 'admin', 'system')),
  admin_id    INTEGER REFERENCES administrators(id) ON DELETE SET NULL,
  note        TEXT,                           -- optional reason for the change
  created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_event_ticket  ON feedback_events(feedback_id, id);
CREATE INDEX IF NOT EXISTS idx_event_created ON feedback_events(created_at DESC);
