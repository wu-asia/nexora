-- Migration 005 — case-insensitive username uniqueness
--
-- `administrators.username` already carries a UNIQUE constraint, but SQLite
-- compares TEXT with BINARY collation by default: 'Alex_123' and 'alex_123'
-- are two different rows. That is not what the product promises, and it lets
-- two accounts exist whose names are indistinguishable to a human.
--
-- A second unique index with COLLATE NOCASE makes the database itself the
-- authority, so two concurrent inserts cannot both pass an application-level
-- check and then both commit. The application still pre-checks for a friendly
-- message; this index is what actually guarantees the invariant.
--
-- Nothing is rewritten here. Existing usernames keep their exact casing, and
-- email-derived usernames (which are already stored lower-cased) are
-- unaffected. A database that already contains a case-insensitive duplicate
-- makes this statement fail atomically — the migration runner runs a read-only
-- pre-check first and refuses to start with an actionable message instead.
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_username_nocase
  ON administrators(username COLLATE NOCASE);
