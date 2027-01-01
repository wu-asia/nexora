# NEXORA — G1/G2/G7 Frontend Finalization Report

Date: 2026-12-16
Branch: `feature/ux-completion`
Baseline HEAD: `8b7bf8615b9b46c147689619e13dae1427e4ef4c`
Upstream audit: `docs/NEXORA_G1_G2_G7_FRONTEND_AUDIT.md` (conclusion: READY, conditional)

## Scope of this round

This round was read-only with respect to production code. Permitted writes were
limited to two test files and this report. In practice only one test file
needed editing, because both audit gaps resolve to the same path
(`src/api/admin.test.ts`; the audit's shorthand "admin.test.ts" refers to it).

No file was staged, committed, pushed, deployed or migrated. No production
environment was accessed. No README, backend business code, migration or other
worktree file was touched.

## Phase 1 — Test gaps closed

Modified file: `src/api/admin.test.ts` (only file changed this round).

Added `adminPasswordLogin` to the import list and three test cases:

1. `posts the password in the request body and never in the URL` — asserts the
   real request the client builds: URL is exactly
   `https://api.test/api/admin/auth/password`, method `POST`,
   `credentials: "include"`, the body parses to
   `{ email, password }`, and neither the email nor the password appears in the
   URL. This tests actual client behaviour (the fetch call), not the mock.
2. `maps a failed password sign-in to the shared invalid_credentials message` —
   a `401 { ok:false, error:"invalid_credentials" }` response maps to
   `code: "invalid_credentials"` with the shared English message, confirming no
   account-existence leakage and that the protocol is unchanged.
3. `keeps a structured 404 error code intact instead of showing the stale-build
   hint` — a `404` that carries a structured `error` field is **not** swallowed
   by the unstructured-404 guard: it keeps `code: "invalid_admin"` and the
   server message, and does not show the "HTTP 404" stale-build hint.

These cover audit leftover items 2 (`docs/NEXORA_G1_G2_G7_FRONTEND_AUDIT.md`
lines 114, 193). No existing test was deleted or weakened. Test count for this
file went from 6 to 9; suite total 57 → 60.

## Phase 2 — English-only check

Frontend (`src/**/*.{ts,tsx}`): no Chinese in any UI string or user-visible
error message. The only Han characters are test fixtures (invalid-character
samples `"张三"`, `"密码密码密码密码"` in `src/lib/credentials.test.ts`) and one
explanatory comment in `src/lib/credentials.ts` line 38. Both are non-visible.

Backend: `backend/src/**/*.js` has no Chinese except a comment in
`backend/src/utils/credentials.js` line 57. Test files
`backend/test/credentials.test.js` contain Chinese only as invalid-input
samples. No user-visible Chinese remains in frontend or backend source.

G2 backend files specifically called out by the audit —
`backend/src/utils/validation.js` and `backend/test/email-verification.test.js`
— were re-checked. Their working-tree diff shows the previously Chinese
`EMAIL_DOMAIN_NOT_SUPPORTED_MESSAGE` and its assertion were replaced with
English (`"This email provider is not supported yet. ..."` /
`/not supported yet/`); no Chinese remains in either file. This resolves audit
leftover item 4 for the current worktree state. These two files are still
**not** in this round's edit scope and remain unstaged; whether they join the
G2 commit is a separate authorization decision.

## Phase 3 — Verification

- Full frontend suite: **60/60 passed, 11 files, 0 failed** (`npm test` / vitest).
  - Visitor ticket flow: `Support.test.tsx` (5), `Ticket.test.tsx` (8),
    `feedback.test.ts` (8), `ticketCredentials.test.ts` (4).
  - Admin email-code login: `AdminLogin.test.tsx` (6, includes code path),
    `auth.test.ts` (4).
  - Admin password login: `AdminLogin.test.tsx` (password cases),
    `admin.test.ts` (9, incl. new cases).
  - Other: `AdminAdmins.test.tsx` (3), `AdminTickets.test.tsx` (2),
    `credentials.test.ts` (7), `App.test.tsx` (4).
- TypeScript: `npx tsc -b --noEmit` → **0 errors**.
- `src/api/admin.test.ts` focused run: **9/9 passed**.
- Functional closure of the G1/G2/G7 frontend candidate set is unchanged: the
  only code addition is test code, so all three login/ticket behaviours remain
  as audited (READY, conditional). No API protocol or business behaviour change.
- React Router v7 future-flag warnings appear in `App.test.tsx` stderr; they are
  pre-existing informational warnings, not failures.
- `backend/data/dev.db`: size 212992, mtime `2026-12-14 09:23:22 +0800`,
  SHA-256 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`
  — unchanged before and after.

## Phase 4 — Remaining risks / notes

1. `README.md` still states `398 backend tests` (actual 403) and was not
   modified this round; it must not be committed as-is without a separate
   authorization to update the count.
2. Frontend `usernameKey()` still has no local case-insensitive duplicate
   pre-check; duplicate detection relies on the server's `username_taken`,
   which the UI surfaces. Non-blocking, unchanged from audit.
3. The two G2 backend files are English in the worktree but remain unstaged;
   the "all-English" commit boundary still requires an explicit decision on
   whether to include them.
4. `src/App.test.tsx` still carries a G3-scope home-entry assertion; it should
   travel with the single atomic frontend commit per the audit.
5. The three new tests assert client request construction and error mapping via
   a fetch mock; this is the correct unit boundary for an API client and does
   not exercise the live backend (which is covered by backend tests).

## Conclusion

Both audit test gaps are closed and the English-only check passes for all
user-visible strings. Full frontend tests (60/60), TypeScript (0 errors), and
the unchanged dev.db fingerprint confirm no regression. The G1/G2/G7 frontend
candidate set remains **READY (conditional)** for a single atomic commit under
a future authorization; this round made no commit.

Nothing was staged, committed, pushed, merged, deployed or migrated; no
production access. Stopped awaiting next authorization.
