-- Migration 016 — AI timeout tuning: widen the provider call window (Phase 11)
--
-- Production incident 2026-12-31 (request 06e92a79): the first real NJFU
-- /chat/completions call was killed by the 30s provider timeout although the
-- backend, frontend and reverse proxy all tolerated the attempt. deepseek-flash
-- reasoning/long-output calls can legitimately need more than 30s.
--
-- Additive and guarded only:
--   * ai_settings.request_timeout_ms 30000 -> 60000 (only if still the seeded
--     default; an Owner-customised value is never touched);
--   * ai_providers.timeout_ms 30000 -> 60000 (same guard).
-- No schema change, no row inserted or deleted, no credential touched.

UPDATE ai_settings
   SET value = '60000'
 WHERE key = 'request_timeout_ms'
   AND value = '30000';

UPDATE ai_providers
   SET timeout_ms = 60000,
       updated_at = datetime('now')
 WHERE timeout_ms = 30000;
