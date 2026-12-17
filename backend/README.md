# Nexora API

Backend for the Nexora website: the contact form, the feedback / support
centre, and Resend-backed email verification. Express + SQLite, served over an
InstaBox published HTTPS port.

## What it does

### Contact form

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /api/contact/token` | none | Signed timestamp for anti-bot submit timing |
| `POST /api/contact` | `emailProofToken` in body | Accept a contact submission; proof is mandatory |

### Feedback & support centre (visitor)

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /api/feedback/types` | none | Feedback types and field limits for the UI |
| `GET /api/feedback/token` | none | Anti-bot token (purpose-bound to `feedback`) |
| `POST /api/feedback` | `emailProofToken` when `email` is present | Create a ticket; returns `reference` + `accessToken` once |
| `POST /api/feedback/lookup` | credentials in body | Fetch a ticket and its public thread |
| `POST /api/feedback/reply` | credentials in body | Add a visitor message |

### Email verification

| Endpoint | Auth | Purpose |
|---|---|---|
| `POST /api/auth/email/send-code` | none | Email a 6-digit code via Resend |
| `POST /api/auth/email/verify-code` | none | Verify the code, receive `emailProofToken` |

**Flow.** `send-code` validates the address and its provider domain, reserves a
quota slot in `email_send_log`, invalidates any live code, inserts a new hashed
code, then calls Resend. `verify-code` compares hashes in constant time, burns
the code after 5 wrong attempts, consumes it atomically on success, and returns
a signed proof token bound to that address (15-minute lifetime).

**Limits.** Codes are 6 digits, valid 10 minutes, single-use, at most 5 wrong
attempts, one resend per 5 minutes and 3 sends per address per UTC day. A failed
provider call still consumes the daily slot. Per-IP send/verify ceilings are
also enforced by `rate_limit` rows.

**Error codes.** `validation_failed`, `EMAIL_DOMAIN_NOT_SUPPORTED`,
`rate_limited` (with `retryAfterSeconds`), `email_delivery_failed`,
`email_not_configured`, `invalid_code`, `code_expired`, `code_already_used`,
`code_invalidated`, `unsupported_media_type`, and from `/api/contact`:
`email_verification_required`, `email_verification_invalid`,
`email_verification_expired`. Failure bodies never include the code, remaining
attempts, provider text, stack traces, or the proof token itself. The same
three `email_verification_*` codes are also returned by `/api/feedback` when a
ticket carries an email address.

**Proof token.** `emailProofToken` is signed with `FORM_SECRET`, bound to the
normalised address, and verifiable with `verifyEmailProofToken()`. `POST
/api/contact` **requires** it; `POST /api/feedback` requires it whenever an
`email` was supplied, and checks it against the validated/normalised address
before writing a row. Anonymous feedback tickets remain supported for backward
compatibility. A client-supplied `verified: true` / `emailVerified: true` field
is ignored. The token is not one-time-use: the verification code is single-use,
but the stateless proof can be replayed until it expires. See "Pending
decisions" for the migration path.

**Ticket access model.** A ticket is reached with two independent secrets:
a human-readable `reference` (`NX-8K3M4Q7T`) and a 32-byte `accessToken`
shown exactly once at creation. The server stores only `sha256(accessToken)`,
never the token itself. The credential pair is sent in the request body rather
than the URL so it cannot land in access logs, proxy caches or `Referer`
headers. A wrong reference and a wrong token produce an identical `404`.

Internal notes live in the same `feedback_replies` table but are filtered out
by SQL (`visibility = 'public'`) on every visitor-facing query.

The visitor frontend keeps the credential pair in `sessionStorage` for the
current tab so a refresh restores the lookup. A reply reopens a `waiting`,
`resolved` or `closed` ticket at the service layer; the frontend deliberately
disables replies once a ticket is `closed`, so the UI requires a new ticket
instead.

### Admin (legacy)

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /api/admin/messages` | Bearer | Paginated contact message list |
| `GET /api/admin/messages/:id` | Bearer | Full message |
| `PATCH /api/admin/messages/:id` | Bearer | Update `status` (new / read / archived) |

These routes answer `503` unless BOTH `ADMIN_TOKEN` is non-empty and
`ADMIN_TOKEN_ENABLED=true` (disabled by default). They are a legacy
contact-message-only channel: the token carries no administrator database
identity, role or Owner authority, is never accepted by `/api/admin/auth/*` or
`/api/admin/console/*`, and cannot bypass CSRF/Origin checks. The console below
is the only administrative path; recovery is the explicit Owner bootstrap CLI.

### Admin console (session-based)

| Endpoint | Auth | Purpose |
|---|---|---|
| `POST /api/admin/auth/send-code` | whitelisted email | One-time 6-digit login code |
| `POST /api/admin/auth/verify-code` | code | Consume code, create session + CSRF token |
| `POST /api/admin/auth/password` | whitelisted email | Password sign-in (where a password exists) |
| `GET /api/admin/auth/me` | session | Current identity and permissions |
| `POST /api/admin/auth/change-password` | session + CSRF | Self password change / forced initial-password change |
| `POST /api/admin/auth/logout` | session + CSRF | Revoke session |
| `GET /api/admin/console/me` | session | Identity + live effective permission keys |
| `GET /api/admin/console/dashboard` | `dashboard.view` | Ticket/mail aggregates, recent activity |
| `GET /api/admin/console/tickets[/:reference]` | `tickets.view` | List/filter/search tickets, detail incl. internal notes |
| `POST /api/admin/console/tickets/:reference/reply` | `tickets.reply` / `tickets.note` + CSRF | Public reply or internal note |
| `PATCH /api/admin/console/tickets/:reference/status` | `tickets.close` + CSRF | Guarded status transition |
| `POST /api/admin/console/tickets/:reference/reopen` | `tickets.close` + CSRF | Reopen a closed ticket |
| `GET /api/admin/console/users`, `GET /api/admin/console/users/:email/history` | `users.view` | Aggregate contact data |
| `GET /api/admin/console/mail` | `mail.view` | Policy, overrides, send ledger |
| `PATCH /api/admin/console/mail/policy`, `PUT/DELETE /mail/overrides` | **Owner** (`mail.manage`) + CSRF | System-wide mail policy |
| `GET /api/admin/console/admins[/:id]` | `admins.view` | Administrator list / account detail |
| `GET /api/admin/console/admins/:id/permissions` | **Owner** + session | View an Admin's grants + permission catalogue |
| `PUT /api/admin/console/admins/:id/permissions` | **Owner** + CSRF | Atomically grant/revoke an Admin's permissions |
| `POST /api/admin/console/admins` | **Owner** (`admins.manage`) + CSRF | Create ordinary Admin with initial password (shown once) |
| `POST /api/admin/console/admins/:id/password` | **Owner** (`admins.manage`) + CSRF | Reset Admin password, revoke sessions, force change |
| `PATCH /api/admin/console/admins/:id/status` | **Owner** (`admins.manage`) + CSRF | Suspend / restore Admin |
| `POST /api/admin/console/admins/:id/sessions/revoke` | **Owner** (`admins.sessions.revoke`) + CSRF | Revoke all active sessions of an Admin |
| `PATCH /api/admin/console/admins/:id/role` | **Owner** (`admins.manage`) + CSRF | Change role, revoke sessions |
| `DELETE /api/admin/console/admins/:id` | **Owner** (`admins.manage`) + CSRF | Soft-delete Admin (history preserved) |
| `GET /api/admin/console/email-domains` | `email_domains.view` | Read the registration domain allowlist |
| `POST/DELETE /api/admin/console/email-domains` | **Owner** (`email_domains.manage`) + CSRF | Add/remove allowlisted domains |
| `GET /api/admin/console/audit` | `audit.view` | Privileged-action log |

**Authentication.** Only addresses present in `administrators.email` can
request a code. Codes live in `admin_login_codes` with a distinct hash domain;
visitor `emailProofToken` and `email_verification_codes` are never accepted.
Login creates a random session token (only its SHA-256 is stored) delivered in
an `HttpOnly`, `Secure` in production, `SameSite=None` (cross-site SPA) cookie
scoped to `/api/admin`. Idle expiry is extended on use, absolute expiry is not.
Every cookie-authenticated write requires `X-CSRF-Token` and an allowed Origin.
Logout revokes the row; role changes revoke all sessions for that admin.

**Permissions (Phase 3).** Every console route checks a fixed server-side key
via `requirePermission`; `GET /console/me` returns the live effective key list.
Owner holds every key by role alone (no grant rows). Ordinary Admins receive a
narrow, enumerated baseline (`dashboard.view`, `tickets.view/reply/note/close`,
`users.view`, `mail.view`, `email_domains.view`); all other operations are
denied until an Owner grants them. `tickets.manage` implies the other ticket
keys. Keys marked Owner-only (`mail.manage`, `email_domains.manage`,
`admins.manage`, `admins.sessions.revoke`, `audit.export`) can never be granted,
even if a grant row is inserted manually. The Owner can view and replace an
ordinary Admin's grants through `/console/admins/:id/permissions`; changes are
read from the database on every request and take effect immediately. Only Owner
routes can create admins (always role `admin`, with an Owner-chosen initial
password stored only as a scrypt hash), reset passwords, suspend/restore,
revoke sessions or soft-delete accounts; Owner accounts are protected from
those lifecycle operations. Newly created or Owner-reset
accounts carry `must_change_password` and are restricted to `/auth/me`,
`/auth/change-password` and `/auth/logout` — for both password and email-code
sign-in — until the password is changed. The last active owner cannot be
demoted or deleted; self-demotion and self-deletion are refused. All
role/policy/ticket mutations write an audit row; no code, token or API key is
ever stored in audit metadata.

**Email policy.** Migration 004 seeds defaults of 3 sends/address/day, 300 s
cooldown, 10 sends/IP/hour, no global cap and sending enabled. Policy is read
from SQLite on every send, so Owner changes take effect without a restart.
Per-address overrides can raise the daily cap (`NULL` = unlimited) or shorten
the cooldown (`NULL` = use the global value); the IP limiter and global pause
are never overridden. The old automatic `ADMIN_OWNER_EMAIL` seeding and
exception are retired: no Owner is created on startup. Existing override rows
in an already-initialized database remain in effect, and operators can add or
remove per-address exceptions through the Owner-only override routes.

**Owner bootstrap.** Startup never creates or promotes an Owner. Use the
explicit, one-time CLI (never run automatically; refuses if an Owner already
exists unless the explicit recovery confirmation phrase is supplied):

```bash
cd backend
npm run admin:bootstrap-owner -- owner@example.com
# recovery of an existing Owner (resets password + revokes sessions):
NEXORA_OWNER_RECOVERY_CONFIRM=BOOTSTRAP-OWNER-RECOVERY \
  npm run admin:bootstrap-owner -- owner@example.com --recovery
```

`npm run admin:password` creates/modifies ordinary admin accounts only — it
never promotes the first account or an email match to Owner.

## Local development

```bash
cd backend
npm install
cp .env.example .env      # then fill in real secrets
npm run db:init           # create / upgrade the database
npm run dev               # http://localhost:3000
npm test                  # full backend suite (node --test)
```

Other scripts:

```bash
npm run db:check          # schema version, integrity and foreign-key report
npm start                 # production-style start (no watch)
```

Generate secrets:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Configuration

All values come from `backend/.env` (never committed). See `.env.example`.

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `DB_PATH` | `./data/nexora.db` | Use `/data/nexora/data.db` in the sandbox |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated CORS allow-list, no trailing slash |
| `IP_SALT` | — | Salt for IP hashing (required, ≥16 chars) |
| `FORM_SECRET` | — | HMAC key for form tokens (required, ≥16 chars) |
| `ADMIN_TOKEN` | empty | Legacy `/api/admin/messages` bearer token (non-console) |
| `ADMIN_TOKEN_ENABLED` | `false` | Must be `true` (with a token) to enable the legacy channel |
| `ADMIN_SESSION_TTL_SECONDS` | `43200` | Idle session lifetime |
| `ADMIN_SESSION_MAX_TTL_SECONDS` | `604800` | Absolute session lifetime |
| `ADMIN_COOKIE_NAME` | `nexora_admin` | HttpOnly session cookie |
| `ADMIN_COOKIE_SECURE` | production | Set `true` whenever serving over HTTPS |
| `ADMIN_COOKIE_SAMESITE` | `None` in production | `Lax` works for same-site local dev |
| `ADMIN_CODE_TTL_SECONDS` | `600` | Admin login code lifetime |
| `ADMIN_CODE_MAX_ATTEMPTS` | `5` | Wrong guesses before burn |
| `LOGIN_MAX_ATTEMPTS_PER_IP` | `8` | Login throttling per IP |
| `LOGIN_MAX_ATTEMPTS_PER_USER` | `10` | Login throttling per account |
| `MIN_SUBMIT_SECONDS` | `3` | Submissions faster than this are rejected |
| `MAX_FORM_AGE_SECONDS` | `21600` | Stale form tokens are rejected |
| `RATE_LIMIT_PER_IP` | `3` | Per-IP submissions per window |
| `RATE_LIMIT_IP_WINDOW_SECONDS` | `600` | Per-IP window |
| `RATE_LIMIT_GLOBAL` | `200` | Global submissions per window |
| `BODY_LIMIT` | `64kb` | Max request body |
| `RESEND_API_KEY` | empty | Optional; when empty, `/api/auth/email/*` answers 503 |
| `RESEND_FROM_EMAIL` | empty | Must be a verified Resend sender, e.g. `Nexora <respond@kristina.de5.net>` |
| `RESEND_API_BASE_URL` | `https://api.resend.com` | Override only for a mock in tests |
| `RESEND_TIMEOUT_MS` | `8000` | Provider call ceiling |
| `EMAIL_CODE_LENGTH` | `6` | Verification code digits |
| `EMAIL_CODE_TTL_SECONDS` | `600` | Code lifetime |
| `EMAIL_CODE_MAX_ATTEMPTS` | `5` | Wrong guesses before burn |
| `EMAIL_CODE_RESEND_COOLDOWN_SECONDS` | `300` | Legacy bootstrap value; runtime value is in `email_policy` |
| `EMAIL_CODE_DAILY_LIMIT` | `3` | Legacy bootstrap value; runtime value is in `email_policy` |
| `EMAIL_PROOF_TTL_SECONDS` | `900` | Proof token lifetime |

`RESEND_API_KEY` and `RESEND_FROM_EMAIL` are both optional on purpose: a
deployment without mail credentials still serves every other feature. The
current key is restricted to sending only, so domain/status lookups return 401.

### Verification email domain whitelist

The migration seeded allowlist lives in the `email_domain_allowlist` table
(managed by an Owner at `/admin/settings/email-domains`). The original 31
domains remain in `src/config/emailDomains.js` only as a historical reference
and test fixture. Matching is exact: `gmail.com` does not allow
`mail.gmail.com`. Unsupported domains return `EMAIL_DOMAIN_NOT_SUPPORTED`.

## Deploy to the InstaBox sandbox

Run inside the sandbox:

```bash
mkdir -p /data/nexora
cd /data/nexora && git clone https://github.com/wu-asia/nexora.git app
cd app/backend && npm install --omit=dev
cp .env.example .env        # edit: DB_PATH=/data/nexora/data.db, real secrets
```

Start it as a detached process so it survives the SSH session:

```bash
cd /data/nexora/app/backend
setsid nohup node src/index.js > /data/nexora/api.log 2>&1 &
```

Publish the port (from your own machine, or in the dashboard **Ports** tab):

```bash
instabox port publish thevpcc 3000 --name 'Nexora API'
# → https://3000-<machine-id-without-m_>.<domain>/
```

### Operating notes

- **Idle pause:** after 30 idle minutes the machine suspends with memory and
  processes intact. The first request to the published URL wakes it (up to ~45 s).
- **Max-run:** the free plan pauses the machine after 120 minutes (extended to 480
  while active), followed by a cooldown of 5–20 min, then 60–75 min, then
  120–135 min. Requests fail during cooldown. This makes the sandbox suitable for
  development and demos only.
- **After a stop/start:** the process is not restarted automatically. Run the
  `setsid nohup` command again.

## Database driver

The backend supports two SQLite drivers through `src/database/driver/`:

| Driver | When used |
|---|---|
| `better-sqlite3` (native) | Default where a compatible prebuilt binary exists |
| `node:sqlite` (built in) | Node 22.5+ environments where native bindings cannot be built or loaded |

Set `DB_DRIVER` in `.env`:

- `auto` (default) probes the native driver and falls back to `node:sqlite`,
  logging the chosen driver and reason at startup.
- `better-sqlite3` or `node:sqlite` pins one driver and **never** falls back.
  Use an explicit value in production to avoid a silent behaviour change.

Both drivers expose the same API to the rest of the code; no business file
imports a driver directly. Native constraint error codes are normalized to
better-sqlite3's `SQLITE_CONSTRAINT_*` shape so existing error handling behaves
identically on both. `npm run test:drivers` exercises the adapter contract tests.

## Database migrations

Migrations in `src/database/migrations/` are applied in order and tracked by
SQLite `PRAGMA user_version`:

| Version | File | Adds |
|---|---|---|
| 1 | `001_init.sql` | Contact messages, rate limits |
| 2 | `002_feedback.sql` | Admin accounts/sessions/audit, tickets, replies, status events |
| 3 | `003_email_verification.sql` | Hashed verification codes, send ledger |
| 4 | `004_admin_console.sql` | Admin email identities, CSRF/revocation columns, admin login codes, email policy + overrides |
| 5 | `005_username_unique.sql` | Case-insensitive unique index on administrator usernames |
| 6 | `006_user_accounts.sql` | Registered users, user sessions, email codes/send ledger and ticket ownership |
| 7 | `007_email_domain_allowlist.sql` | Database-backed registration email-domain allowlist (seeded from the legacy list) |
| 8 | `008_admin_lifecycle.sql` | Forced password change, password timestamps and soft delete |
| 9 | `009_admin_permissions.sql` | Permission catalogue and per-Admin grants |
| 10 | `010_admin_audit_sessions.sql` | Audit identity snapshots, login history and session indexes |
| 11 | `011_admin_impersonation.sql` | Owner impersonation sessions, audit context and capability |

Migration 004 uses `ALTER TABLE ... ADD COLUMN`, `CREATE TABLE IF NOT EXISTS` and
`INSERT OR IGNORE`, and runs once under the `user_version` transaction guard.
Existing administrators, sessions, tickets and verification rows are preserved.
`npm run db:init` applies pending migrations without touching existing rows;
`npm run db:check` also reports integrity, foreign keys and expected tables.

## Data

- Database lives at `/data/nexora/data.db` (the 20 GiB persistent disk).
- WAL mode is enabled; `data.db`, `-wal` and `-shm` are all gitignored.
- Backups: `./scripts/backup.sh` keeps the 7 most recent consistent copies.
- The schema is plain SQLite, so it can be migrated to Turso, Cloudflare D1 or
  Postgres later: dump with `sqlite3 data.db .dump > export.sql`.

## Security notes

- Every field is length-limited and type-checked server-side; the service must
  match an allow-list.
- IPs are stored only as `SHA-256(IP_SALT + ip)`.
- Error responses never contain stack traces, SQL, file paths or env values.
- Rate limits are stored in SQLite so they survive restarts.
- `express.json({ limit: "64kb" })` caps request size.
- Admin sessions use HttpOnly/Secure/SameSite cookies, per-session CSRF hashes,
  Origin checks, idle + absolute expiry and explicit revocation.
- Admin codes are separate from visitor codes; no proof token, verification
  code or API key is logged or written to audit metadata.
- Owner-only routes are guarded on the server; the frontend never grants roles.

## Pending decisions / 待确认事项

- Make `emailProofToken` one-time-use. Current design is a stateless HMAC with
  a 15-minute TTL, so a proof can be replayed during that window. A compatible
  migration would add an `email_proof_redemptions` table keyed by token hash,
  consume it atomically in `/api/contact` and `/api/feedback`, and keep accepting legacy stateless
  tokens behind a feature flag until clients are updated.
- Confirm the cross-site cookie settings (`ADMIN_COOKIE_SAMESITE=None`, Secure)
  against the final frontend/API domains before go-live.
- The owner sending exception keeps IP throttling and the global pause. Confirm
  that this is the intended abuse trade-off for `nexoranta@gmail.com`.
- Confirm the final `PUBLIC_ORIGIN` / frontend domain before go-live.
- The current Resend key is send-only; message-status tracking would need a
  different key or webhooks.
