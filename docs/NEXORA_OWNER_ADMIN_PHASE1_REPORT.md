# Nexora — Owner/Admin Phase 1: Authorization Security Foundation Report

- **Date:** 2026-12-17
- **Branch:** `feature/ux-completion`
- **HEAD:** `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`
- **Scope:** Phase 1 security foundations only. No Owner management dashboard, no Admin account CRUD API/UI, no impersonation, no password initialization flow.
- **No commits, pushes, merges, deployments, production migrations, production account changes, or real emails occurred.**

---

## 0. Baseline Verification (before changes)

- Branch confirmed `feature/ux-completion`; HEAD `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`.
- Working tree already contained 94 modified/untracked entries from earlier accepted rounds; all were preserved.
- `docs/NEXORA_OWNER_ADMIN_ARCHITECTURE_AUDIT.md` was read and each finding re-verified directly against the current source before editing.
- Database state recorded without opening the live file:
  - `backend/data/dev.db`: size `299008`, mtime `2026-12-16 22:04:26`, SHA-256 `df71aa615dc3da94f971940e0f8453c12c947c95dc133450daa863a343f99a33`
  - `backend/data/dev.db-wal`: size `4124152`, mtime `2026-12-17 10:10:28`
  - Schema version in source: 7 (`LATEST_VERSION = 7`).
- Baseline SHA-256 of the files targeted by this phase:

```text
0bf9836d9fe94a20abe0ad4b8c9dd0c35575f59f4474f2ad2ebf32a983598bf9  backend/src/middleware/adminSession.js
bd61e18655fbce331d760c4a3f678ebe4d0bdcfcc7dbf4e2a349f3ab01341af9  backend/src/middleware/requireAdmin.js
017252d927b4e3fcd6fa3c646fe3d4a328b609f2cb6c2b6699180ba7cfe04737  backend/src/middleware/adminRoles.js
b2cfe7165ff31d0d6f8e532fe906836f53345eedb1ba1605eab904721562f9a8  backend/src/services/adminAuth.js
87cae7562beb5b308d139ee77563f6061e836a0d44e4b8bb9d8bddf405c335df  backend/src/services/adminManagement.js
563bcd7c5ac6c3f01e65a0f92f7cae44dd6e671bf43b1e23d5d63b8b0df61113  backend/src/repositories/admins.js
099803c34b1466d6b3edc18e3f387c28ee58c410190d7b0f8ace7317cc04e7a6  backend/src/app.js
cc63a2c1163ce7d059edf013f1accbba4469da287923d5a0c6af4367bbb6eaa9  backend/src/config/index.js
ac1c0aca73c47c4f53d136a28bd12fdcea451a517186199cdda3d36afd59afb9  backend/src/routes/adminConsole.js
7c42b52ed15bfa4fb976da7a86c02c7cede6b4743ebfb84d9331aa6c61177e97  backend/src/routes/admin.js
0698a828863def494d9cf4d3aee96622061bf34d5e81bf82c42d0573316c10a2  backend/scripts/set-admin-password.js
9d512c87e2cb0ca795742c9e4f8680097c94a0a3e84fb3c121ec338632c910e0  backend/package.json
0f6593dedf7fdc26946d00203f1af4f178f94d93d30becdfedbc8c4c026df952  backend/test/admin-auth.test.js
77629f375f1b0f439ba65b9826f26605656d30f10329ccac251ba22ac730e750  backend/test/admin-password-login.test.js
d4ad1e234b24bc355c3a459dc315123fe76b51efda24a65cd98a830fd827fda3  backend/test/admin-permissions.test.js
ee4672443cac36518724468b004e062c1d5049483bdc2b28396ff390fd848007  backend/test/admin-dashboard.test.js
12557fc3c9b38e6e2d489476a8b16dba72bdcc47e41f161550e3da5d651a8410  backend/test/admin-mail.test.js
d22758db1f606f3edea394e3f5fae838a43770f13646ea445774a9fd13fc6a1e  backend/test/credentials.test.js
43fe6bcc501df1e3cb9a6f431320924834aaea768386f4c7fcca73f2cd806320  backend/test/email-domain-allowlist.test.js
```

---

## 1. Changes Made

### 1.1 Security behavior

| Area | Change |
|---|---|
| Legacy `ADMIN_TOKEN` | Removed from the console session middleware; legacy bearer channel is disabled by default and gated by both `ADMIN_TOKEN` + `ADMIN_TOKEN_ENABLED=true`; it can only serve `/api/admin/messages*`. |
| Owner seeding | Removed `ensureOwnerSeed()` and its startup call; removed `config.adminOwnerEmail` and the `ADMIN_OWNER_EMAIL` default; no account is created/promoted at boot. |
| Owner bootstrap | Added explicit, audited `services/ownerBootstrap.js` and `scripts/bootstrap-owner.js` (`npm run admin:bootstrap-owner`), with duplicate refusal, recovery confirmation, and audit actions. |
| `set-admin-password` CLI | New accounts always created as `admin`; existing password reset calls the shared reset service and revokes all sessions; role never derived from email/first-account status. |
| Email domain allowlist | `POST` and `DELETE /api/admin/console/email-domains` now require `requireOwner` server-side (reads remain any console admin). |
| Password reset | Added `resetAdminPassword()` in `adminAuth.js`: scrypt hash update + soft-revoke all sessions + audit, in one transaction. |
| Sessions on role change | `changeAdminRole()` now soft-revokes sessions (`revoked_at`) instead of hard-deleting rows. |
| Disabled accounts | Repository `setAdminDisabled()` revokes all sessions on suspension in the same transaction; restoring never clears `revoked_at`. Added guarded `setAdministratorDisabled()` service (Owner actor only, Owner target protected) without exposing an API/UI in Phase 1. |
| Audit/identity hygiene | Bootstrap/reset audit details contain methods/counts only — never password, hash, or token. |

### 1.2 Files changed / added

Modified backend source/config:

- `backend/src/middleware/adminSession.js`
- `backend/src/middleware/requireAdmin.js`
- `backend/src/middleware/adminRoles.js`
- `backend/src/config/index.js`
- `backend/src/app.js`
- `backend/src/index.js`
- `backend/src/services/adminAuth.js`
- `backend/src/services/adminManagement.js`
- `backend/src/repositories/admins.js`
- `backend/src/routes/adminConsole.js`
- `backend/src/routes/admin.js`
- `backend/scripts/set-admin-password.js`
- `backend/package.json`

New backend source/CLI:

- `backend/src/services/ownerBootstrap.js`
- `backend/scripts/bootstrap-owner.js`

Docs/templates:

- `backend/.env.example` (`ADMIN_TOKEN_ENABLED=false`, owner seed config replaced by bootstrap instructions)
- `deploy/env.production.example` (`ADMIN_OWNER_EMAIL` removed; bootstrap note; token stays disabled)
- `README.md`, `backend/README.md`

Tests modified:

- `backend/test/admin-auth.test.js`
- `backend/test/admin-password-login.test.js`
- `backend/test/admin-permissions.test.js`
- `backend/test/admin-dashboard.test.js`
- `backend/test/admin-mail.test.js`
- `backend/test/credentials.test.js`
- `backend/test/email-domain-allowlist.test.js`
- `backend/test/admin-management.test.js`
- `backend/test/api.test.js`
- `backend/test/rateLimit.test.js`

Tests added:

- `backend/test/admin-token-default.test.js`
- `backend/test/admin-token-enabled.test.js`
- `backend/test/owner-bootstrap.test.js`
- `backend/test/admin-password-reset.test.js`
- `backend/test/admin-disabled-account.test.js`

No frontend code was modified (frontend behavior is server-enforced; ordinary Admin clicking allowlist actions now receives the existing `forbidden` error).

---

## 2. ADMIN_TOKEN Security Changes

### What changed

- `middleware/adminSession.js` no longer inspects `Authorization` at all. A `Bearer ADMIN_TOKEN` request to `/api/admin/auth/me`, `/api/admin/console/*` (including Owner-only routes and writes) fails with `401 unauthorized`; no `req.admin` principal is fabricated, no `role: "owner"` / `id: null` identity exists.
- `config/index.js`: `legacyAdminTokenEnabled = Boolean(adminToken) && bool("ADMIN_TOKEN_ENABLED", false)` — explicit opt-in required; default is disabled even if a token value is present.
- `middleware/requireAdmin.js` / `routes/admin.js`: only the legacy contact-message routes (`/api/admin/messages*`) remain behind the static token, answer `503 admin_disabled` unless explicitly enabled, and carry no admin identity, role, audit actor, or Owner authority.
- `backend/.env.example` now shows `ADMIN_TOKEN_ENABLED=false`.

### Emergency recovery consequence & safe alternative

The Owner-equivalent break-glass path is removed. Recovery is now the explicit `npm run admin:bootstrap-owner` procedure (create first Owner) and its `--recovery` mode with the confirmation phrase (`BOOTSTRAP-OWNER-RECOVERY`) to reset an existing Owner and revoke that Owner's sessions, plus normal email-code/password login and password reset via `admin:password`. The legacy token remains available only for contact-message operations and only with explicit opt-in, so disabling it does not lock anyone out of the console.

### Tests

- Default disabled with token present: legacy route `503`, console/auth `401` (`admin-token-default.test.js`).
- Explicitly enabled: legacy route works, every console/auth endpoint (including Owner-only GET/POST/PATCH and write with fake CSRF header) rejects with `401`, Owner session writes still require CSRF (`admin-token-enabled.test.js`).
- Existing `admin-permissions.test.js` now asserts the token cannot obtain console/auth identity or Owner routes.
- `api.test.js` / `rateLimit.test.js` explicitly set `ADMIN_TOKEN_ENABLED=true` to keep covering the intentional opt-in legacy surface.

---

## 3. Owner Bootstrap Changes

### Startup behavior removed

- `ensureOwnerSeed()` was deleted from `services/adminAuth.js`; `createApp()` no longer calls it.
- `config.adminOwnerEmail` and the `nexoranta@gmail.com` fallback were removed.
- Consequence: a deleted Owner is never recreated on restart, no email match or first-account position causes promotion, and the per-address email sending override is no longer seeded (existing rows in an initialized DB are preserved; new deployments start without it).

### Explicit one-time procedure added

- Service: `backend/src/services/ownerBootstrap.js`
  - Validates email + password (`validatePassword`, printable ASCII 10–200 chars) and optional username.
  - Creates the Owner only when no Owner row exists (count checked again inside the write transaction to prevent concurrent double bootstrap).
  - Refuses with `owner_exists` if any Owner row already exists (normal mode).
  - Refuses with `admin_exists` if the email already belongs to an ordinary Admin — never promotes.
  - Recovery mode requires `recoveryConfirmation === "BOOTSTRAP-OWNER-RECOVERY"` (otherwise `recovery_not_authorized`); for an existing Owner it resets the password with scrypt and revokes all of that Owner's sessions.
  - Inserts audit entries `owner_bootstrapped` / `owner_recovered` (`admin_id: null`, target admin id, detail with email/role/method/recovery/sessionsRevoked; no secrets).
- CLI: `backend/scripts/bootstrap-owner.js`, wired as `npm run admin:bootstrap-owner -- <email> [--username] [--display-name] [--recovery] [--confirm-recovery <phrase>]`.
  - Password read from `NEXORA_OWNER_PASSWORD` or hidden TTY prompt; never argv/printed.
  - Recovery confirmation from `NEXORA_OWNER_RECOVERY_CONFIRM` or `--confirm-recovery`.
- `set-admin-password.js` updated:
  - New accounts always `role = "admin"` (no owner by email match or first-account rule).
  - Existing accounts keep their role; reset goes through `resetAdminPassword()` and revokes sessions.
  - Usage comment directs Owner creation/recovery to `admin:bootstrap-owner`.

### Tests (`owner-bootstrap.test.js`)

- Fresh startup has zero administrators and no `adminOwnerEmail` config key; restart creates nobody.
- Validation errors leave DB empty.
- Bootstrap creates one Owner with a `scrypt$` hash, audit `owner_bootstrapped`, and no password in audit.
- Duplicate normal bootstrap rejected (`owner_exists`); existing ordinary Admin rejected (`admin_exists`) and remains `admin`.
- Recovery requires exact confirmation phrase; invalid confirmation leaves password/session untouched.
- Authorized recovery changes password, revokes sessions (old session rejected, old password fails, new password works), audit `owner_recovered` has no secrets, Owner count stays 1.
- CLI child-process test: creates Owner once, output omits password, second run exits non-zero with "already exists".

---

## 4. Email Domain Authorization Changes

- `routes/adminConsole.js`:
  - `POST /api/admin/console/email-domains` now `requireOwner` (router-level CSRF/Origin still runs first).
  - `DELETE /api/admin/console/email-domains/:domain` now `requireOwner`.
  - `GET /api/admin/console/email-domains` remains readable by any valid console session (unchanged).
- Tests in `email-domain-allowlist.test.js`:
  - Ordinary Admin with valid session + CSRF gets `403 forbidden` for POST and DELETE; allowlist count/content unchanged; no `email_domain_added` audit row for the denied attempt.
  - Owner add/delete still works (201/200); existing normalization/duplicate/validation/audit/registration-enforcement/ticket tests all still pass.
- CSRF missing and disallowed Origin tests still return `403 csrf_failed`.

---

## 5. Password-Reset Session Invalidation

- Inspected all password-write paths: only `backend/scripts/set-admin-password.js` and repository `setAdminPassword()` existed; there is still no API/UI password reset in Phase 1.
- Added `resetAdminPassword({ adminId, password, source = "cli" })` in `services/adminAuth.js`:
  - validates password, hashes with the unchanged scrypt implementation;
  - in one SQLite transaction: `setAdminPassword()`, `revokeSessionsForAdmin()` (sets `revoked_at` on every non-revoked session), inserts `admin_password_reset` audit with `{ method, sessionsRevoked }`.
- `admins.js` gained `revokeSessionsForAdmin(adminId)`; `changeAdminRole()` and Owner recovery also use it, so sessions are soft-revoked and retain their trail (never silently revived).
- Script `set-admin-password.js` uses the service for existing accounts; single-use creation path has no sessions and records `admin_password_created`.
- Tests (`admin-password-reset.test.js`):
  - Two live sessions before reset; after reset both cookies get `401`, DB has zero non-revoked sessions, old password `401`, new password `200`, stored hash `scrypt$`, audit contains neither password.
  - CLI on fresh temp DB creates `role = "admin"` and zero Owners, output includes no password.

---

## 6. Disabled Account Enforcement

- Existing login guard checks retained: `sendAdminCode`/`verifyAdminCode`/`loginWithPassword` reject disabled accounts; `findValidSession` + `requireAdminSession` reject sessions of disabled admins.
- `repositories/admins.js::setAdminDisabled` now runs in a transaction and, when disabling, sets `revoked_at` on all of the account's sessions; enabling only flips `disabled` back and never touches `revoked_at`.
- Added `adminManagement.setAdministratorDisabled({ id, disabled, actorId })` as the guarded foundation for Phase 2 (no route/UI yet):
  - requires an active Owner actor; ordinary Admin/null actor gets `403 forbidden`;
  - refuses to disable any Owner account with `409 owner_protected`.
- Tests (`admin-disabled-account.test.js`):
  - ordinary Admin cannot change status; Owner accounts cannot be disabled even by an Owner;
  - disabling Admin revokes the session row (`revoked_at` set), cookie → `401`, password login → `401`, code send/verify → `404 invalid_admin`;
  - restoring leaves `revoked_at` set and old cookie `401`; fresh password login and new session succeed.
- Existing `admin-password-login.test.js` disabled-account tests continue to pass; `admin-management.test.js` now verifies role changes soft-revoke sessions and ordinary Admin DELETE is `403`.

---

## 7. Migration Details

- **No migration was created.** All Phase 1 behavior fits the existing schema v7:
  - `administrators.disabled` already exists;
  - `admin_sessions.revoked_at` already exists for soft revocation;
  - `admin_audit_log` already accepts `admin_id: null` and arbitrary action/target/detail JSON.
- `LATEST_VERSION` remains `7`; no schema assertions changed; no production migrations were run.
- Existing `email_domain_allowlist` seed data and existing owners are untouched by code changes and by tests (tests use isolated temp databases).

---

## 8. Full Test Results

| Command | Result |
|---|---|
| `cd backend && node --test test/*.test.js` | **464 pass / 464 tests**, 0 fail (6 suites; includes 5 new Phase 1 test files and 10 updated files; all mail stubbed, all DBs temporary) |
| `npx vitest run` (frontend) | **103 pass / 103 tests**, 16 files passed |
| `npx tsc -b --noEmit` | passed (no output) |
| `npm run build` | passed — Vite 5.4.21, 1629 modules, built `dist/` |

Targeted Phase 1 suites also ran green:

- `admin-token-default.test.js`, `admin-token-enabled.test.js`, `owner-bootstrap.test.js`, `admin-password-reset.test.js`, `admin-disabled-account.test.js`
- updated `admin-auth.test.js`, `admin-password-login.test.js`, `admin-permissions.test.js`, `admin-dashboard.test.js`, `admin-mail.test.js`, `credentials.test.js`, `email-domain-allowlist.test.js`, `admin-management.test.js`, `api.test.js`, `rateLimit.test.js`, `adminDisabled.test.js`

---

## 9. Remaining Risks and Phase 2 Prerequisites

1. **No API/UI for Admin management yet** — creation with initial password, forced first-login password change, suspend/restore, password reset, session listing/revocation, permission grants remain Phase 2. `setAdministratorDisabled` is service-only and intentionally not routed.
2. **No permission table yet** — only `requireOwner` exists; ordinary Admin still has implicit fixed access to tickets/users/mail reads. Per-Admin permissions are Phase 2.
3. **No impersonation** — schema/audit actor separation (actual Owner vs effective Admin, audit actor snapshots, preventing attribution loss on delete) still required before implementing impersonation.
4. **Existing accounts need verification** — production/other databases may currently rely on the old seeded owner. Run a read-only query to confirm Owner rows exist; if none, run `npm run admin:bootstrap-owner` (not executed in this phase). Do not auto-promote anyone.
5. **Existing per-address mail override** — previously seeded owner override rows remain in existing databases; new installs have none. Confirm desired policy before launch.
6. **Recovery confirmation is a fixed phrase, not a secret** — it only prevents accidental `--recovery`; real authorization is filesystem/server access to run the CLI. Consider requiring a stronger operator confirmation (e.g., env-bound nonce) before production recovery use.
7. **Legacy contact-message channel remains un-audited** and, when explicitly enabled, is a bearer-only channel with no CSRF (header credential, not ambient; CORS allow-list still controls browser use). Recommend retiring/migrating legacy `/api/admin/messages*` to an owner-guarded console endpoint later.
8. **Bootstrap concurrency** — re-check inside transaction prevents double owner creation in normal SQLite single-writer usage; if multi-process high-concurrency bootstrap is a concern, add a dedicated singleton constraint/flag in Phase 2.
9. **Frontend allowlist UI** still renders add/delete controls for ordinary Admins; server rejects them with `403 forbidden`. Phase 2/3 should align UI visibility/permissions and add a 403 message.
10. **No admin self password change / email-verified requirement** yet; `loginWithPassword` still does not require `email_verified_at` (documents Phase 2 decision).
11. **Audit actor attribution on hard delete** remains `ON DELETE SET NULL`; snapshot actor columns should be added in Phase 2 before enabling admin deletion or impersonation.
12. **Existing owner sessions** stay valid through this deployment (no forced logout); no production account or session was touched.

---

## 10. Final Git Status and Protected Database Verification

- Branch: `feature/ux-completion`; HEAD: `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`.
- All pre-existing uncommitted modifications/untracked files were preserved (no reset/clean/overwrite). This phase added/modified only the files listed in section 1.2 plus this report; `.workbuddy/`, unrelated existing audit reports, migrations, and frontend source were not touched.
- `backend/data/dev.db`:
  - size `299008` (unchanged)
  - mtime `2026-12-16 22:04:26` (unchanged)
  - SHA-256 `df71aa615dc3da94f971940e0f8453c12c947c95dc133450daa863a343f99a33` (unchanged)
- `backend/data/dev.db-wal`: size `4124152`, mtime `2026-12-17 10:10:28` (unchanged from baseline).
- `backend/data/dev.db-shm` (transient SQLite shared-memory index, not database content) had its mtime updated while tests were running; no statement was executed against `dev.db` or `dev.db-wal` by this phase. All tests and CLI checks used `fs.mkdtempSync` temp paths.
- No migrations were run; no production env vars changed; no accounts were created in production; no emails were sent; no commit/push/merge/deploy.
