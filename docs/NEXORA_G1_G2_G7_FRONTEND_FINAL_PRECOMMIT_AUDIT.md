# NEXORA — G1/G2/G7 Frontend Final Pre-Commit Audit

Date: 2026-12-16
Branch: `feature/ux-completion`
Baseline HEAD: `8b7bf8615b9b46c147689619e13dae1427e4ef4c` (G1 backend `8b7bf86`, G3 `ba1da1e`, Migration 005 `c510800`)
Basis: `docs/NEXORA_G1_G2_G7_FRONTEND_AUDIT.md` (READY, conditional) and
`docs/NEXORA_G1_G2_G7_FRONTEND_FINALIZATION_REPORT.md`
Method: **read-only**. No business code modified, nothing staged/committed/pushed/deployed/migrated, no production access.

## Conclusion: **READY TO COMMIT**

The final candidate set is **28 frontend files (23 tracked + 5 untracked)**, byte-for-byte identical
to the original audit's candidate set. The three tests added this round are inside one of those 28
files (`src/api/admin.test.ts`) and are **not** a 29th file. The full suite passes **60/60** and
TypeScript is clean both in the live worktree and in an isolation tree built from HEAD + only the
28 candidates. No blocking item found. This set must be committed as a **single atomic commit**;
splitting by G1/G2/G7 is still BLOCKED because five shared files cannot be separated.

---

## 1. Final candidate list (28 files)

Tracked (23, all `M`):

| # | File | Group |
|---|---|---|
| 1 | `src/api/admin.ts` | G1/G2/G7 shared |
| 2 | `src/api/admin.test.ts` | G2 shared (+ G1 tests added this round) |
| 3 | `src/api/auth.ts` | G2 |
| 4 | `src/api/feedback.ts` | G2 |
| 5 | `src/api/feedback.test.ts` | G2 |
| 6 | `src/components/support/EmailVerificationCard.tsx` | G2 |
| 7 | `src/components/support/TicketThread.tsx` | G2 |
| 8 | `src/hooks/useEmailVerification.ts` | G2 |
| 9 | `src/lib/ticketFormat.ts` | G2 |
| 10 | `src/pages/Contact.tsx` | G2 |
| 11 | `src/pages/Support.tsx` | G2 + UX |
| 12 | `src/pages/Support.test.tsx` | G2 |
| 13 | `src/pages/Ticket.tsx` | G2 |
| 14 | `src/pages/Ticket.test.tsx` | G2 |
| 15 | `src/pages/admin/AdminAdmins.tsx` | G2/G7 shared |
| 16 | `src/pages/admin/AdminAudit.tsx` | G2 |
| 17 | `src/pages/admin/AdminDashboard.tsx` | G2 |
| 18 | `src/pages/admin/AdminLogin.tsx` | G1/G2/G3 shared |
| 19 | `src/pages/admin/AdminLogin.test.tsx` | G1/G2 shared |
| 20 | `src/pages/admin/AdminMail.tsx` | G2 |
| 21 | `src/pages/admin/AdminTickets.tsx` | G2 |
| 22 | `src/pages/admin/AdminTickets.test.tsx` | G2 |
| 23 | `src/pages/admin/AdminUsers.tsx` | G2 |

Untracked / new (5):

| # | File | Group |
|---|---|---|
| 24 | `src/App.test.tsx` | G3/G2/G1 shared |
| 25 | `src/api/auth.test.ts` | G2 |
| 26 | `src/lib/credentials.ts` | G7 |
| 27 | `src/lib/credentials.test.ts` | G7 |
| 28 | `src/pages/admin/AdminAdmins.test.tsx` | G7 |

### 1.1 Count comparison with the original audit

The original audit listed the same 28 files (23 + 5). **No difference.** Verification performed:

- `git status --short -- src | '^ M'` → exactly 23 files (list matches §1.1 of the original audit).
- `git ls-files --others --exclude-standard -- src` → exactly 5 files (same five new files).
- The three tests added this round live inside candidate #2 `src/api/admin.test.ts` (an existing
  candidate), so they increase that file's test count 6 → 9 but do **not** add a file. Per the task
  note they are counted once, not twice.
- No file was added to or removed from the candidate set since the original audit.

### 1.2 Explicitly excluded (must NOT enter the commit)

- `README.md` — modified but excluded; its `398 backend tests` count is stale (actual 403) and its
  diff mixes G1 prose with G2/G7 counts.
- `backend/src/utils/validation.js`, `backend/test/email-verification.test.js` — pure G2 **backend**
  files; excluded per instruction even though their user-facing Chinese was converted to English in
  the worktree. Frontend compiles and tests without them (proven by isolation run, §4).
- All `docs/NEXORA_*.md` (27 untracked reports), including this report and the finalization
  report — historical/audit artifacts, not functional code.
- G3's five committed source files (`SupportCTA.tsx`, `Navbar.tsx`, `Footer.tsx`, `Hero.tsx`,
  `Home.tsx`) — already in commit `ba1da1e`; verified unchanged in the worktree (§2.3).
- G1 backend's nine committed files — already in commit `8b7bf86`.

---

## 2. Check items

### 2.1 Full diffs of all candidate files

All 23 tracked candidates reviewed via `git diff`; 5 untracked files read in full. Aggregate:
781 insertions / 333 deletions across the 23 tracked files, consistent with the original audit's
scope (mostly English-copy replacement plus the two feature blocks below). No unrelated or
out-of-scope edits found. No backend file, README, migration, or config is among the candidates.

- `admin.ts` (74 lines changed): G1 `invalid_credentials` code + `adminPasswordLogin()`;
  G2 English `MESSAGES` + unstructured-404 guard (`status===404 && typeof body?.error!=="string"`);
  G7 `username_taken`/`username_invalid` codes, `AdminAccount.username?`, `adminAddAdmin({username})`.
  No API path or request/response shape change — `adminPasswordLogin` posts to the already-committed
  backend `/api/admin/auth/password` with `{email,password}`.
- `AdminLogin.tsx` (187 lines): G1 method tabs (`code|password`), show/hide, generic-failure
  password clear, shared `finish()`; G2 English copy; G3 legacy "Back to the website"/Support Center
  links. The two forms render mutually exclusively, so the shared `id="admin-email"` is never
  duplicated in the DOM.
- `AdminAdmins.tsx` (83 lines): G7 username field, local `validateUsername()` check, server
  `fields.username` error display; G2 English copy.
- `App.test.tsx` (76 lines, untracked): 4 cases spanning G3 home entries, G2 support/404 copy,
  G1 staff-login header. Preserved intact from the G3 round (that round excluded it by authorization).

### 2.2 G1/G2/G7 ownership & dependency closure

Ownership matches the original audit's file table exactly. Dependency closure holds: the five
shared files (`admin.ts`, `AdminLogin.tsx`, `AdminLogin.test.tsx`, `AdminAdmins.tsx`, `App.test.tsx`)
carry multiple groups' edits in the same file and cannot be split. All 28 files must go in together;
the isolation run (§4) confirms the set has no dependency on any excluded file.

### 2.3 G3 committed functions not accidentally modified

`git status --short` on the five G3 source files returned empty. The G3 links that appear in
`AdminLogin.tsx` and the G3 assertions in `App.test.tsx` are pre-existing uncommitted content that
the original audit deliberately folded into the frontend closure; they are not edits to the G3
committed source files. No G3 file was touched this round.

### 2.4 Admin password login & email-code login compatibility

- Password path: `adminPasswordLogin()` → POST `/api/admin/auth/password`, body `{email,password}`,
  `credentials:"include"`; failure 401 maps to the single generic `invalid_credentials` message —
  no account-existence or password-correctness leakage. Tests: `admin.test.ts` new cases +
  `AdminLogin.test.tsx` (4 password cases).
- Email-code path: `adminSendCode`/`adminVerifyCode` endpoints and payloads unchanged; the code tab
  and "send/verify" flow still work. Tests: `AdminLogin.test.tsx` code case, `auth.test.ts` (4).
- Switched-tab clearing resets password, code, error and step, so no cross-contamination.
- No future registered-user authentication code present: grep for
  `register|signUp|user_sessions|user_email_codes` in `src/**/*.{ts,tsx}` returned nothing.

### 2.5 Visitor ticket compatibility

`Support.test.tsx` (5), `Ticket.test.tsx` (8), `feedback.test.ts` (8), `ticketCredentials.test.ts` (4)
all pass. `feedback.ts` unstructured-404 guard is limited to responses without a structured `error`
field; an unknown-ticket 404 (which carries `error`) still flows through the original mapping, so
business errors are not swallowed.

### 2.6 English copy consistency

Scan of `src/**/*.{ts,tsx}` for Han characters: only invalid-input fixtures in
`src/lib/credentials.test.ts` (`"张三"`, `"密码密码密码密码"`) and one comment in `credentials.ts`
line 38 — none user-visible. All UI strings and error messages are English. (Backend src has one
comment-only Chinese in `credentials.js`; G2 backend files are English in the worktree but excluded
from this commit by instruction.)

### 2.7 Username rule vs Migration 005

Frontend `src/lib/credentials.ts` defines the same rule as committed backend `credentials.js`
(English letters/digits/underscore, 3–40, no trim) and a `toLowerCase()` `usernameKey()`.
Case-insensitive uniqueness is enforced by committed Migration 005 `idx_admin_username_nocase`
(`COLLATE NOCASE`); the frontend does not pre-check duplicates locally and instead surfaces the
server's `fields.username` error (`AdminAdmins.test.tsx` case 2). Behaviour is consistent; the lack
of a local pre-check remains a non-blocking gap noted in the original audit.

### 2.8 Quality of the three new API tests

In `src/api/admin.test.ts` (9 tests total, 3 added):
1. `posts the password in the request body and never in the URL` — asserts exact URL
   `https://api.test/api/admin/auth/password`, method POST, `credentials:"include"`, parsed body
   `{email,password}`, and that neither email nor password appears in the URL. Tests the real fetch
   request the client builds, not the mock.
2. `maps a failed password sign-in to the shared invalid_credentials message` — 401
   `invalid_credentials` maps to the shared English text.
3. `keeps a structured 404 error code intact instead of showing the stale-build hint` — a 404 with
   an `error` field preserves `code`/`message` and does not show the "HTTP 404" hint.

All three use proper `mockReset`/`unstub` setup/teardown, `if (result.ok) return` narrowing, and no
wall-clock or fragile timing assertions. Quality is good; no existing test was deleted or weakened.

### 2.9 Test & TypeScript results

- Live worktree: `npm test` → **60/60 passed, 11 files, 0 failed**; `npx tsc -b --noEmit` → **0 errors**.
- Isolation tree (HEAD + only the 28 candidates): `vitest run` → **60/60 passed, 11 files**;
  `tsc -b --noEmit` → **0 errors**. Isolation used an explicit config to pin root/setup; it required
  no README, backend G2 file, or report. Temp tree removed afterward; no residue.
- `backend/data/dev.db`: size 212992, mtime `2026-12-14 09:23:22 +0800`, SHA-256
  `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3` — unchanged before/after.
- React Router v7 future-flag warnings in `App.test.tsx` stderr are pre-existing informational
  warnings, not failures.

---

## 3. Submission boundary

- Commit all 28 files together as one atomic commit. Do **not** split by group.
- Exclude README.md, the two backend G2 files, all docs reports (including this one), and any G1/G3
  already-committed files.
- Nothing in this audit is staged. After the audit: staged=0, modified=26, untracked=33
  (28 untracked `docs/` reports + the 5 untracked `src/` files that are candidates #24–28).
  Relative to the original audit's `??=30`, every addition is an audit/report artifact (including
  the finalization report and this pre-commit report); no functional file was added to the worktree.

## 4. Blocking items

None. The only non-blocking carry-overs are the stale README test count, the absent local
case-insensitive duplicate pre-check, and the exclusion of the two G2 backend files from the
"all-English" story — all explicitly out of scope for this frontend commit.

No file was staged, committed, pushed, merged, deployed, or migrated; no production access;
no other worktree file cleaned or overwritten. Stopped awaiting next authorization.
