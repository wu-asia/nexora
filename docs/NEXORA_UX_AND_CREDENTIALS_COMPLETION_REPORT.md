# Nexora — English UI, Support Entry Points, Email-Verification Routing and Account Credential Rules

Date: 2026-12-13 (Asia/Shanghai)
Branch: `feature/ux-completion` (created from `master` `37661e5`, fast-forwarded onto the
unmerged product branch, so it contains every support-centre change)
Base commit at start of this pass: `4cbfea1`
Status: **implemented and verified locally; nothing committed, pushed, merged or deployed.**

---

## 1. Scope and constraints honoured

Work was done in one pass, in one branch, with no extra audit stages:

| Constraint | Result |
|---|---|
| Modify only a feature branch created from `master` | `feature/ux-completion`, `master` untouched at `37661e5` |
| Do not modify `master` | Not touched |
| No real email | 0 emails sent; every send-path test uses invalid input or a mock |
| No writes to the production database | 0 requests to the production API |
| No production env / Apache / DNS changes | None made |
| No push, merge, deploy | None performed |
| No credentials in output | Bundle scanned, see §8 |

---

## 2. English-only user interface

Every user-visible string in `src/` is now English. Measured on the production build:
**0 CJK characters** in `dist/**/*.{js,css,html}` (was 2 900+ across 25 files).

### What was rewritten

| Area | Files |
|---|---|
| Public pages | `pages/Support.tsx`, `pages/Ticket.tsx`, `pages/Contact.tsx` |
| Home entry points | `components/home/SupportCTA.tsx`, `components/home/Hero.tsx`, `components/Navbar.tsx`, `components/Footer.tsx` |
| Verification UI | `components/support/EmailVerificationCard.tsx`, `hooks/useEmailVerification.ts` |
| Thread + labels | `components/support/TicketThread.tsx`, `lib/ticketFormat.ts` |
| API error copy | `api/auth.ts`, `api/feedback.ts`, `api/admin.ts` |
| Admin console | `pages/admin/AdminLogin.tsx`, `AdminDashboard.tsx`, `AdminTickets.tsx`, `AdminUsers.tsx`, `AdminMail.tsx`, `AdminAudit.tsx`, `AdminAdmins.tsx` |
| Backend copy | `backend/src/utils/validation.js` (unsupported-provider message) |

Terminology was fixed rather than translated word by word:

* **Feedback** = the act of reporting; **Support** = the destination (`/support`).
* **Ticket reference** (was 工单编号) and **Access code** (was 访问凭证) everywhere — form
  labels, success panel, lookup page, admin detail.
* **Email verification / Verification code / Send code / Resend** for the code flow.
* **Category** (not "type") and **Subject** (not "title") in the public form.
* **Track a ticket** (`/ticket`), **Submit feedback** (`/support#new-ticket`), **Staff Sign-in**
  (footer → `/admin/login`).

Error copy was written per failure, never collapsed into `Something went wrong`:

* `invalid_credentials` → "The ticket reference or access code is incorrect. Check both and try again."
* `code_invalidated` → "Too many incorrect attempts, so this code was cancelled. Request a new one."
* `invalid_code` → "That verification code is incorrect. Check it and try again."
* `email_verification_expired` → "Your email verification has expired. Verify your email again before submitting."

Only user-facing text changed. No API field name, database column, route or variable was renamed.

---

## 3. Entry points for visitors and staff

| Entry | Where | Anchor |
|---|---|---|
| Submit feedback | Hero shortcut line, home `#support` section, `/support` hero button | `/support#new-ticket` |
| Track a ticket | Hero shortcut, home section, `/support` hero button, mobile menu "My Tickets", footer | `/ticket` |
| Support | Desktop nav item, mobile menu item | `/support` |
| Staff Sign-in | Footer bottom row (lock icon) | `/admin/login` |

Authentication was not weakened to create these entries: `/admin/*` still requires a session
cookie and role, and `AdminLayout` still redirects to `/admin/login`. The footer link is a
signpost, not a bypass.

Verified on the rendered build (Chrome, 1440×900 and 390×844): desktop nav does not overflow,
the home section uses the same card/section rhythm as the services grid, the mobile hero keeps
the shortcut line, the mobile menu lists Home / About / Services / Support / Contact /
My Tickets / Get in Touch, and the two home cards stack without horizontal scroll.

---

## 4. Email-verification routing: the "Not found" was not a missing route

The client was checked against the server, route by route, with a **real backend process** on a
temporary database (`schema=v5`, production env shape). Eighteen endpoints, the ones the UI
actually calls:

| Method | Path | Result |
|---|---|---|
| GET | `/health` | 200 |
| GET | `/api/feedback/types` | 200 |
| GET | `/api/feedback/token` | 200 |
| GET | `/api/contact/token` | 200 |
| POST | `/api/feedback` | 400 (validation) |
| POST | `/api/feedback/lookup` | 404 + `invalid_credentials` |
| POST | `/api/feedback/reply` | 404 + `invalid_credentials` |
| POST | `/api/auth/email/send-code` | 400 (invalid address) |
| POST | `/api/auth/email/verify-code` | 400 (invalid code) |
| POST | `/api/admin/auth/send-code` | 404 + `invalid_admin` |
| POST | `/api/admin/auth/verify-code` | 400 |
| GET | `/api/admin/auth/me` | 401 |
| GET | `/api/admin/console/{dashboard,tickets,admins,mail,audit,users}` | 401 |

**Every path resolves.** The three 404s carry a JSON `error` code, so they are deliberate API
answers, not route misses. There is no path mismatch in the codebase.

### What actually produced a bare "Not found"

The UI had no case for an *unstructured* 404 — a response with no `error` field, which is what
an old build or a wrong base URL returns (HTML instead of JSON). In that situation
`toFailure()` fell through to a generic message or the raw text.

Fixed in all three clients (`api/auth.ts`, `api/feedback.ts`, `api/admin.ts`):

```ts
if (status === 404 && typeof body?.error !== "string") {
  return { …, code: "not_found",
    message: "The email verification endpoint was not found (HTTP 404). …" };
}
```

The guard fires **only** when the body has no error code, so genuine API 404s
(`invalid_credentials`, `invalid_admin`) still map to their specific messages.

Two related hardening changes:

* `src/config/site.ts` documents that the base URL is read at call time; `api/auth.ts` was the
  last module reading it once at import. It now calls `getApiBaseUrl()` per request, so a
  rebuilt bundle or a test stub cannot leave a stale empty base.
* Regression tests pin the behaviour: `src/api/auth.test.ts` asserts both endpoints
  (`/api/auth/email/send-code`, `/api/auth/email/verify-code`) and the 404 semantics;
  `src/api/feedback.test.ts` and `src/api/admin.test.ts` cover the unstructured 404.

---

## 5. Username and password character rules

### Backend — `backend/src/utils/credentials.js` (new)

| Rule | Implementation |
|---|---|
| Username charset | `^[A-Za-z0-9_]+$`, 3–40 characters |
| Username message | `Username can only contain English letters, numbers, and underscores.` |
| Password charset | every character in U+0020…U+007E (printable ASCII, space allowed) |
| Password message | `Password can only contain printable English characters and common symbols.` |
| Password handling | never trimmed, never case-folded, never normalised |
| Comparison key | `usernameKey()` = lower-case, used for uniqueness only |

Ordering choice: the character rule is reported **before** the length rule, because
`"张三"` violates both and the character rule is what the user must act on. A 2-character
valid username still says "at least 3 characters".

### Frontend — `src/lib/credentials.ts` (new)

Same rules, same messages, used by the administrator form to warn while typing. Pinned by
`src/lib/credentials.test.ts` so the two implementations cannot drift silently.

### Where the rules are enforced

The only accounts Nexora has are administrators (`administrators.username`), and the console
now accepts an **optional username** when an owner adds one
(`POST /api/admin/console/admins`):

* empty → the address is used as the username, exactly as every pre-existing account already does;
* supplied → validated in the browser *and* re-validated on the server (a direct API call with
  `张三`, `Alex 123`, `Alex-123` or `Alex😀` gets `400 validation_failed` with the exact message);
* stored exactly as typed — case is preserved for display.

### What is deliberately *not* implemented

**Nexora has no password login and no public registration.** Sign-in is a six-digit email code
for whitelisted administrator addresses; visitors authenticate a ticket with
reference + access code. `password_hash` is a legacy column that already holds a random
unusable value for every account created by the current code path.

Consequently:

* the password rules exist as a validated, tested contract module on both sides, but **no form
  collects a password** — adding one would either store a credential nothing can use, or
  require building a second authentication system;
* the "direct API call must reject an invalid password" requirement is satisfied at the
  service/validator boundary and covered by tests, not through an unused HTTP endpoint.

If password login is wanted, it is a separate product decision (session semantics, lockout,
reset flow) and should be authorised as its own change.

---

## 6. Case-insensitive unique username

### Application layer — `backend/src/services/adminManagement.js`

* validates the charset first (`400` + `fields.username`);
* checks availability with `findAdminByUsername` (already `COLLATE NOCASE`);
* `409 username_taken` with the agreed text: *"This username is already taken. Please choose another one."*;
* a `SQLITE_CONSTRAINT` from the insert is mapped to the same 409, so losing a race produces the
  same answer as a pre-checked duplicate (email collisions still map to `admin_exists`).

### Database layer — `backend/src/database/migrations/005_username_unique.sql` (new)

```sql
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_username_nocase
  ON administrators(username COLLATE NOCASE);
```

The existing `UNIQUE` constraint compares with BINARY collation, so `Alex_123` and `alex_123`
were two different rows. The new index is what actually guarantees the invariant: two concurrent
inserts cannot both commit. Schema version is now **5**.

### Historical data safety

Migration 005 declares a **read-only pre-check** in `database/index.js`. If the database already
contains a case-only duplicate, the process refuses to start with an actionable message listing
the offending usernames and ids, and `user_version` stays at 4. Nothing is renamed, merged or
deleted. Covered by `backend/test/schema-username-unique.test.js` (conflict case and clean case).

Production has one administrator (`username` = its email, no duplicates), so the migration is
expected to apply cleanly — but it has **not** been run against production; that happens on the
next authorised deploy.

---

## 7. Verification

| Check | Result |
|---|---|
| Backend suite (`node --test`) | **370 / 370 pass** (355 before + 13 credentials + 2 migration) |
| Frontend suite (Vitest) | **53 / 53 pass**, 11 files |
| TypeScript (`tsc --noEmit -p tsconfig.app.json`) | **0 errors** |
| Production build (`VITE_API_BASE_URL=…`) | success, `index-CAnxqVYK.js` |
| Default build (no variable) | success, API URL appears **0 times** |
| CJK in production bundle | **0** |
| Secret scan of bundle (`RESEND_API_KEY`, `FORM_SECRET`, `IP_SALT`, `ADMIN_TOKEN`, `nexora_admin`) | **0 hits** |
| Entry strings in bundle | `Submit feedback` ×3, `Track a ticket` ×5, `Staff Sign-in` ×1, `Send sign-in code` ×1, `Ticket reference` ×2, `Access code` ×2 |
| Rendered checks | 1440×900: home, `#support`, footer, `/support`, `/ticket`, `/admin/login`, 404. 390×844: home, `#support` section, `/ticket`, open mobile menu. No overflow, no clipped text |

New tests worth naming:

* `backend/test/credentials.test.js` — every accepted/rejected example from the brief, plus a
  concurrent-insert race (`Promise.all`) that must end with exactly one row.
* `backend/test/schema-username-unique.test.js` — migration 005 refuses a conflicting database
  without touching it, and applies on a clean one.
* `src/api/auth.test.ts` — the exact endpoint paths the backend mounts, and the 404 semantics.
* `src/lib/credentials.test.ts` — browser-side parity with the server rules.
* `src/pages/admin/AdminAdmins.test.tsx` — illegal username blocked before the API call, server
  duplicate message shown under the field, username optional.

Two UI defects found while rendering and fixed: the administrator sign-in footer squeezed both
links onto one cramped row (now stacked), and a username error appeared twice (banner + field);
the field now owns it.

---

## 8. Files

**Modified — 33 files, +697 / −350**

```
backend/src/database/index.js                     migration 5 + pre-check hook
backend/src/repositories/admins.js                insertAdminByEmail({ username })
backend/src/services/adminManagement.js           charset + uniqueness + 409 mapping
backend/src/utils/validation.js                   English domain-not-supported message
backend/test/driver-contract.test.js              schema version 4 → 5
backend/test/email-verification.test.js           assertion follows the English copy
src/api/admin.ts                                  English copy, 404 semantics, username fields
src/api/admin.test.ts                             unstructured-404 test
src/api/auth.ts                                   call-time base URL, English copy, 404 semantics
src/api/feedback.ts                               English copy, 404 semantics
src/api/feedback.test.ts                          unstructured-404 test
src/components/Footer.tsx                         Feedback & Support / Track a ticket / Staff Sign-in
src/components/Navbar.tsx                         mobile "My Tickets"
src/components/home/Hero.tsx                      hero support shortcut line
src/components/support/EmailVerificationCard.tsx  English verification states
src/components/support/TicketThread.tsx           You / Support / System
src/hooks/useEmailVerification.ts                 inline code error
src/lib/ticketFormat.ts                           status and category labels
src/pages/Contact.tsx                             verification block
src/pages/Home.tsx                                mounts SupportCTA
src/pages/Support.tsx                             full English form, anchors, success panel
src/pages/Support.test.tsx                        English selectors
src/pages/Ticket.tsx                              full English lookup
src/pages/Ticket.test.tsx                         English selectors
src/pages/admin/AdminAdmins.tsx                   username field, English, field-level errors
src/pages/admin/AdminAudit.tsx                    English
src/pages/admin/AdminDashboard.tsx                English
src/pages/admin/AdminLogin.tsx                    English, stacked footer links
src/pages/admin/AdminLogin.test.tsx               English selectors
src/pages/admin/AdminMail.tsx                     English
src/pages/admin/AdminTickets.tsx                  English
src/pages/admin/AdminTickets.test.tsx             English selectors
src/pages/admin/AdminUsers.tsx                    English
```

**Added — 10 files**

```
backend/src/utils/credentials.js
backend/src/database/migrations/005_username_unique.sql
backend/test/credentials.test.js
backend/test/schema-username-unique.test.js
src/lib/credentials.ts
src/lib/credentials.test.ts
src/api/auth.test.ts
src/pages/admin/AdminAdmins.test.tsx
src/components/home/SupportCTA.tsx                (from the earlier UX pass, still uncommitted)
src/App.test.tsx                                  (same)
```

---

## 9. Git state at the end of this pass

```
branch   feature/ux-completion        (contains feature/feedback-support-system)
HEAD     4cbfea1                      (unchanged — nothing committed)
master   37661e5 local / 37661e5 cached origin (unchanged by this pass)
tracked  33 modified, 0 staged
new      10 source/test files + 19 audit reports (docs/)
build    dist/ restored to the default build (no API base; already gitignored)
```

Nothing of this pass was pushed, merged, or deployed. `dist/` is a local artifact only.

### One thing changed on the remote during this session

A read-only check found that **PR #1 was merged** by the repository owner at
2026-12-13 21:24 +08 (`merged=true`, merge commit `bf2a2a3`), and `origin/master` is now
`bf2a2a3` while the local `master` and cached `origin/master` still point at `37661e5`.
`bf2a2a3` is not present locally (no fetch was performed), but as a merge commit of
`37661e5` + `4cbfea1` it makes `feature/ux-completion` **behind master by one commit, not
diverged** — the branch can be fast-forwarded whenever that is authorised.

This changes the follow-up shape: the batch of work that PR #1 carried is now on `master`, so
these UI/credential changes are a normal follow-up on top of it rather than a second slice of
the same PR.

---

## 10. Remaining issues and next steps

0. **`origin/master` moved to `bf2a2a3` (PR #1 merged).** Nothing was fetched, merged or
   pushed. Before any further GitHub step, a `fetch` + fast-forward of this branch should be
   authorised so the follow-up work sits on top of the merge commit instead of beside it.
1. **Production frontend is still the old marketing build.** None of this is visible to users
   until Cloudflare Pages rebuilds with `VITE_API_BASE_URL=https://alexmike.lxi.be` and the
   branch is deployed. Both were explicitly out of scope here.
2. **`Admin access is not configured.`** is a production environment gap (`ADMIN_TOKEN` /
   `ADMIN_OWNER_EMAIL` absent), reported earlier and left untouched as instructed.
3. **Migration 005 has not run against production.** It applies at the next authorised restart;
   the pre-check makes a conflict a startup error, not silent corruption.
4. **No password authentication exists**, so the password character rules are enforced as a
   contract with tests rather than through a live password form (§5).
5. **Safari / iOS third-party cookie limits** remain the known constraint for direct cross-site
   admin sessions; Chrome/Edge desktop is the accepted target.
6. **Apache / `X-Forwarded-For`** remains unverified and `trust proxy` unchanged.
