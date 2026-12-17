-- Migration 008 — administrator account lifecycle (Owner/Admin Phase 2)
--
-- Additive only. Existing Owner and Admin rows keep working unchanged:
--   * must_change_password defaults to 0, so operators are never locked out
--     by the upgrade; only accounts created/reset through the lifecycle
--     endpoints (or the CLI reset path) are forced to change their password.
--   * deleted_at is NULL for every existing row. Deletion is a soft delete
--     so administrator-signed ticket replies, status history and audit log
--     entries keep their identity instead of dropping to "Unknown".
--   * password_updated_at is backfilled for existing scrypt hashes only;
--     placeholder random$ hashes stay NULL (no usable password exists).
-- No table is dropped and no existing migration is modified.

ALTER TABLE administrators
  ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0
  CHECK (must_change_password IN (0, 1));

ALTER TABLE administrators ADD COLUMN password_updated_at TEXT;
ALTER TABLE administrators ADD COLUMN deleted_at TEXT;

UPDATE administrators
   SET password_updated_at = updated_at
 WHERE password_updated_at IS NULL
   AND password_hash LIKE 'scrypt$%';

CREATE INDEX IF NOT EXISTS idx_admin_deleted ON administrators(deleted_at);
