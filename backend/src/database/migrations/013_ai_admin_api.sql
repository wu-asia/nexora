-- Migration 013 — AI Phase 2 Admin API extensions
--
-- Additive only on top of migration 012: three provider columns required by
-- the Admin API contract (provider_type, enabled, timeout_ms) and two global
-- scheduling settings (auto_fallback_enabled, default_context_length).
-- No existing column is altered, no existing row is updated or deleted, and
-- no provider, model or credential is seeded.

ALTER TABLE ai_providers ADD COLUMN provider_type TEXT NOT NULL DEFAULT 'njfu-ai-hub';
ALTER TABLE ai_providers ADD COLUMN enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1));
ALTER TABLE ai_providers ADD COLUMN timeout_ms INTEGER NOT NULL DEFAULT 15000
  CHECK (timeout_ms BETWEEN 1000 AND 120000);

INSERT OR IGNORE INTO ai_settings (key, value, value_type, description) VALUES
  ('auto_fallback_enabled', 'true',  'boolean', 'Automatically fail over to the fallback model on provider errors.'),
  ('default_context_length', '8192', 'integer', 'Default maximum prompt context tokens for AI requests.');
