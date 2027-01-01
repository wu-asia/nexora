# Nexora AI Platform — Implementation Progress

Branch: `feature/nexora-final-completion`
Baseline HEAD: `7ee74a3` (master `faf3b50`, schema v17 in the latest local commits / v16 on production master)
Working schema: **v18** (migration 018 new, additive)
Last updated: local implementation complete, pending local commit + reports

## Status overview

| Area | State |
| --- | --- |
| Migration 018 (knowledge, scope rules, quota policies, token buckets/ledger, reservation extensions, 6 owner-only permissions, timezone + prompt settings) | Done; verified on fresh + v17 upgrade DBs (`inspectSchema().missing = []`, `foreign_key_check = []`, `integrity_check = ok`) |
| Knowledge base (articles, inverted term index, scope rules, tokenizer) | Done (backend) + Admin UI |
| RAG + scope classification + deterministic replies | Done (backend), hooked into `chat()` and `chatStream()` |
| Dual-bucket quota engine (request bucket + token bucket + carry-over debt) | Done (admission, idempotent settlement, cross-day materialisation) |
| Usage normalisation (provider > estimated > uncertain, labels) | Done |
| Gateway quota guard + usage source persistence | Done |
| Startup recovery reuses idempotent settlement | Done |
| Admin AI operations API (knowledge CRUD/test, scope rules, prompt, global quota/timezone, user policy, debt list/detail/waive/adjust, ledger history) | Done (`routes/aiSupportAdmin.js` mounted under `routes/aiAdmin.js`) |
| Admin UI (knowledge, prompt/rules, quota & debt) | Done (`AdminAiKnowledge.tsx`, `AdminAiSupport.tsx`, `AdminAiQuota.tsx`, nav links in `AdminLayout`, routes in `App.tsx`) |
| User-facing chat quota experience (panel quota strip, block messages, `GET /api/ai/chat/quota`) | Done (`AiChatPanel.tsx`, `api/account.ts`) |
| Backend regression | **714 / 714 PASS** (75 test files; `cd backend && npm test`) |
| Frontend regression | **207 / 207 PASS** (34 test files; `npm test`) |
| TypeScript / build | `npx tsc -b --force` 0 error; `npm run build` success |
| Browser 4-viewport checks | PASS: Admin pages 12/12 (3 routes × 4 viewports) + Chat dock 4/4 (quota strip inside panel, no overflow) |
| Delivery reports | 6 documents (this progress doc + 5 reports in `docs/`) |
| Local commit | Code commit + docs commit on `feature/nexora-final-completion` (no push, no merge, no deploy) |

## Completed: schema / data model

`018_ai_support_knowledge_and_quota_ledger.sql` (340 lines, single transaction, additive only):
- new tables: `ai_knowledge_articles`, `ai_knowledge_terms` (weighted inverted index: title 6 / tags 4 / body 1), `ai_scope_rules`, `ai_user_quota_policies`, `ai_token_daily_buckets`, `ai_token_ledger`;
- new indexes: 12 (incl. `idx_ai_token_ledger_idempotency` unique partial, `idx_ai_token_ledger_one_usage` unique partial on usage per request_id);
- altered: `ai_chat_quota_reservations` +6 columns (`policy_mode`, `daily_requests_limit`, `daily_tokens_limit`, `charged_tokens`, `usage_source`, `settled_at`); `ai_usage_events` +`usage_source`;
- backfill: every `ai_user_quota_overrides` row copied to `ai_user_quota_policies` as `custom` (NULL dimension keeps inheriting global);
- seed: 6 Owner-only permissions (total 28), settings `quota_timezone=UTC` + `support_prompt_enabled=false` (total 11), 10 published/approved articles, 63 scope rules (28 allow / 16 off-topic / 19 handoff);
- historical migrations untouched; version consecutive 17 → 18.

## Completed: support scope + RAG

- `src/ai/knowledge.js` + `knowledgeTokenizer.js` + `repositories/aiKnowledge.js`:
  - `planSupportResponse(message)` deterministic pipeline: handoff → retrieval failure → off-topic without allow keyword → knowledge hits → off-topic + allow (mixed) → allow + long message without hits (deterministic no-knowledge reply) → unknown generate.
  - Retrieval: published-only, relevance gate (`score >= 3` or `matched_terms >= 2`), max 3–4 hits, 900 chars/doc truncation, 1600 chars reference block cap; index kept in sync on create/update/delete/publish/disable.
  - References injected as labelled **untrusted reference data** `user` message immediately after the system message; never a system message.
  - Deterministic replies consume 0 tokens and 0 provider calls but count once in the request bucket (`usage_source = deterministic`).
- `services/aiChat.js`: unified support plan for `chat()` / `chatStream()`, server-side quota snapshot in success (`data.quota`) and error envelopes, stable error codes (`ai_user_disabled` 403, `ai_token_debt` 429 + `debtRecovery`, `ai_quota_tokens` 429, `ai_global_quota_exceeded` 503, default `ai_quota_exceeded` 429) plus `Retry-After`.

## Completed: quota ledger

- `src/ai/quota.js` + `repositories/aiQuota.js` + `src/ai/usage.js`:
  - `quotaTimeInfo(now, tz)` business timezone quota day; `resolveQuotaPolicy` (inherit/custom/unlimited/disabled; NULL dimension inherits global; legacy override compatibility).
  - `reserveQuotaSlot` single transaction: policy → request bucket → token balance/debt → global cap → reservation insert with policy/day snapshot.
  - Request bucket predicate: `status IN ('reserved','committed','failed') OR (status='released' AND charged_tokens > 0)` — admitted requests count once; pre-provider zero-consumption releases do not.
  - `settleReservation` idempotent (status guard + unique usage ledger row per request_id); stores `charged_tokens` + `usage_source`; retry/cancel/timeout/recovery never double-charge.
  - Token bucket materialisation per quota day with opening debt carry-over, unused allowance forfeited, auto repayment on every following day, `unlimited`/`disabled` history days skipped (debt never erased); same-day allowance change follows current effective policy and writes a `policy_change` ledger entry.
  - Admin primitives: `setUserQuotaPolicy`, `adjustTodayTokens`, `waiveUserDebt` (idempotent via unique idempotency key; waivers capped at real outstanding debt).
- `src/ai/chatRecovery.js`: settles stale pending reservations through `settleReservation`, preserving the original usage source (`provider`, `estimated_partial`, `recovery_no_usage`, …).

## Completed: Admin APIs & UI

- `routes/aiSupportAdmin.js` (mounted in `routes/aiAdmin.js`, behind `requireOwner` + owner-only permission + CSRF + impersonation guards) and `services/aiSupportAdmin.js`:
  - knowledge CRUD, preview, publish/disable, retrieval test (no provider call), scope-rule CRUD, prompt override get/update, support overview;
  - global quota get/update (limits, timezone, chat switch, max output), debt list/detail, user list/detail, policy update, manual token adjustment, debt waiver; every change audited via existing `admin_audit_log` and new target mappings in `adminConsole.js`.
- Frontend: `AdminAiKnowledge`, `AdminAiSupport`, `AdminAiQuota` pages + API client in `src/api/admin.ts`; navigation entries (`ai.knowledge.view`, `ai.prompt.manage`, `ai.quota.view`, ownerOnly) in `AdminLayout`; routes in `App.tsx`.
- User quota UX: `AiQuotaSnapshot` in `src/api/account.ts`, `aiChatQuota()`; `AiChatPanel` renders `QuotaStrip` (`ai-quota-strip`, `ai-quota-requests`, `ai-quota-tokens`, `ai-quota-reset`), debt notice (`ai-quota-debt`), block alert (`ai-quota-blocked`), disables Send when blocked, refreshes on `resets_at`, and maps 429/403/503 error envelopes to exact reasons without exposing internals.

## Tests

- New backend suites:
  - `ai-phase20-knowledge-admin.test.js` (12 tests): schema/permissions, permission walls, knowledge CRUD lifecycle, validation, retrieval policy, scope rules, prompt override, RAG untrusted wrapping, draft isolation, deterministic off-topic reply, retrieval failure distinct, overview aggregation.
  - `ai-phase20-quota-ledger.test.js` (17 tests): cases 1–8 on real SQLite transactions, concurrency, same request id retry, admin global quota, per-user policy modes, debt management, HTTP contract (`Retry-After`/`debtRecovery`/`quota` + `/api/ai/chat/quota`).
  - `ai-phase20-migration-recovery.test.js` (4 tests): v17 → v18 additive upgrade, repeat-start/re-run idempotency, partial failure rollback + retry, `VACUUM INTO` backup + file restore preserving debt and next-day repayment.
- New frontend suites: `AdminAiKnowledge.test.tsx`, `AdminAiSupport.test.tsx`, `AdminAiQuota.test.tsx`, `AiChatPanelQuota.test.tsx` (12 tests total).
- Totals: backend **714/714**, frontend **207/207**, `tsc -b --force` 0 errors, `vite build` success, browser checks 12/12 admin + 4/4 chat viewports.

## Decisions (and why)

- **Request bucket predicate**: `reserved|committed|failed` plus `released` rows with `charged_tokens > 0`. Rationale: an admitted request occupies one request slot even if the provider fails or the client cancels after partial output; zero-consumption pre-provider releases (validation/refusal) do not.
- **Token balance is derived, never stored mutable**: `allowance + adjustment + waiver − debt_opening − usage` from `ai_token_daily_buckets` + `ai_usage_events`; ledger is append-only audit mirror. This makes debt immune to refresh/restart/relogin/policy changes.
- **Same-day allowance edits** update today's bucket allowance to the effective policy and record `policy_change`; historical buckets keep their original grant + opening debt (debt is never rewritten).
- **Historical gap days** are materialised with repayments when a bucket is created; days spent `unlimited`/`disabled` are skipped using `policyModeAt` so switching modes can neither create nor erase debt.
- **Deterministic support replies** still count as one request (committed) but 0 tokens, `usage_source = deterministic`; they never call the Provider.
- **Migration runner export**: `applyMigrations` exported from `database/index.js` for direct migration/rollback testing (no behaviour change; `getDb()` still runs it once at boot).
- **Unknown rule-free messages** still reach the Provider (bounded by system prompt + token caps) to keep greetings/short follow-ups natural; rule-marked off-topic/handoff/no-knowledge messages are deterministic.

## Remaining / next steps

1. Local commit of code, tests, scripts and docs on `feature/nexora-final-completion` (not pushed, not merged).
2. Production rollout is intentionally **not** executed: requires separate explicit authorization for backup, production migration (v17/v18), LXI backend restart, `.env`/Provider review and Cloudflare Pages deploy. See `docs/NEXORA_PRODUCTION_RELEASE_READINESS.md`.
3. Post-authorization follow-ups: production smoke verification (`/health`, Owner AI endpoints, one real chat/SSE request), real-device mobile keyboard check, optional code-splitting of the frontend bundle (pre-existing 600 kB warning).
