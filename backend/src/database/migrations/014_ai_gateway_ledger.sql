-- Migration 014 — AI Gateway logical request / duplicate-billing ledger (Phase 3)
--
-- Additive only on top of migration 013. Adds a stable logical request_id to
-- provider call telemetry and usage accounting so a single user request can
-- never be billed twice on our side even when the Routing Engine retries or
-- fails over across models. No existing column is altered, no existing row is
-- updated or deleted, and no provider/model/credential is seeded.

ALTER TABLE ai_request_logs ADD COLUMN request_id TEXT;
ALTER TABLE ai_usage_events ADD COLUMN request_id TEXT;

CREATE INDEX IF NOT EXISTS idx_ai_request_logs_request_id
  ON ai_request_logs(request_id);

-- A logical request generates at most one usage/accounting event. Retries and
-- fallback attempts are recorded in ai_request_logs but cannot double-charge
-- the user's quota or cost ledger.
CREATE UNIQUE INDEX IF NOT EXISTS idx_ai_usage_events_one_per_request
  ON ai_usage_events(request_id) WHERE request_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_ai_usage_events_request_id
  ON ai_usage_events(request_id);
