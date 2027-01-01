# Nexora G8 — Unified Contact & Ticket Experience Report

Date: 2026-12-16
Branch: `feature/ux-completion` (HEAD `e5bd4fc`)
Status: Implementation complete, verified in the working tree (no commit / push / merge / deploy).

## 1. Inspection findings

- `/contact` previously rendered `src/pages/Contact.tsx` and posted to `POST /api/contact`,
  which stored rows in the legacy `contact_messages` table (no ticket reference, not visible in
  the administrator ticket console).
- Guest ticket submission already lives in `POST /api/feedback` (`services/support.js` →
  `feedback` + `feedback_replies` + `feedback_events`), supports email verification through
  `emailProofToken`, returns a ticket reference and a one-time access token, and is looked up via
  `/ticket` (`POST /api/feedback/lookup`).
- Registered users already have `/account/tickets`, `/account/tickets/new`,
  `/account/tickets/:reference` and `/api/user/tickets`; the backend derives identity from the
  httpOnly session cookie (`requireUserSession`), never from client fields.
- The administrator console already lists all `feedback` tickets in one system
  (`/api/admin/console/tickets`), but the list/detail payload did not expose ownership, so the
  Guest vs Registered-user distinction was implicit.

## 2. Implemented changes

### Guest users use Contact (all guests, no account required)

- Reworked `src/pages/Contact.tsx` to reuse the existing unified ticket backend:
  - Preserved fields: Name, Email, Category, Subject, Message; email verification via the existing
    `useEmailVerification` hook / `/api/auth/email/send-code` + `/api/auth/email/verify-code`.
  - Submission uses the existing `createTicket` API client (`POST /api/feedback`) with
    `formToken`, `emailProofToken`, honeypot and server-side validation / IP + global rate limits.
  - On success the page shows the generated ticket reference and access code, keeps the existing
    `/ticket` lookup flow working (the credential pair is saved in tab-scoped sessionStorage just
    like the Support page).
  - Server error/validation/verification-expiry states and the "not configured" state are handled.
- No new database tables, migrations, or ticket creation endpoints were added. `LATEST_VERSION`
  remains `7`; migrations 001–007 were not modified.
- Guest `/support` ticket submission and `/ticket` lookup remain untouched and functional.
  The legacy `POST /api/contact` endpoint and `contact_messages` table are preserved for backward
  compatibility, but the Contact page no longer writes to that separate path.

### Signed-in regular users use Tickets

- `src/pages/Contact.tsx` reads the account context (`useOptionalAccount` in
  `src/context/AccountContext.tsx`): authenticated users are redirected to `/account/tickets`;
  while the session is being checked a loading state is shown instead of the guest form. Isolated
  rendering without a provider still behaves as a guest.
- `src/components/Navbar.tsx`: the desktop `Contact` link, the mobile menu `Contact` link and the
  mobile `Get in Touch` button all point to `/account/tickets` when signed in and `/contact` when
  a guest. After logout the account context returns to `guest` and Contact points to `/contact`
  again.
- Existing ticket pages (`/account/tickets`, `/account/tickets/new`,
  `/account/tickets/:reference`) already create tickets without re-entering email or verification
  codes, auto-associate them with the authenticated user, and allow viewing and replying.
  No changes were required there.

### Unified administrator ticket management

- `backend/src/repositories/feedback.js`: admin list/detail column sets now include `f.user_id`.
- `backend/src/services/adminTickets.js`: admin ticket list items and detail include
  `userId` and `isRegisteredUser`, preserving the distinction between guest tickets
  (`user_id IS NULL`) and registered-user tickets (`user_id = users.id`) in the same `feedback`
  system.
- `src/api/admin.ts`: added optional `userId` / `isRegisteredUser` types.
- `src/pages/admin/AdminTickets.tsx`: list rows and ticket detail display `Guest` / `Guest ticket`
  versus `Registered user`. Existing admin authentication, CSRF/Origin checks, replies, notes,
  status transitions and audit logging are unchanged.

## 3. Security review

- Guest Contact submissions require the signed email proof before `POST /api/feedback` accepts an
  email; a missing/invalid/expired proof returns `email_verification_required` /
  `email_verification_invalid` / `email_verification_expired`.
- Registered-user ticket endpoints remain session-protected; `userId`, `email` and ownership are
  taken from the session, ignoring any client-supplied `userId`/`email` (covered by a new test).
- Ownership reads/replies remain enforced in SQL (`WHERE user_id = ?`); another user receives 404.
- Administrators access all tickets only through the existing admin-session console; ordinary user
  cookies are rejected by admin console endpoints (verified in tests).
- No verification codes, password hashes or access-token hashes are exposed in admin ticket
  responses; the newly created ticket access code is shown only once to the submitting guest.

## 4. Tests and verification

New / updated tests:

| File | Coverage |
| --- | --- |
| `backend/test/unified-contact-tickets.test.js` (new, 6 tests) | Guest ticket creation via `/api/feedback` + lookup + no `contact_messages` row; rejected missing email proof; signed-in user ticket uses session identity despite forged `userId`/`email`; unauthenticated/user isolation; admin console lists both guest and registered tickets with ownership flags and full detail; sign-out invalidates account ticket access |
| `src/pages/Contact.test.tsx` (new, 4 tests) | Guest Contact fields, verification gate, ticket reference/access code on success, local validation, server error handling |
| `src/pages/contact-routing.test.tsx` (new, 3 tests) | Guest desktop/mobile Contact link → `/contact`; signed-in `/contact` redirects to `/my tickets` and desktop/mobile links point to `/account/tickets`; logout restores guest Contact and form |
| `src/pages/admin/AdminTickets.test.tsx` (+1 test) | Admin console distinguishes guest vs registered-user tickets |

Results:

- Complete backend suite (`node --test test/*.test.js`): **436 / 436 passed** (was 430 before G8).
- Complete frontend suite (`npx vitest run`): **100 / 100 passed** (was 92 before G8).
- TypeScript (`npx tsc -b --noEmit`): **passed**.
- Production build (`npm run build`): **passed** (Vite 1629 modules).

## 5. Git and data protection

- Before G8: branch `feature/ux-completion`, HEAD `e5bd4fcb31cd4a99ad0e2347f1bde0c4da07ca7f`,
  staged=0, modified=22, untracked entries=61.
- After G8 (before this report): modified=26, untracked entries=64, staged=0.
  - New modified tracked files: `src/pages/Contact.tsx`, `src/pages/admin/AdminTickets.tsx`,
    `src/pages/admin/AdminTickets.test.tsx`, `backend/src/services/adminTickets.js`.
  - New untracked files: `backend/test/unified-contact-tickets.test.js`,
    `src/pages/Contact.test.tsx`, `src/pages/contact-routing.test.tsx`.
  - `src/context/AccountContext.tsx` is inside the previously untracked `src/context/` directory.
- Added files and modified files are all in the working tree; no commit, push, merge or deployment
  was performed. All previously uncommitted work (registered-user system, email domain allowlist,
  BATCH B leftovers, audit reports, `.workbuddy/`) was preserved.
- `backend/data/dev.db` was not modified: SHA-256
  `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3`, 212992 bytes,
  mtime `2026-12-14 09:23:22 +0800`. Tests used isolated temporary databases and stubbed
  `https://resend.test/` mail delivery; no real emails were sent.
- `.workbuddy/` shows no changes. Production configuration (Cloudflare/Resend/LXI) was not touched.

## 6. Remaining issues / notes

- No blocking functional or security issues remain.
- Legacy `POST /api/contact` / `contact_messages` and `/api/admin/messages` still exist for
  backward compatibility and are not used by the new Contact page; old records there are not
  migrated into `feedback` (no duplicate ticket records were created).
- `/support` remains an alternate guest ticket entry point backed by the same unified ticket API.
- README documentation still describes the legacy `/contact` → `/api/contact` path; updating docs
  is left for an explicit docs pass.
