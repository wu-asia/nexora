# Nexora — README Final Read-Only Audit

- Date: 2026-12-16
- Branch: `feature/ux-completion`
- Baseline HEAD: `2108439f4d5388cf717720ebfb4b696d86cc7c16` (`fix(backend): use English email domain errors`)
- Scope: the single uncommitted change to `README.md` relative to HEAD
- Mode: **read-only** — no files modified except this report; nothing staged or committed

## Verdict

**PARTIAL — do not submit the README as-is.**

The three diff hunks are all *intent-correct*: the admin-login capability line, the new password sign-in section, and the testing-count bump. However, the test-count hunk is **already stale the moment it was written** (see R1 below), and three pre-existing documentation gaps (migration 005, the password API endpoint, and two project-tree entries) remain unaddressed. The README can form a clean, independent documentation commit, but only after the corrections in §4 are applied.

## 1. Baseline & working tree

| Item | Value |
|---|---|
| Branch | `feature/ux-completion` |
| HEAD | `2108439f4d5388cf717720ebfb4b696d86cc7c16` |
| Staged | 0 files |
| Working tree | `M README.md` only (the sole modified file) |
| Untracked | 29 files, all `docs/NEXORA_*.md` reports |
| `backend/data/dev.db` | 212992 B, mtime `2026-12-14 09:23:22 +0800`, sha256 `c718871d2305cc9acc34334f45860a7b1ec247c7e839ef63337f84c1433845a3` — unchanged before/after audit |

## 2. Full diff — 3 hunks, line-by-line rationale

Current README is 351 lines (HEAD version: 327) — net +24 lines.

### Hunk 1 — line 198, admin console route table
```diff
-| `/admin/login` | Email + one-time code login |
+| `/admin/login` | Email + one-time code, or email + password |
```
**Purpose:** document that the login page now offers both sign-in methods after the G1 frontend work.
**Assessment:** ✅ Accurate. `src/pages/admin/AdminLogin.tsx` renders code and password as mutually exclusive tabs; backend routes `POST /api/admin/auth/send-code` + `verify-code` and `POST /api/admin/auth/password` both exist.

### Hunk 2 — lines 211–232, new "Password sign-in (optional, per account)" section
Documents: emailed code remains default and unchanged; operator command `cd backend && npm run admin:password -- nexoranta@gmail.com --username nexoranta`; echo-disabled prompt or `NEXORA_ADMIN_PASSWORD` env fallback; upsert of the administrator row; scrypt hash format `scrypt$N$r$p$salt$key`; no plaintext printed/logged/returned; `random$...` placeholder accounts unsatisfiable by any password; rules (no trim, no case folding, 10–200 printable ASCII, constant-time compare); uniform `401 invalid_credentials` across unknown/disabled/no-password/wrong-password; shared IP + per-account rate limits; audit rows record method only.

**Assessment:** ✅ Accurate — verified line-by-line against the implementation:
- `backend/package.json` has `admin:password` → `node scripts/set-admin-password.js`; the CLI's own header documents the exact usage and `NEXORA_ADMIN_PASSWORD` fallback.
- `set-admin-password.js`: password never from argv, env or hidden prompt only; upserts via `setAdminPassword`/`insertAdminByEmail`; stores only `hashPassword()` output.
- `backend/src/utils/password.js`: encoded format `scrypt$<N>$<r>$<p>$<salt>$<key>`; legacy `random$...`/NULL/malformed values fall back to decoy verification and can never match.
- `backend/src/utils/validation.js`: `password: { min: 10, max: 200 }`; `backend/src/utils/credentials.js`: printable ASCII 0x20–0x7E, no trim/case folding.
- `backend/src/services/adminAuth.js`: uniform failure response, shared `loginIpLimit`/`loginUserLimit`, audit logs the method only.

### Hunk 3 — lines 244–250, testing section
```diff
-Latest run ... 267 backend tests, 267 pass / 33 frontend tests, 33 pass
+Latest run ... 398 backend tests, 398 pass / 57 frontend tests, 57 pass
```
Plus prose: "password sign-in sends no email at all"; frontend tests now cover "admin login (code and password methods)".

**Assessment:** ⚠️ **Stale (R1).** The prose additions are correct, but the numbers are wrong for this HEAD — see §3.

## 3. Test-count verification (actual runs this session)

| Suite | README claims | Actual (re-run at audit time) | Source |
|---|---|---|---|
| Backend (`node --test test/*.test.js`) | 398 / 398 | **403 / 403 pass**, 6 suites, 0 fail | full suite, exit 0 |
| Frontend (`npm test` / Vitest) | 57 / 57 | **60 / 60 pass**, 11 files | full suite, exit 0 |

**R1 — stale numbers (blocking for submission).** `398/57` was accurate immediately after the G1/G2/G7 commits, but is now behind by 5 backend tests (G1 R1 timing-side-channel remediation, added to `admin-password-login.test.js`) and 3 frontend tests (finalization added three API-unit cases to `src/api/admin.test.ts`). The line must read **403 backend / 60 frontend**. Reporting a lower count than reality understates coverage and is the kind of drift that makes a README untrustworthy; per the audit's "mark stale or misleading statements" requirement this is the primary correction.

## 4. Recommended content changes

### Must change before commit
1. **Testing numbers (R1):** `398 backend tests, 398 pass` → `403 backend tests, 403 pass`; `57 frontend tests, 57 pass` → `60 frontend tests, 60 pass` (line 244).
2. **Migration table (R2):** add version `5 | 005_username_unique.sql | Case-insensitive unique index on administrators.username (COLLATE NOCASE)`. The file exists at `backend/src/database/migrations/005_username_unique.sql` and is applied via `PRAGMA user_version`; the README table stops at version 4. This is a pre-existing omission that becomes misleading now that usernames are a user-facing rule.
3. **API overview (R3):** the table (lines 172–189) lists `POST /api/admin/auth/send-code` and `verify-code` but omits `POST /api/admin/auth/password` — the endpoint the new password section describes. Add one row: `POST | /api/admin/auth/password | email + password | Password sign-in, creates an HttpOnly session + CSRF token`, and note it shares the code route's rate limits.

### Should change (consistency, low risk)
4. **Project structure — home components (R4):** `src/components/home/` lacks `SupportCTA.tsx` (line 43–49 tree). It exists and is part of the committed G3 work.
5. **Project structure — api clients (R5):** `src/api/` lists only `auth.ts` and `feedback.ts` (lines 60–62); `admin.ts` is missing. It exists and holds the admin + password API clients.
6. **`NEXORA_ADMIN_PASSWORD` (R6):** documented in the password section but absent from `backend/.env.example`. It is a CLI-only runtime variable (not a server env), so this is not wrong — but a one-line note that it is intentionally not in `.env.example` avoids readers expecting it there.

### Keep as-is (verified correct)
- Admin console route table and the five capability descriptions (visitor tickets, email-code admin login, password login, admin account management, email-domain whitelist): all match committed code.
- Verification parameters in §"Contact Form & Email Verification": 6-digit code / 10 min / 5 wrong attempts / `emailProofToken` 15 min — match `config/index.js` defaults (`EMAIL_CODE_LENGTH=6`, `EMAIL_CODE_TTL_SECONDS=600`, `EMAIL_CODE_MAX_ATTEMPTS=5`, `EMAIL_PROOF_TTL_SECONDS=900`).
- `PUBLIC_ORIGIN` default `https://nexora.christina.dpdns.org` matches `SITE_CONFIG.url` in `src/config/site.ts` — the README's own "confirm before go-live" caveat is appropriately honest.
- Email whitelist description matches `backend/src/config/emailDomains.js` (bare-domain, exact-match, mainstream providers) and the now-English `EMAIL_DOMAIN_NOT_SUPPORTED_MESSAGE`.
- `emailProofToken` "not one-time-use / replayable stateless HMAC" caveat (lines 138–139, 286) — still true and correctly flagged under Roadmap.
- Testing commands block (lines 236–242): `npm --prefix backend test`, `db:check`, `npm test`, `npm run build`, `npx tsc --noEmit -p tsconfig.app.json` — all valid scripts/paths confirmed (`package.json`, `backend/package.json`, `tsconfig.app.json`, `db-init.js --check`).
- Deployment preparation steps (lines 268–281): env vars, `npm ci` (both lock files committed), `db:init`, build-time `VITE_API_BASE_URL`, `dist/` to Cloudflare Pages — consistent with the repo. `deploy/` holds the service/timer/backup/restore scripts plus `env.production.example` (referenced indirectly via `backend/README.md`).
- "No registered-user / sign-up" check: grep across the whole README for `register|sign.?up|registered user|/signup|/register|create account|普通用户` returned **nothing**. The Phase-0 registered-user work has not leaked into the README. ✅

## 5. Deployment information that still needs real verification (not resolvable in this audit)

These are already caveated in the README but remain unconfirmed and should not be presented as verified facts before go-live:

- **Final public domain** — `https://nexora.christina.dpdns.org` is inherited from `PUBLIC_ORIGIN`, not a verified deployment (README says so; keep).
- **`.env.local` API base** — the `https://3000-<machine-id>.<instabox-domain>` placeholder is an InstaBox publish URL pattern; the actual URL depends on the deployed machine and port publish. Confirm the real URL (or that the API is on a stable host) before setting `VITE_API_BASE_URL`.
- **Cookie/CSRF cross-site settings** — `ADMIN_COOKIE_SAMESITE=None` / `ADMIN_COOKIE_SECURE=true` are prescribed for split-site SPA+API; must be confirmed against the actual Cloudflare Pages + API origin.
- **Resend key capability** — README correctly notes the current key is send-only (cannot query domains/status); unchanged.
- **Migration 005 on any existing production DB** — not a README statement, but the new password flow assumes username uniqueness is present; confirm the production DB has applied 005 before enabling password login (out of scope for this read-only audit; no production access was performed).

## 6. Can the README form an independent documentation commit?

**Yes.** `README.md` is the only modified tracked file in the working tree, it has no dependency on the 29 untracked docs reports or on any code file, and its content describes already-committed functionality. After applying the §4 corrections (at minimum R1, ideally R1–R5), it can be staged alone and committed as a self-contained docs change (e.g. `docs: refresh admin auth and test counts in README`). It must not be bundled with the docs reports, nor should those reports be swept into the same commit.

## 7. Constraints honored

Read-only throughout: no business code, README, or any other file was modified (this report is the only new file); nothing staged or committed; no docs report deleted or reorganized; no database changes; no push, deploy, or production access. `backend/data/dev.db` fingerprint is unchanged (§1). Temporary test logs written during verification were removed.

## Conclusion

**PARTIAL** — the diff's intent is correct but not submittable as-is. Minimum bar: fix the stale test counts (R1). Recommended: also add migration 005 (R2), the password API endpoint (R3), and the two project-tree entries (R4–R5). No registered-user content is present, and all deployment descriptions are either consistent with the repo or already appropriately caveated. The README can be an independent docs commit once corrected.
