# Nexora — Owner / Admin Hierarchy: Phase 1 Architecture Audit

- **Date:** 2026-12-17
- **Branch:** `feature/ux-completion`
- **HEAD:** `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`
- **Nature:** Read-only architecture audit. No application source, schema, database file, configuration, or account was changed.
- **Evidence basis:** Static inspection of the backend and frontend source, migrations 001–007, tests, and existing configuration examples. `backend/data/dev.db` was **not opened** (it has live WAL files); database row-level facts below are therefore stated as "not verified against the live DB" and a read-only verification query is supplied in the appendix.

---

## Executive Summary

1. **Owner already exists as a role** (`administrators.role CHECK (role IN ('admin', 'owner'))`). It is a single coarse role flag, not a permission system. Every administrator is either `owner` or `admin`; there are no per-account permission grants.
2. **Owner bootstrap exists** via `ensureOwnerSeed()` on every app boot, inserting `ADMIN_OWNER_EMAIL` (default fallback `nexoranta@gmail.com` in `config/index.js`) as an email-verified owner with an unusable `random$...` password placeholder. The CLI `set-admin-password.js` also classifies that address (or the first account when `adminCount === 0`) as `owner`.
3. **Login identity is email + password and email + verification code**, as required. Password hashes are scrypt (`scrypt$N$r$p$salt$key`); verification codes are salted SHA-256 in a dedicated `admin_login_codes` table. Administrator login never uses username and is isolated from visitor/user code tables.
4. **Sessions are server-side and role-fresh**: `admin_sessions` stores only SHA-256 digests of session and CSRF tokens. There is no role column on the session; every request joins `administrators`, so a role change takes effect on the next request even before session revocation. `changeAdminRole()` additionally hard-deletes that administrator's session rows.
5. **Major gaps against the proposed model:**
   - No per-Admin permission grants or DB-backed permission checks; `permissionsFor(role)` is a hardcoded JS map and authorization is enforced by only two checks (`requireAdminSession` + `requireOwner`).
   - **Email-domain allowlist mutations (`POST`/`DELETE /api/admin/console/email-domains`) are open to any Admin session**, even though they control global registration policy. There is no `requireOwner` on those routes.
   - **Owner cannot set/reset an Admin password via the API or UI** — only the server-side CLI can. New Admins receive an unusable `random$...` hash and can use email-code login indefinitely without ever establishing a password.
   - **No mandatory initial-password / first-login change state** exists (`administrators` has no `must_change_password` or `password_updated_at`).
   - **Verification-code login has no way to be constrained** by password-initialization state; there is no state, and login simply creates a session with full role permissions.
   - **Suspension/restoration of Admins is not exposed**: `disabled` and `adminsRepo.setAdminDisabled()` exist but no route or service calls it.
   - **No API to list or revoke another Admin's sessions**; only role change (hard delete) and account deletion (FK cascade) remove sessions. Changing a password through the CLI does not revoke sessions.
   - **Break-glass `ADMIN_TOKEN` is owner-equivalent and bypasses the role model**: bearer requests are assigned `role: "owner"` with `id: null`, skip CSRF, and can call owner-only console routes (including creating admins and changing policy). Internal notes posted with a bearer token would fail the DB `CHECK` constraint because `admin_id` is `NULL`.
   - **Audit attribution is destroyed when an Admin is deleted**: `admin_audit_log.admin_id` is `ON DELETE SET NULL` and the actor name is joined live from `administrators`; after deletion old entries display `Unknown`. The same applies to `feedback_replies.admin_id`.
   - **No impersonation mechanism exists** of any kind; the audit and session tables lack actor/impersonator separation.
6. **Backward compatibility:** because role is read live per request, an additive migration does not require invalidating existing sessions for schema reasons. However, moving to explicit per-Admin permissions changes effective authority, so a controlled session revocation at cutover is still recommended. Existing `role='owner'` rows stay Owner; existing `role='admin'` rows stay Admin with a seeded baseline grant matching today's access (minus the erroneous email-domain write access). No account should be auto-promoted.

---

## 1. Current Authentication Architecture

### 1.1 Identity and login methods

| Aspect | Current implementation |
|---|---|
| Login identity | `administrators.email` (normalised lower-case, unique `COLLATE NOCASE` where not null). `username` is a display/handle field, not a login identifier. |
| Method A | Six-digit one-time code emailed to an active allow-listed address: `POST /api/admin/auth/send-code` → `POST /api/admin/auth/verify-code`. |
| Method B | Email + password: `POST /api/admin/auth/password`. |
| Password storage | scrypt format `scrypt$N$r$p$salt$key` (`backend/src/utils/password.js`, N=16 384, r=8, p=1, 64-byte key, 16-byte salt). Parsed parameters are bounded before derivation. |
| Password placeholder | Accounts created through the console (`adminManagement.addAdmin`) and the seeded owner store `random$<hex>`, which `verifyPassword()` rejects as malformed. Such accounts can only sign in via emailed code until a CLI operator sets a password. |
| Decoy hashing | Unknown address, disabled account, and unusable hash all derive against a per-process decoy hash so every password failure spends one scrypt verification and returns the same `401 invalid_credentials`. |
| Password rules | `validatePassword()` is applied by the CLI only (`PRINTABLE_ASCII_RE`, 10–200 chars, per `utils/credentials.js` + `utils/validation.js`). The login route only enforces non-empty and ≤200 chars to avoid leaking password character rules. |
| Code storage | `admin_login_codes` with `code_hash = sha256(ipSalt:admin-login:email:code)`, TTL 600 s default, max 5 attempts, one live code per address via partial unique index. Completely separate domain from visitor and user codes. |
| Email verification | `verifyAdminCode()` sets `administrators.email_verified_at`. Password login does **not** require `email_verified_at`; seeded accounts get it at creation, console-created accounts get it only after their first code login. |
| Login throttling | In-memory DB-backed fixed windows shared between both methods: per-IP (default 8/900 s) and per-email (default 10/3600 s) in `routes/adminAuth.js` using `rate_limits`. |
| Login audit | `admin_login_code_sent`, `admin_login` (code method), `admin_password_login` (password method), `admin_logout`; details never include codes, tokens, or passwords. |
| No user enumeration (code path) | `sendAdminCode` and `verifyAdminCode` answer 404 `invalid_admin` for unknown or disabled addresses. Note: this is a 404 vs 400 distinction; password path is uniformly 401. |

### 1.2 Owner seeding and CLI

- `createApp()` calls `ensureOwnerSeed()` on every boot:
  - Reads `config.adminOwnerEmail` (env `ADMIN_OWNER_EMAIL`, default `nexoranta@gmail.com`).
  - If no administrator with that email exists, inserts one with `role='owner'`, `display_name='Owner'`, `email_verified_at=now`, and a random unusable password hash.
  - Also seeds an unlimited `email_policy_overrides` row (daily limit unlimited, cooldown 0) for that address.
  - Because it is called on every boot, **a deleted configured-owner account is recreated at the next restart**.
- `backend/scripts/set-admin-password.js` (`npm run admin:password -- <email>`):
  - Reads password from `NEXORA_ADMIN_PASSWORD` or hidden TTY prompt, never argv; validates via `validatePassword`.
  - If account exists: updates `password_hash` only (role untouched, **no session revocation**).
  - If account does not exist: role is `owner` when `adminCount === 0` or email equals configured owner address, otherwise `admin`. Audits `admin_password_created` / `admin_password_reset`.

### 1.3 Legacy static bearer token

- `config.adminToken` from `ADMIN_TOKEN`; enabled when non-empty and `ADMIN_TOKEN_ENABLED` is truthy.
- Two places consume it:
  - `middleware/requireAdmin.js` for `/api/admin/messages*` (returns 503 when disabled, 401 when mismatched).
  - `middleware/adminSession.js::requireAdminSession` as a fallback after cookie lookup fails: assigns `{ id: null, email: null, displayName: "Emergency token", role: "owner", auth: "bearer" }` and `req.adminSession = null`.
- Because the console router uses `requireAdminSession` + `requireAdminCsrf` (which immediately skips CSRF for non-session principals), a valid bearer token is an all-powerful owner principal with no actor ID and no audit trail linking to a person. It also passes `requireOwner` checks because `req.admin.role === "owner"`.

---

## 2. Existing Database Schema and Role Model

Migrations are explicit in `backend/src/database/index.js`; `LATEST_VERSION = 7`. Tables relevant to admin security:

### 2.1 `administrators` (migration 002 + 004 + 005)

| Column | Type / constraint | Notes |
|---|---|---|
| `id` | INTEGER PK AUTOINCREMENT | |
| `username` | TEXT NOT NULL UNIQUE + unique index `COLLATE NOCASE` (005) | Display/unique handle; auto-filled with email when omitted. |
| `password_hash` | TEXT NOT NULL | scrypt hash or `random$...` placeholder. |
| `display_name` | TEXT | Shown as author name; truncation to 80 chars at creation. |
| `role` | TEXT NOT NULL DEFAULT `'admin'` CHECK IN (`admin`,`owner`) | **The only authorization attribute.** |
| `disabled` | INTEGER NOT NULL DEFAULT 0 CHECK IN (0,1) | Checked at login and on every session lookup. No API writes it. |
| `created_at`, `updated_at`, `last_login_at` | TEXT | |
| `email` | TEXT (nullable, unique NOCASE index) | Added in 004; login identifier. Legacy rows could theoretically be NULL; creation paths set it. |
| `email_verified_at` | TEXT | Set by code verify or owner seed. |

**Missing columns for the target design:** password initialization/change state (`must_change_password`, `password_updated_at`, `password_initialized_at`), suspension/restoration metadata (`disabled_at`, `disabled_by`, `reason`), soft-delete (`deleted_at`), creator provenance (`created_by_admin_id`), owner-vs-admin capability grants (separate table).

### 2.2 Role model as implemented

- Two roles only: `owner` and `admin`.
- Role checks:
  - `middleware/adminRoles.js`: `requireAdmin` (asserts `req.admin` exists) and `requireOwner` (`req.admin.role === "owner"`).
  - `routes/adminConsole.js` attaches `requireAdminSession` to the whole router; only routes explicitly listing `requireOwner` are restricted.
- Capability advertisement (cosmetic / UI navigation, not enforcement): `permissionsFor(role)` returns fixed arrays:
  - `owner`: tickets all, users read, mail read+write, admins read+write, audit read.
  - `admin`: tickets all, users read, mail read, admins [], audit [].
- `adminManagement.addAdmin/changeAdminRole` validate role against `admin|owner`; an owner can create another owner and promote an admin to owner. `changeAdminRole` blocks self-change and blocks demoting the last active owner; `removeAdmin` blocks self-delete and deleting the last active owner. "Active owner" is counted as `role='owner' AND disabled=0`.
- There is no separate Owner/super-admin implementation beyond this role value. No permission table, no role-permission mapping, no per-account overrides.

### 2.3 Related tables

- `admin_audit_log` (002): `id`, `admin_id` (nullable FK → administrators `ON DELETE SET NULL`), `action`, `target_type`, `target_id` (TEXT), `detail` (JSON text), `ip_hash`, `created_at`. No actor snapshot, no session ID, no impersonator/effective-admin fields. Append-only by convention only (no triggers).
- `admin_login_codes` (004): email, code_hash, expires_at, attempts, consumed_at, invalidated_at, ip_hash, created_at.
- `email_policy` (single row) and `email_policy_overrides` (per-address) (004): `updated_by` admin FK `SET NULL`.
- `email_domain_allowlist` (007): unique NOCASE domain, `created_by_admin_id` / `updated_by_admin_id` `ON DELETE SET NULL`.
- `feedback_replies` / `feedback_events` (002): `admin_id` `ON DELETE SET NULL`, so deleting an administrator also strips authorship from ticket history (author falls back to system-derived label).
- `administrators` has **no `ON DELETE` chain from audit logs that preserves identity**; hard deletion is the current "delete Admin" behaviour.

---

## 3. Existing Session Architecture

### 3.1 Storage (`admin_sessions`)

Columns (002 + 004): `id` TEXT PK (= SHA-256 hex of the cookie token), `admin_id` FK → administrators `ON DELETE CASCADE`, `created_at`, `expires_at` (idle deadline), `max_expires_at` (absolute cap), `last_seen_at`, `ip_hash`, `user_agent`, `csrf_hash` (= SHA-256 of CSRF token), `revoked_at`.

- Never stores raw session token or raw CSRF token.
- No role/permission snapshot column — **role is read fresh on every request** through the join in `admins.js::findValidSession`.
- No `auth_method`, no impersonator column, no `revoked_by`/`revoke_reason`, no password-change-required flag.

### 3.2 Cookie configuration

- Name `nexora_admin` (env `ADMIN_COOKIE_NAME`), `HttpOnly`, `Path=/api/admin`, `SameSite=None` + `Secure` in production (configurable; default `Lax` non-prod), `Max-Age` = `ADMIN_SESSION_TTL_SECONDS` (default 43 200 s = 12 h).
- `clearSessionCookie()` mirrors attributes with `Max-Age=0`.
- Cookie `Max-Age` is set only at login; sliding inactivity extension (`touchSession`) updates `expires_at` in the DB but does **not** reissue the cookie. In practice a browser session ends 12 h after login even if actively used; the server row may remain valid up to the 7-day `max_expires_at` cap.

### 3.3 Creation, validation, expiry, revocation

- `createSession(admin)` generates a random 32-byte base64url session token and 24-byte CSRF token, stores `sha256(token)` and `sha256(csrfToken)`, updates `last_login_at`, returns identity `{id, email, displayName, role}` and `expiresInSeconds`.
- `findValidSession(sessionId)` enforces `revoked_at IS NULL`, `expires_at > datetime('now')`, `max_expires_at > datetime('now')`, joins administrators and returns current `role`, `disabled`, `email`, `display_name`, `username`, `csrf_hash`.
- `requireAdminSession` rejects when the joined admin is `disabled` (401), and calls `touchSession(sessionId, now + TTL)` on every valid request (extending idle deadline; absolute cap remains checked separately).
- Logout (`POST /api/admin/auth/logout`): `requireAdminSession` + `requireAdminCsrf`; for session principals calls `revokeSessionById` (sets `revoked_at`), clears cookie, writes `admin_logout` audit. Bearer logout only clears the cookie; the token cannot be revoked.
- **Role change**: `changeAdminRole()` updates role then `deleteSessionsForAdmin(id)` (hard `DELETE FROM admin_sessions WHERE admin_id = ?`). Because role is live-joined, even without deletion the new role would apply on the next request; the hard delete forces re-login and loses the soft-revocation trail.
- **Disabled**: session lookup rejects on next request; no session rows are marked revoked, and no route currently disables an account.
- **Deletion**: `admins.js::deleteAdmin` hard-deletes; `admin_sessions` rows cascade-delete.
- **Password reset**: `setAdminPassword` (CLI) does **not** touch `admin_sessions`; existing sessions remain valid after a password reset. There is no admin self-service password change or password reset flow.
- Expired-row cleanup `deleteExpiredSessions()` exists in the repo but has no scheduled caller in source.

### 3.4 CSRF and Origin validation

- Console router applies `requireAdminCsrf` to every method other than GET/HEAD/OPTIONS.
- `requireAdminCsrf` only applies when `req.admin.auth === "session"`; bearer skips it (credential is not ambient).
- Origin: if the `Origin` header is present, it must be in `config.allowedOrigins` ∪ built-in origins ∪ `config.publicOrigin`; a missing Origin header is allowed (non-browser clients still need the CSRF token).
- CORS allows credentials only for the allow-listed origins; allowed headers include `X-CSRF-Token`.
- Frontend stores the CSRF token in memory/sessionStorage (`src/api/admin.ts`, key `nexora.admin.csrf`), sends `X-CSRF-Token` on writes, `credentials: "include"`, `cache: "no-store"`.

### 3.5 Safest way to add Owner-only operations without breaking sessions

- Keep sessions role-free and continue deriving role/permissions live from the database on each request (already the behaviour). This avoids stale-privilege sessions after a role or permission change.
- Add new owner-only routes behind a permission middleware that reads the live DB; owner-only semantics can remain `role === "owner"` (or `role === "owner"` OR explicit `admin:manage` if future delegation is desired).
- Because the schema change is additive, existing sessions can remain valid. For the transition to explicit permissions, either backfill baseline grants before enforcing, or perform a controlled soft revocation of all non-owner (or all) admin sessions at cutover. Prefer soft revoke (`revoked_at` + reason) over hard delete going forward so the audit trail survives.

---

## 4. Admin API Permission Inventory

Legend — Auth: `public` (rate-limited unauthenticated), `session` (valid admin session or bearer via `requireAdminSession`), `bearer` (legacy static token only), `session+csrf` (session cookie with CSRF/Origin check; bearer bypasses CSRF). Role guard is what the backend enforces today.

### 4.1 Authentication routes — `/api/admin/auth` (`backend/src/routes/adminAuth.js`)

| Method & path | Auth | Role guard | Operation / Class | Notes |
|---|---|---|---|---|
| `POST /api/admin/auth/send-code` | public | allow-listed active email only | Login: issue email code | Throttled IP+email; audits `admin_login_code_sent` with masked email. |
| `POST /api/admin/auth/verify-code` | public | allow-listed active email + valid code | Login: create session | Consumes code, sets `email_verified_at`, audits `admin_login`. |
| `POST /api/admin/auth/password` | public | active account with usable scrypt hash | Login: create session | Generic 401; audits `admin_password_login`. Does not check `email_verified_at`. |
| `GET /api/admin/auth/me` | session | any authenticated | Read own identity | Returns `req.admin` only; no permissions. |
| `POST /api/admin/auth/logout` | session + CSRF (session only) | any authenticated | Session revocation | Session principal → `revoked_at`; bearer only clears cookie. |

### 4.2 Legacy API — `/api/admin` (`backend/src/routes/admin.js`)

Stateless bearer token only (`requireAdmin`), disabled (503) when `ADMIN_TOKEN` is empty. No role distinction, no audit logging, no CSRF (header token).

| Method & path | Auth | Role guard | Operation / Class | Notes |
|---|---|---|---|---|
| `GET /api/admin/messages` | bearer | token holder = full admin | Read contact-form messages | Filter by status, limit/offset; truncates body preview. |
| `GET /api/admin/messages/:id` | bearer | token holder = full admin | Read single contact message | |
| `PATCH /api/admin/messages/:id` | bearer | token holder = full admin | Update status (`new`/`read`/`archived`) | No audit entry. |

### 4.3 Console API — `/api/admin/console` (`backend/src/routes/adminConsole.js`)

All routes require `requireAdminSession`; non-GET additionally run `requireAdminCsrf` (skipped only for bearer).

| Method & path | Auth | Backend role guard | Operation / Class | Audit |
|---|---|---|---|---|
| `GET /me` | session | any | Read own identity + computed permissions | — |
| `GET /dashboard` | session | any | Read aggregate dashboard | — |
| `GET /tickets` | session | any admin | Read all customer tickets (guest + registered) | — |
| `GET /tickets/:reference` | session | any admin | Read ticket detail/thread/history; **side effect**: clears `admin_unread` | — |
| `POST /tickets/:reference/reply` | session+csrf | any admin | Reply publicly or add internal note | `ticket_reply` / `ticket_note` |
| `PATCH /tickets/:reference/status` | session+csrf | any admin | Change ticket status (transition-checked) | `ticket_status` |
| `POST /tickets/:reference/reopen` | session+csrf | any admin | Reopen ticket | `ticket_reopen` |
| `GET /mail` | session | any admin | Read email policy, overrides (with addresses), send logs, stats | — |
| `PATCH /mail/policy` | session+csrf | **owner** | Update global email send/rate policy | `email_policy_updated` |
| `PUT /mail/overrides` | session+csrf | **owner** | Set per-address policy override | `email_override_updated` |
| `DELETE /mail/overrides/:email` | session+csrf | **owner** | Remove per-address override | `email_override_removed` |
| `GET /email-domains` | session | any admin | Read email domain allowlist | — |
| `POST /email-domains` | session+csrf | **any admin (gap)** | Add a registration-allowed email domain | `email_domain_added` |
| `DELETE /email-domains/:domain` | session+csrf | **any admin (gap)** | Remove an email domain from allowlist | `email_domain_removed` |
| `GET /users` | session | any admin | Read aggregate customer email list (email, ticket count, last submit) | — |
| `GET /users/:email/history` | session | any admin | Read all tickets for a given email | — |
| `GET /admins` | session | **owner** | List administrators (no password hashes) | — |
| `POST /admins` | session+csrf | **owner** | Create Administrator account (role `admin` or `owner`; no password parameter) | `admin_created` |
| `PATCH /admins/:id/role` | session+csrf | **owner** | Change role; self-change blocked; last-owner guard; deletes target's sessions | `admin_role_changed` |
| `DELETE /admins/:id` | session+csrf | **owner** | Hard-delete Administrator; self-delete and last-owner guards | `admin_deleted` |
| `GET /audit` | session | **owner** | Read/filter audit log (`action`, `from`, `to`, pagination) | — |

### 4.4 Classification summary

- **Read-only operations:** `auth/me`, `console/me`, `console/dashboard`, `console/tickets*` reads, `console/mail` GET, `console/email-domains` GET, `console/users*`, `console/admins` GET, `console/audit` GET, legacy `GET messages*`.
- **Customer ticket operations:** `console/tickets` read/reply/note/status/reopen — currently all Admins, no per-function restriction.
- **Account management:** `console/admins*` — Owner only today; no suspend/restore; no password management; no session management.
- **Email domain allowlist management:** read any Admin; **write any Admin (missing owner guard)**.
- **System configuration / security-sensitive:** mail policy & overrides (Owner only); email domain allowlist writes (currently any Admin); `ADMIN_OWNER_EMAIL` / owner seeding (environment/deploy-time only); `ADMIN_TOKEN` break-glass (owner-equivalent, env-controlled); session TTLs/cookie settings (env only).
- **Legacy contact messages:** bearer token only; outside session/role system and un-audited.

Endpoints lacking explicit permission distinction today: all ticket endpoints (same for both roles), `mail` read, `email-domains` read **and write**, `users` read/history, dashboard, `/auth/me`. Of these, email-domain writes are the clearest authorization defect relative to a least-privilege Owner/Admin model; ticket and user reads are implicitly granted to both roles.

### 4.5 Frontend enforcement (client-side, non-authoritative)

- `src/App.tsx` exposes all `/admin/*` routes under the shared `AdminLayout`; no per-route permission guard. Authorization relies entirely on API 401/403.
- `AdminLayout` calls `adminMe()` (`GET /api/admin/console/me`); on 401 clears CSRF and redirects to `/admin/login`. It filters navigation links by the server-returned `permissions` arrays: "Administrators" requires `permissions.admins.includes("read")`, "Audit log" requires `permissions.audit.includes("read")`; all other links (tickets, users, mail, email domains) are always shown.
- `AdminAdmins` UI offers role select (`admin`/`owner`) and Remove; no suspend/restore/password/session actions because those APIs do not exist.
- Admin login UI (`AdminLogin.tsx`) offers "Email code" (default) and "Password" tabs; both call the respective public endpoints. No forced password-change screen exists.
- Frontend CSRF token is stored in `sessionStorage` only; a new tab shares nothing until login. This is a usability constraint, not an authorization gap.

---

## 5. Gaps Against the Proposed Owner / Admin Design

### 5.1 Requirement-by-requirement assessment

| Proposed requirement | Current status | Gap / evidence |
|---|---|---|
| Owner is highest authority | Partially | `role='owner'` exists and gates admin mgmt, policy, audit. But break-glass token is owner-equivalent, and email-domain writes bypass owner. |
| Owner can create ordinary Admin accounts | Yes | `POST /console/admins` with `role:'admin'`. Currently owner can also create another Owner. |
| Owner can suspend / restore ordinary Admins | **No** | `disabled` column and `setAdminDisabled()` exist but are unused; no route/service/UI; no audit event. |
| Owner can delete ordinary Admins | Yes (hard delete) | Works, but destroys audit actor attribution (`admin_audit_log.admin_id SET NULL`), reply authorship, and session rows via cascade. No soft-delete. |
| Owner can assign/revoke Admin permissions | **No** | No permission table; capabilities are a hardcoded function of role. |
| Owner can reset ordinary Admin passwords | **No API/UI** | Only CLI `npm run admin:password` (server filesystem access). Reset does not revoke existing sessions. No audit actor if run via CLI (`admin_id` = target admin). |
| Owner can revoke Admin sessions | **No API** | Indirectly by role change (hard delete) or deleting account. No list of active sessions, no per-session/per-admin revoke endpoint, no audit. |
| Owner can inspect Admin login history | **Partial** | Owner can read `admin_audit_log` filtered by action/date, but not by admin id or session; login history only inferred from actions; deleted admins become `Unknown`; no dedicated login-history query. |
| Owner can inspect audit logs | Yes | `GET /console/audit`, owner only. No target/actor filters, no pagination total, no tamper-evidence. |
| Owner can manage system-wide security settings | **Partial** | Email policy/overrides owner-only; email domain allowlist writes **any Admin**; session/cookie/TTL settings are env-only (acceptable); no security settings UI for admin policy/password rules. |
| Owner can manage all customer tickets | Yes | Both Owner and Admin can read/reply/status/reopen. |
| Owner can optionally use audited Admin impersonation | **No** | Nothing implemented; schema/audit not ready. |
| Admin can access only explicitly authorized functions | **No** | Implicit fixed role bundle; additionally email-domain writes available to Admin. |
| Admin cannot create or promote another Owner | Yes | `/admins` routes are owner-only; ordinary Admin receives 403. |
| Admin cannot manage Owner accounts | Yes (via API) | Only owner can call role/delete endpoints; no self-service admin management. Break-glass caveat applies to whoever holds the token. |
| Admin cannot change Owner security settings | **Partial** | Mail policy/overrides are owner-only; but ordinary Admin can change global email-domain allowlist. |
| Admin cannot bypass authorization checks | Mostly yes, **except** shared `ADMIN_TOKEN` grants owner-equivalent access; also `GET /tickets/:reference` mutates unread state on a read request (not a privilege bypass). |
| Owner sets Admin initial password on creation | **No** | `addAdmin` accepts no password; inserts unusable placeholder. |
| Only scrypt hash stored, no viewable password | Yes | `password_hash` not exposed by list API or any endpoint; scrypt only; no reversible storage. |
| Owner can never view existing Admin password | Yes | No plaintext exists; API returns no hashes. |
| Require password initialization/change on first login | **No** | No state field, no endpoint, no UI; email-code login always works. |
| Owner can reset password and revoke sessions | **Partial** | CLI reset exists without session revocation; no API. |
| Preserve email+password and code login without code login bypassing mandatory password setup | **Not met** | Code login and password login create identical full-privilege sessions, and there is no password-setup state to gate on. |

### 5.2 Additional security observations

1. **Default owner address in code**: `config.adminOwnerEmail` defaults to `nexoranta@gmail.com` if env unset. In any deployment where the env var is missing, that address is auto-created as owner at boot. Combined with re-seeding on every boot, deleting it is not durable.
2. **Break-glass token**: owner-equivalent and un-audited as a person (`admin_id` null). Owner-only actions performed via bearer produce audit rows with `admin_id = NULL`; `admin_created` detail lists new admin, but the actor is lost. `addTicketMessage` with `internal` visibility will hit the `feedback_replies` CHECK (`visibility='public' OR (author_kind='admin' AND admin_id IS NOT NULL)`) and fail with a DB error surfaced as 500.
3. **Audit actor loss on delete**: hard-deleting an admin nulls `admin_audit_log.admin_id`, `feedback_replies.admin_id`, `feedback_events.admin_id`, `email_policy.updated_by`, `email_policy_overrides.updated_by`, and `email_domain_allowlist.created_by/updated_by`. Historical provenance should be snapshotted at write time before any soft-delete/delete feature is built.
4. **Role/permission caching**: no server-side cache of role beyond the per-request join; frontend caches permissions only in component state from `/console/me`, refreshed on page load. Server is authoritative. Good baseline; keep it.
5. **Session fixation / rotation**: login always creates a fresh random session ID; no session ID rotation on privilege change is needed because sessions are deleted on role change. If permission grants change in future, either delete/revoke target sessions or rely on live permission lookup per request (preferred).
6. **No admin self password change**: there is no endpoint for an administrator to change their own password, and no password reset by email for administrators (only login codes). Introducing forced initial password change implies adding `POST /api/admin/auth/change-password` (current password required) and probably a session-level `must_change_password` gate.
7. **Email verification inconsistency**: code login sets `email_verified_at`; password login does not require it. If initial passwords are handed to an Admin before they verify their email, password login would work while `email_verified_at` is null. Define whether `email_verified_at` is required for password login or password setup (currently it is not enforced anywhere).
8. **No admin lockout counter** (unlike `users.failed_login_count` / `locked_until`); throttling is per IP + email in `rate_limits` only. Acceptable but relevant for brute-force policy.
9. **Legacy contact-message routes** remain on a separate bearer guard, with no audit and no role. They are a parallel admin surface not integrated with the console hierarchy.
10. **No `admin_sessions` cleanup job** in source; expired rows accumulate (minor hygiene).

---

## 6. Recommended Role and Permission Model

Keep the two role names for backward compatibility (`owner` | `admin`), and add explicit, DB-backed permissions for ordinary Admins.

### 6.1 Principals

- **Owner**: implicitly holds every permission; the only role allowed to manage administrators, owners, system security configuration, and to impersonate. Owner checks stay server-side (never trust frontend). Multiple Owners allowed by schema, but creating/promoting an Owner should be an explicit owner-only, audited, ideally re-authenticated action.
- **Admin**: holds **only** permissions explicitly granted in a new table. Default for newly created Admins should be either none or a clearly documented minimal set. For backward compatibility at migration time, existing Admin rows receive a baseline set equivalent to current console access, **excluding** `email_domains.manage` (tightening to Owner-only unless explicitly granted).
- **Break-glass token**: not a third role. Restrict to explicit break-glass mode: in production disable by default (`ADMIN_TOKEN=` / `ADMIN_TOKEN_ENABLED=false` is already the example), and when enabled map it to a dedicated auditable pseudo-principal (snapshot actor label, permission set, still no role escalation beyond owner recovery scope). Do not let it silently satisfy new owner-only management endpoints without explicit design; ideally restrict bearer to emergency read + owner recovery, or require migration to a real Owner account.

### 6.2 Permission catalogue (proposed keys)

Group permissions as stable strings so the router, `/me`, and UI share one vocabulary:

| Domain | Permission | Owner | Admin default at migration |
|---|---|---|---|
| Tickets | `tickets.read` | ✓ | ✓ |
| Tickets | `tickets.reply` | ✓ | ✓ |
| Tickets | `tickets.note` | ✓ | ✓ |
| Tickets | `tickets.status` | ✓ | ✓ |
| Users | `users.read` | ✓ | ✓ |
| Mail | `mail.read` | ✓ | ✓ |
| Mail | `mail.policy.manage` | ✓ | — |
| Email domains | `email_domains.read` | ✓ | ✓ |
| Email domains | `email_domains.manage` | ✓ | — (removes current excess access) |
| Admins | `admins.read` | ✓ | — |
| Admins | `admins.manage` | ✓ | — |
| Security | `admins.sessions.read` | ✓ | — |
| Security | `admins.sessions.revoke` | ✓ | — |
| Audit | `audit.read` | ✓ | — |
| Impersonation | `admins.impersonate` | ✓ | — (Owner-only by policy) |

Possible future granular keys (ticket per-type restrictions, users export, etc.) can be added without schema change.

### 6.3 Enforcement design

- Add `backend/src/services/adminPermissions.js` (or extend `adminManagement`) exposing:
  - `effectivePermissions(admin)` → `{ role, permissions: string[] }`; for `owner` returns all keys; for `admin` reads `admin_permissions` rows (and could later merge role presets).
  - `hasPermission(admin, key)`.
- Replace/extend `middleware/adminRoles.js`:
  - `requireAdmin(req, res, next)` — assert authenticated principal (existing).
  - `requireOwner(req, res, next)` — keep for owner-only operations.
  - `requirePermission(permissionKey)` — 403 `forbidden` when absent. Apply to every console route. For Owner-only functions, either `requireOwner` explicitly or require a permission that only Owner receives by role.
- `permissionsFor(role)` in `routes/adminConsole.js` must read from DB for admins (per-request query; no stale cache) and return either the existing arrays (compatible UI) or a flat array; update frontend types accordingly. Recommended: return `{ role, permissions: string[] }` plus optionally grouped compatibility view while UI migrates.
- Keep session model role-free; each request loads the admin row + permission set. This guarantees immediate effect of role/permission grants/revocations.
- Apply `requirePermission` to: ticket routes, users routes, mail read vs manage, email domains read vs manage, admins read/manage, audit read; add new guards for session list/revoke and password reset.

---

## 7. First Owner Bootstrap Strategy

**Current mechanism (evidence-based):**
- Every boot calls `ensureOwnerSeed()` with `ADMIN_OWNER_EMAIL` (or default fallback `nexoranta@gmail.com`). Signature: insert if missing, role `owner`, email verified, no usable password.
- CLI `set-admin-password.js` creates first account as owner when table empty or email equals configured owner address.

**Recommended target:**

1. **Do not auto-promote anyone in the migration.** Existing rows keep `role` exactly as stored. Existing `role='owner'` rows remain Owner; existing `role='admin'` rows remain Admin (with baseline grants, section 6.2). Rows with missing/legacy null email remain Admin, flagged for manual review (they cannot use the email-first login anyway).
2. **Bootstrap only through an explicit, audited path**, one of:
   - **Preferred: one-time CLI** `npm run admin:bootstrap-owner -- <email> [--username ...]`: requires a real hidden password (or env secret), creates (or promotes, with explicit `--promote` confirmation) one Owner with scrypt hash and `password_initialized_at`, `must_change_password=1` (optional), writes audit row `owner_bootstrapped` with actor label `"bootstrap"` and no secret. Refuses if any active Owner already exists unless `--force` with reason; never creates in response to a web request.
   - Or keep env seed but make it **first-boot only**: require explicit `ADMIN_BOOTSTRAP_OWNER_EMAIL` (no default email in production; fail startup or skip seeding when unset), only runs when `administrators` has zero rows, and never re-creates a deleted Owner. This removes the "deleted owner returns on restart" and "default gmail address becomes owner" risks.
3. **If exactly one existing `role='owner'` row exists**, treat that as the current Owner (the code seeded it); no migration change needed. If multiple, all remain Owners; Owner UI should show them and allow controlled demotion only under last-owner rules.
4. **If no Owner row exists** (e.g., an upgraded database created only through the CLI without owner email), do not guess from email/username. Require operator to run the bootstrap CLI/SQL and record evidence.
5. Verification SQL for operator (read-only) is in the Appendix; this audit did not execute it against `backend/data/dev.db`.

---

## 8. Admin Account Creation and Password Initialization Strategy

### 8.1 Recommended Owner-driven creation flow

1. Owner opens Administrators, enters email/username/display name, selects role (default `admin`; creating another Owner requires an explicit owner-only action and stronger confirmation/step-up).
2. Owner supplies an **initial password** in the create request (or the server generates a high-entropy temporary password shown once to the Owner?). Requirement says "Owner sets an initial password when creating an Admin account." Use owner-supplied initial password, validated with `validatePassword`, sent over HTTPS JSON body, hashed with scrypt on the server, never stored/returned/logged; response only says password was set. Never accept or display the password in list responses.
3. Server creates the account with `must_change_password = 1`, `password_initialized_at = now`, `password_updated_at = now`, `created_by_admin_id = owner.id`, status active. Audit `admin_created` with target id/email and role, **never the password**.
4. Admin signs in with email + the initial password (and optionally email code — see gating below). Session creation attaches `must_change_password` state (derived live from DB, not only session snapshot).
5. While `must_change_password = 1`, every authenticated endpoint except `GET /auth/me`, `POST /auth/change-password` (and maybe logout) returns `403 password_change_required` (or the session is marked restricted). **Verification-code login must not bypass this**: after a successful code verification, if the account requires password initialization/change, create a restricted session (same `must_change_password` gate) that can only set a new password (requiring the code-proven session; optionally require the initial password too if it was set). The user cannot reach tickets/admins/etc. until the password is changed.
6. `POST /api/admin/auth/change-password`: authenticated session (restricted or normal), requires current password (or for the first forced change, accepts the initial password), validates new password, rejects reuse of current password (verify against stored hash), updates hash + `password_updated_at`, clears `must_change_password`, updates `password_initialized_at` if null. **Revoke all other sessions for that admin** (keep current session, or force re-login; recommend revoke all others and rotate current session ID/CSRF). Audit `admin_password_changed` (no secrets).
7. Owner reset: `POST /api/admin/console/admins/:id/password` (owner + `admins.manage`, not self-service target for owners; cannot reset another Owner unless policy allows — requirement says ordinary Admin). Owner supplies new temporary password or server generates one shown once; sets scrypt hash, `must_change_password=1`, revokes all target sessions, audits `admin_password_reset` with actor Owner id and target id, never password. Path for user-provided `password_change_required`.
8. Admin self password change (post-initialization): same `change-password` endpoint with current password required; audit `admin_password_changed`; revoke other sessions.

### 8.2 Schema support (migration 008 proposal)

`administrators` additions:
- `password_initialized_at TEXT` (NULL = never had a usable password)
- `must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1))`
- `password_updated_at TEXT`
- `disabled_at TEXT`, `disabled_by_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL`, `disabled_reason TEXT` (or `status` + timestamps; see section 11)
- `created_by_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL`
- optional `deleted_at TEXT` for soft delete.

Backfill for existing rows:
- Existing rows with usable scrypt hashes: `password_initialized_at = COALESCE(password_updated_at, updated_at)`; `must_change_password = 0` (do not lock existing operators out).
- Placeholder `random$...` rows: `password_initialized_at = NULL`, `must_change_password = 0` initially, but **decide enforcement**: to satisfy the requirement without breaking existing owner access, either force only newly created/reset Admins (recommended transitional rule) or force all accounts without a usable password on next login (requires flow readiness; Owner seeded without password would be forced to set one, which is desirable but needs UI ready). The implementation plan should make this explicit.

### 8.3 Login path gating (critical)

- `loginWithPassword`: after verifying credentials, load the live admin row and create session with `must_change_password` derived; restricted routes enforced per request from DB (so clearing the flag takes effect immediately).
- `verifyAdminCode`: same; the code proves email ownership, not password possession. If `must_change_password` is set, the session stays restricted to the change-password flow. It must not grant normal API access, and `/auth/me` should include `mustChangePassword` so the frontend can route to the change screen.
- The existing `email_verified_at` should be considered: either require it before password login or accept that Owner-provided initial passwords work before first code verification. Document chosen behavior; currently `email_verified_at` is not enforced in `loginWithPassword`.

---

## 9. Session Revocation Strategy

1. **Keep live lookup** of admin status/role/permissions on every request (already role-live). Add `status`/`disabled` checks already present.
2. **Soft revocation** instead of hard delete: use existing `revoked_at`; extend with `revoked_by_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL`, `revoke_reason TEXT` (e.g., `logout`, `password_reset`, `role_change`, `admin_suspended`, `admin_deleted`, `security_model_upgrade`, `impersonation_ended`). Never hard-delete session rows merely for role changes; only prune expired rows by scheduled cleanup (careful with audit retention).
3. **Triggers for revocation**:
   - Logout: revoke current session (already).
   - Role change: revoke all target sessions (replace `deleteSessionsForAdmin`).
   - Password reset by Owner: revoke all target sessions, including current ones; new login required.
   - Admin self password change: revoke all *other* sessions; optionally rotate current session token/CSRF (reissue cookie) or force re-login.
   - Suspend Admin: set disabled/status suspended + revoke all sessions immediately; restore does not restore sessions.
   - Delete Admin (soft delete recommended): revoke all sessions; keep row for audit or snapshot actor; prevent login. If hard delete is retained, cascade deletes sessions (current) but audit attribution must be snapshotted first.
   - Permission grant/revoke: because permissions are read live, changes take effect immediately; optionally revoke target sessions only for high-risk downgrades if desired, but not required. If frontend caches permissions from `/me`, it will refresh on next load; server denies regardless.
4. **Session management APIs (new)**:
   - `GET /api/admin/console/admins/:id/sessions` (owner / `admins.sessions.read`) — list id prefix (not full token), created/last seen/expiry/ip_hash/user_agent/auth_method/revoked_at.
   - `DELETE /api/admin/console/admins/:id/sessions` and `DELETE /api/admin/console/admins/:id/sessions/:sessionId` (owner / `admins.sessions.revoke`) — soft-revoke; audit `admin_sessions_revoked`.
   - Optional Owner "revoke all admins" break-glass not recommended (last-owner self guard).
5. **Audit actor snapshots**: to let Section 9 work without losing attribution, add `actor_email`/`actor_username`/`actor_role` snapshot columns (or JSON detail snapshot) written at audit time in `admins.js::insertAudit` / `services/audit.js`, and carry `session_id` into audit rows. Avoid relying on live join after deletion. Same snapshot approach for `feedback_replies` if hard delete remains.
6. **Expiry hygiene**: run `deleteExpiredSessions()` on a schedule or lazily; ensure `revoked_at` rows are retained long enough for audit/incident work (e.g., 30–90 days) before purge.
7. **Cookie/session lifetime**: consider reissuing cookie Max-Age on touch if sliding sessions are intended; otherwise document the 12 h hard cookie expiry. For impersonation, use a short absolute TTL (section 10).

---

## 10. Impersonation Architecture (Design Only — Not Implemented)

Goal: audited, temporary Owner → ordinary Admin impersonation; actual actor remains Owner; target Admin recorded separately; never used for Owners; never allows privilege escalation beyond the target's own permissions (and should exclude password/security/admin-management operations unless explicitly permitted).

### 10.1 Data model (migration 008 or separate 009)

Option A (recommended): dedicated table + session link.
- `admin_impersonations`:
  - `id INTEGER PRIMARY KEY AUTOINCREMENT`
  - `owner_admin_id INTEGER NOT NULL REFERENCES administrators(id) ON DELETE RESTRICT` (actual actor; keep even if later deleted by restricting or snapshot)
  - `target_admin_id INTEGER NOT NULL REFERENCES administrators(id) ON DELETE RESTRICT`
  - `session_id TEXT NOT NULL REFERENCES admin_sessions(id) ON DELETE CASCADE` (the impersonation session ID digest)
  - `reason TEXT NOT NULL` (short, required, validated)
  - `read_only INTEGER NOT NULL DEFAULT 0 CHECK (read_only IN (0,1))`
  - `started_at TEXT NOT NULL DEFAULT (datetime('now'))`
  - `expires_at TEXT NOT NULL` (short TTL, e.g., 15–30 min)
  - `ended_at TEXT`, `ended_by_admin_id INTEGER`, `end_reason TEXT`
  - `ip_hash TEXT`, `user_agent TEXT`
  - Indexes: `(owner_admin_id, started_at DESC)`, `(target_admin_id, started_at DESC)`, `(session_id)`, partial index active where `ended_at IS NULL`.
- `admin_sessions` additions:
  - `auth_method TEXT NOT NULL DEFAULT 'password' CHECK (auth_method IN ('password','code','bearer','impersonation'))` (backfill existing rows to `'password'` is inaccurate; use `'legacy'` or nullable default; choose carefully in implementation)
  - `impersonator_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL` (set only for impersonation sessions; `admin_id` remains the target Admin for effective permission lookup)
  - `must_change_password` is not needed on session if read live from DB; store nothing stale.
- `admin_audit_log` additions: `actor_admin_id` stays `admin_id` (actual actor = Owner for impersonation) **or** keep `admin_id` as actual actor and add `effective_admin_id` (target) / `impersonation_id`; requirement says actual actor remains Owner and target recorded separately. Recommended: `admin_id` = Owner (actual), add `effective_admin_id INTEGER` = target Admin, `impersonation_id INTEGER`, `session_id TEXT`, plus actor snapshots. For normal actions `effective_admin_id` NULL and `admin_id` = actor. Downside: ticket replies need `admin_id` to be the Admin whose name is shown; use target as `effective_admin_id` and display "Admin X (impersonated by Owner Y)" or store owner as `admin_id` and effective as target; decide one convention and document it consistently. Alternative simpler convention: `admin_id` = target Admin (for attribution of actions) and `impersonator_admin_id` = Owner; the requirement "actual actor must remain the Owner; target recorded separately" is satisfied if both are recorded. Choose the convention that makes audit queries unambiguous: log both `actor_admin_id` (Owner) and `effective_admin_id` (target) columns and keep `admin_id` = actor for backward compatibility, while ticket replies store the effective admin in `admin_id` plus new `actor_admin_id` column. This needs a clear migration note; avoid ambiguous reuse.

### 10.2 Session mechanics

- Start: Owner-only endpoint `POST /api/admin/console/admins/:id/impersonate` with `reason` (required), optional `readOnly: true`, optional short duration bounded by policy (e.g., max 30 min). Owner must be currently authenticated (session, CSRF, ideally recent password re-auth). Creates a **new** session row (`admin_id = targetAdmin.id`, `impersonator_admin_id = owner.id`, `auth_method='impersonation'`, separate cookie or same cookie name — recommend same `nexora_admin` cookie replaced after storing an owner recovery identity server-side so ending impersonation returns to Owner without re-login; simplest secure approach: swap cookie to an impersonation session and keep an "owner return" mapping server-side; or use a distinct cookie/path segment. Do not overwrite Owner session row). Issue new session token + CSRF token; revoke/retire old token if swapped.
- Effective permissions: compute from **target Admin's grants**, intersect with Owner's own permissions (Owner has all). Never elevate target to Owner. Deny `admins.manage`, password resets, role changes, session revocation, email-domain/security changes during impersonation by policy; if `readOnly`, deny all non-GET. Never allow impersonating another Owner (`target.role === 'owner'` → 403).
- TTL: absolute short expiry (e.g., 15–30 min), no extension beyond cap; ending via `POST /api/admin/console/impersonation/end` revokes the impersonation session, marks `admin_impersonations.ended_at`, restores Owner session token if swap design, audits `impersonation_ended`.
- Audit: start/end and **every** action taken while impersonating must be auditable as Owner acting on target. Either enrich the existing `audit()` helper to read `req.impersonation` and write actor + target + impersonation id, or have every action log detail context. Also audit read access? At minimum mutations and sensitive reads; policy decision.
- UI: persistent banner "Viewing as <Admin> — started by <Owner>, expires in mm:ss", with End button; hide Owner-only nav; no password/security pages; clearly styled.
- Security controls: CSRF token still required on writes (session principal); Origin allowlist unchanged; rate limits same; disabled/suspended target rejects new impersonation and ends existing; Owner deletion/suspension ends all impersonations; permission changes to target apply live to impersonation session.
- Never implement impersonation via shared password/cookie theft or role change; always a separate audited session.

---

## 11. Migration Plan and Backward Compatibility

### 11.1 Classification of existing accounts

Classification must be evidence-based, not email-guessing:
- `role = 'owner'` → Owner (already distinct role; no promotion needed).
- `role = 'admin'` → Admin. Grant baseline permissions matching current effective access (section 6.2), **excluding** `email_domains.manage` unless the Owner explicitly regrants it.
- `disabled = 1` → suspended (no such rows may exist if no API set it, but preserve).
- Missing/legacy email (if any) → Admin with no grants until fixed; cannot log in by email-first flow anyway.
- **Do not auto-promote** any account based on `ADMIN_OWNER_EMAIL`, username, or "first row". If no `owner` row exists, operator runs bootstrap CLI to create one.
- This audit did not query the live `backend/data/dev.db`; run the appendix query in read-only mode to confirm counts before implementation.

### 11.2 Migration 008 proposal (additive, idempotent via migration runner)

1. `ALTER TABLE administrators ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0 CHECK (must_change_password IN (0,1));`
2. `ALTER TABLE administrators ADD COLUMN password_initialized_at TEXT;`
3. `ALTER TABLE administrators ADD COLUMN password_updated_at TEXT;`
4. `ALTER TABLE administrators ADD COLUMN disabled_at TEXT;`
5. `ALTER TABLE administrators ADD COLUMN disabled_by_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL;`
6. `ALTER TABLE administrators ADD COLUMN disabled_reason TEXT;`
7. `ALTER TABLE administrators ADD COLUMN created_by_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL;`
8. Optional `deleted_at` / `status` (choose one lifecycle model; if using `status`, backfill from `disabled` and keep `disabled` for compatibility or migrate code fully; adding `status` without dropping `disabled` risks dual truth — recommend keeping `disabled` as the single flag plus `disabled_at/by/reason`, and `deleted_at` for soft delete if adopted).
9. Create `admin_permissions (admin_id INTEGER NOT NULL REFERENCES administrators(id) ON DELETE CASCADE, permission TEXT NOT NULL, granted_by_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL, granted_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (admin_id, permission))`; check permission format in app layer.
10. `ALTER TABLE admin_sessions ADD COLUMN revoked_by_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL; ADD COLUMN revoke_reason TEXT; ADD COLUMN auth_method TEXT; ADD COLUMN impersonator_admin_id INTEGER REFERENCES administrators(id) ON DELETE SET NULL;` (nullable/default handling: leave `auth_method` NULL for legacy or set `'legacy'` in a guarded UPDATE; avoid CHECK if legacy backfill is uncertain).
11. `ALTER TABLE admin_audit_log` add `actor_email TEXT`, `actor_username TEXT`, `actor_role TEXT`, `session_id TEXT`, `effective_admin_id INTEGER`, `impersonation_id INTEGER` (as needed per section 10; at minimum actor snapshot columns).
12. Create `admin_impersonations` (section 10) if implementing in same migration, or defer to phase 4 migration 009 to keep 008 focused.
13. Backfill in migration SQL (data-only, deterministic):
    - `password_initialized_at = updated_at` where `password_hash LIKE 'scrypt$%'`; leave NULL for `random$%`.
    - Baseline grants per admin: insert permission keys listed as Admin baseline into `admin_permissions` for all existing `role='admin'` rows (owner doesn't need rows; computed all). If policy decides email-domain manage removed, do not seed it.
    - Do not alter roles or emails; do not create owners in SQL.
14. Update `database/index.js` `MIGRATIONS` (version 8) and `inspectSchema().expected` with new tables. Update schema tests expecting latest version; existing tests assert migrations are idempotent and latest version.

### 11.3 Existing sessions / invalidation

- Schema-only change does not require invalidating sessions because role and (new) permissions are read per request from DB.
- Before/at permission enforcement rollout, frontend caches old permissions only in component state; server returns 403 for newly denied actions; acceptable but UX error. Recommend at cutover: soft-revoke **all ordinary Admin sessions** with `revoke_reason='security_model_upgrade'` (and optionally all sessions) to force re-login and receive updated `/me` capabilities; Owner sessions may remain. This is a deliberate security-event revocation, not a schema requirement. It will log users out; coordinate with deployment.
- Existing seeded owner with `random$...` hash: if enforcing mandatory password setup for placeholder accounts immediately, the Owner will be forced to set a password on next login. If not yet ready, phase it: enforce for newly created/reset Admins first, then for all `password_initialized_at IS NULL` accounts once change-password UI exists.

### 11.4 Tests and frontend changes needed

- Backend tests currently covering these behaviors: `admin-auth.test.js` (owner seed, code login, CSRF, origin, logout), `admin-password-login.test.js` (password flows, decoy, CLI creation), `admin-permissions.test.js` (role boundaries, bearer owner-equivalent, disabled session), `admin-management.test.js` (owner-only admin mgmt, last owner, audit), `admin-mail.test.js`, `admin-tickets.test.js`, `adminDisabled.test.js`, `email-domain-allowlist.test.js`, `schema.test.js`, `schema-username-unique.test.js`. All will need updated expectations for permission checks, seeded grants, email-domain owner restriction, audit snapshots, and new endpoints.
- Frontend: `src/api/admin.ts` types (`AdminPermissions` becomes permission list), `AdminLayout.tsx` nav filtering, `AdminAdmins.tsx` new actions, `AdminLogin.tsx` / new forced change-password page, `App.tsx` routing, `AdminAudit.tsx`/`AdminEmailDomains.tsx` visibility; corresponding Vitest suites (`admin.test.ts`, `AdminAdmins.test.tsx`, `AdminLogin.test.tsx`, `AdminEmailDomains.test.tsx`, etc.).
- Backward compatibility risks:
  - Existing admins losing `email_domains.manage` will see 403; intended tightening, must be communicated/regranted per Owner.
  - Old frontend with new backend: `/console/me` permissions shape change breaks nav; deploy frontend and backend together or keep a compatible `permissions` object shape.
  - Mandatory password change could lock out existing placeholder accounts if enabled before change-password flow ships; stage carefully.
  - Audit `admin_id` semantics change if adding `effective_admin_id`; keep existing fields backward-compatible for old queries.
  - Removing re-seeding/`ADMIN_OWNER_EMAIL` default changes deploy behavior: ensure production has an Owner before disabling seed, or document bootstrap step clearly.

---

## 12. Recommended Implementation Stages

1. **Stage 0 — Decisions & evidence**: confirm live admin inventory with read-only query; decide multiple-Owner policy, whether email-domain management becomes Owner-only, whether existing placeholder Admins are forced to set a password immediately or phase 2, and Break-glass policy.
2. **Stage 1 — Data model & permissions foundation**: migration 008 (admin columns, `admin_permissions`, audit snapshot columns, session revoke fields), repositories (`admins.js`, new `adminPermissions.js`), permission service, baseline backfill, audit actor snapshots; tests for migration/upgrade and permission computation. Do not change endpoints yet or introduce enforcement behind a flag if preferred.
3. **Stage 2 — Backend enforcement & lifecycle APIs**:
   - `requirePermission` middleware; wire all console routes; add owner guards to email-domain mutations; keep `/me` returning server-computed permissions.
   - Owner admin lifecycle: suspend/restore, soft delete option, password set/reset endpoints, session list/revoke endpoints, self change-password + `must_change_password` gating (including code-login restriction).
   - Harden seeded owner: no re-seed after deletion, explicit bootstrap; tighten/disable break-glass token; add audit for legacy routes or retire them.
   - Tests: role/permission boundary, cross-admin access denial, CSRF/Origin unchanged, password flows, session revocation, last-owner rules, no secret leakage.
4. **Stage 3 — Frontend**: permission-driven nav/routes + 403 handling, forced password setup/change screen, admin management actions (suspend/restore/reset password/revoke sessions), audit actor display, login flow messaging; update Vitest suites.
5. **Stage 4 — Impersonation**: migration for `admin_impersonations` and audit fields if not in 008; owner-only start/end APIs; restricted permissions/read-only; short TTL; session swap/restore; banner UI; comprehensive audit and tests; never allow impersonating Owners or security mutations unless explicitly designed.
6. **Stage 5 — Cleanup & rollout**: controlled soft-revocation of Admin sessions at cutover (optional but recommended), deploy documentation (bootstrap owner, permission matrix, break-glass), remove legacy bearer reliance where possible, post-deploy verification.

---

## 13. Exact Files Likely to Require Modification

(Planning only — none modified in this audit.)

### Backend

| File | Expected change |
|---|---|
| `backend/src/database/migrations/008_admin_hierarchy.sql` (new) | Add `administrators` lifecycle/password columns, `admin_permissions`, `admin_impersonations` (or split 009), session revoke/impersonation columns, audit snapshot columns; backfill baseline grants and password initialization timestamps. |
| `backend/src/database/index.js` | Register migration 8 (+9) in `MIGRATIONS`; add new tables to `inspectSchema().expected`. |
| `backend/src/repositories/admins.js` | Select/insert/update new columns; soft revoke helpers (`revokeSessionsForAdmin`, `listSessionsForAdmin`); session insert fields (`authMethod`, `impersonatorAdminId`); audit insert snapshots/session/effective fields; avoid hard-deleting audit attribution. |
| `backend/src/repositories/adminPermissions.js` (new) | CRUD for `admin_permissions` (list, grant, revoke, list all). |
| `backend/src/repositories/adminImpersonations.js` (new, Stage 4) | Create/end/find active impersonation rows. |
| `backend/src/services/adminAuth.js` | Seeding policy (no re-create/default), session creation with `authMethod`/impersonation context, password login gating for `must_change_password`, change-password/reset-password services, code login restricted-session behavior, session revocation helpers. |
| `backend/src/services/adminManagement.js` | `addAdmin` with initial password + `must_change_password`, `created_by`; `changeAdminRole` soft-revokes instead of hard delete; `removeAdmin` soft-delete/attribution; suspend/restore; list/reset password; session list/revoke; permission grant/revoke; list admins richer fields. |
| `backend/src/services/adminPermissions.js` (new) | Permission catalogue constants, effective permission computation, role permission checks. |
| `backend/src/services/audit.js` | Snapshot actor identity/role, session id, effective admin/impersonation id on audit writes. |
| `backend/src/middleware/adminRoles.js` | Add `requirePermission(key)`; keep `requireAdmin`/`requireOwner`; likely add helpers for impersonation restrictions. |
| `backend/src/middleware/adminSession.js` | Load active admin/permission context; handle impersonation sessions (effective target, actor Owner), `authMethod`, disabled/suspended checks, CSRF unchanged; consider bearer restrictions. |
| `backend/src/routes/adminAuth.js` | Add change-password endpoint; optionally session endpoint response fields (`mustChangePassword`); ensure code login cannot bypass; enforce rate limits on new password endpoints. |
| `backend/src/routes/adminConsole.js` | Replace/expand `permissionsFor` with DB-backed permissions; add `requirePermission` to every route; add owner guard to email-domain mutations; add admin suspend/restore/password/sessions/permissions routes; add impersonation start/end (Stage 4); audit new actions. |
| `backend/src/routes/admin.js` | Legacy contact-message bearer routes: restrict/retire or align with new owner policy and audit; update if break-glass model changes. |
| `backend/src/app.js` | Replace unconditional `ensureOwnerSeed()` with first-boot/explicit bootstrap semantics. |
| `backend/src/config/index.js` | Remove/guard default owner email fallback; add admin security config (initial password policy, impersonation TTL, break-glass posture) as needed. |
| `backend/scripts/set-admin-password.js` | Align with new CLI/bootstrap policy, audit actor semantics, session revocation on reset, password initialization flags. |
| `backend/scripts/bootstrap-owner.js` (new) | One-time explicit Owner bootstrap with hidden password and audited action. |
| `backend/src/utils/credentials.js` / `validation.js` / `password.js` | Reuse validation for initial/reset password; minor additions if password history/rotation policy is introduced. |
| Tests | `test/admin-auth.test.js`, `admin-permissions.test.js`, `admin-management.test.js`, `admin-password-login.test.js`, `admin-mail.test.js`, `admin-tickets.test.js`, `adminDisabled.test.js`, `email-domain-allowlist.test.js`, `schema.test.js`, `schema-username-unique.test.js`; new tests for permissions, suspension, password init/reset, session revocation, impersonation, migration upgrade from v7. |

### Frontend

| File | Expected change |
|---|---|
| `src/api/admin.ts` | New permission types/shape, admin lifecycle endpoints (suspend/restore/reset password), session endpoints, change-password endpoint, impersonation endpoints/types, `mustChangePassword` state; error codes for new failures. |
| `src/components/admin/AdminLayout.tsx` | Permission-driven nav (new keys), impersonation banner, forced password-change redirect. |
| `src/pages/admin/AdminAdmins.tsx` (+ `.test.tsx`) | Suspend/restore, reset password, revoke sessions, permission grants, create with initial password, owner/self guards. |
| `src/pages/admin/AdminLogin.tsx` (+ `AdminLogin.test.tsx`) | Handle `mustChangePassword` / restricted session responses; link to change-password flow. |
| `src/pages/admin/AdminChangePassword.tsx` (new) | Forced initial setup / self change form. |
| `src/pages/admin/AdminImpersonation*.tsx` or components (new, Stage 4) | Owner start flow and active impersonation banner/end control. |
| `src/pages/admin/AdminAudit.tsx`, `AdminMail.tsx`, `AdminEmailDomains.tsx`, `AdminTickets.tsx`, `AdminUsers.tsx` | Permission-aware rendering, actor/target display, owner-only controls, new audit fields. |
| `src/App.tsx` | Route guard for forced password change; any new admin routes. |
| `src/api/admin.test.ts` | Update mocked shapes and add coverage for new endpoints. |

### Documentation / operations

| File | Expected change |
|---|---|
| `docs/NEXORA_OWNER_ADMIN_ARCHITECTURE_AUDIT.md` | This audit (created). |
| Deployment docs / env examples (`deploy/env.production.example`, `backend/.env.example`) | Document bootstrap-owner procedure, removal/guard of default owner email, break-glass token posture, permission matrix. |
| `backend/README.md` or admin runbook | Admin creation/password reset/suspension/session revoke/impersonation operations. |

---

## Appendix A — Read-Only Verification Queries (Not Executed Here)

To confirm the live classification without modifying the database, run against a **read-only copy** (or SQLite read-only mode) — never point a write-capable process at production for this audit:

```sql
-- Schema version and table check
PRAGMA user_version;

-- Role/status inventory (no secrets; avoid selecting password_hash)
SELECT id, email, username, role, disabled,
       (password_hash LIKE 'scrypt$%') AS has_real_password,
       (email_verified_at IS NOT NULL) AS email_verified,
       created_at, last_login_at
  FROM administrators
 ORDER BY id;

-- Owner count and disabled counts
SELECT role, disabled, COUNT(*) AS n
  FROM administrators
 GROUP BY role, disabled;

-- Active/revoked session counts per administrator (no tokens stored anyway)
SELECT admin_id,
       SUM(CASE WHEN revoked_at IS NULL AND expires_at > datetime('now') AND max_expires_at > datetime('now') THEN 1 ELSE 0 END) AS live_sessions,
       COUNT(*) AS total_sessions
  FROM admin_sessions
 GROUP BY admin_id;
```

## Appendix B — Audit Action Vocabulary (Current)

`admin_login_code_sent`, `admin_login`, `admin_password_login`, `admin_password_created`, `admin_password_reset`, `admin_logout`, `admin_created`, `admin_role_changed`, `admin_deleted`, `ticket_reply`, `ticket_note`, `ticket_status`, `ticket_reopen`, `email_policy_updated`, `email_override_updated`, `email_override_removed`, `email_domain_added`, `email_domain_removed`.

(New actions proposed for later phases: `admin_suspended`, `admin_restored`, `admin_sessions_revoked`, `admin_password_changed`, `admin_permissions_changed`, `impersonation_started`, `impersonation_ended`, `owner_bootstrapped`.)

---

## Audit Scope Confirmation

- Only this report file (`docs/NEXORA_OWNER_ADMIN_ARCHITECTURE_AUDIT.md`) was created.
- No application source code, tests, configuration, migrations, scripts, or database files were modified.
- No migrations were run; no accounts were created or promoted; no emails were sent; no production settings were accessed; no commit, push, merge, or deployment was performed.
- `.workbuddy/` and unrelated existing audit reports were not modified.
