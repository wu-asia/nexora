# Nexora | IT Consulting & Technology Solutions

A modern, professional, responsive website for **Nexora** — an independent IT services brand providing IT consulting, software development, technical support, and technology solutions. Registered users can also chat with an AI assistant (`/ai-chat`) backed by a pluggable AI Gateway (currently targeting the NJFU AI Hub).

## Tech Stack

- **React 18** + **TypeScript**
- **Vite 5** (build tool)
- **Tailwind CSS 3** (styling)
- **React Router 6** (routing)
- **Lucide Icons** (icon system)

## Quick Start

```bash
# Install dependencies
npm install

# Start development server
npm run dev

# Build for production
npm run build

# Preview the production build locally
npm run preview
```

The dev server runs at `http://localhost:5173`.

## Project Structure

```
nexora/
├── public/
│   ├── favicon.svg          # Site favicon
│   ├── og-image.svg         # Open Graph social share image
│   ├── robots.txt           # Search engine directives
│   ├── sitemap.xml          # XML sitemap
│   └── _redirects           # Cloudflare Pages SPA redirects
├── src/
│   ├── components/
│   │   ├── home/            # Home page sections
│   │   │   ├── Hero.tsx
│   │   │   ├── BrandIntro.tsx
│   │   │   ├── ServicesOverview.tsx
│   │   │   ├── TechAdvantages.tsx
│   │   │   ├── Process.tsx
│   │   │   ├── ContactCTA.tsx
│   │   │   └── SupportCTA.tsx
│   │   ├── Navbar.tsx       # Sticky responsive navigation
│   │   ├── Footer.tsx       # Site footer
│   │   ├── SEO.tsx          # Per-page meta tag updater
│   │   ├── ServiceIcon.tsx  # Icon mapper component
│   │   ├── ScrollToTop.tsx  # Scroll restoration on route change
│   │   ├── CodeInput.tsx    # 6-box verification code input
│   │   └── support/         # Shared support-page UI pieces
│   │       ├── EmailVerificationCard.tsx
│   │       ├── StatusBadge.tsx
│   │       └── TicketThread.tsx
│   ├── api/
│   │   ├── auth.ts          # Email verification API client + error mapping
│   │   ├── admin.ts         # Admin auth, console and password API client
│   │   └── feedback.ts      # Ticket create/lookup/reply API client
│   ├── config/
│   │   └── site.ts          # ← EDIT: brand info, email, domain, services
│   ├── hooks/
│   │   ├── useScrollReveal.ts      # Scroll-triggered animations
│   │   └── useEmailVerification.ts # Verification state machine
│   ├── lib/
│   │   ├── ticketCredentials.ts    # Tab-scoped credential storage
│   │   └── ticketFormat.ts         # Status/type labels and time formatting
│   ├── pages/
│   │   ├── Home.tsx
│   │   ├── About.tsx
│   │   ├── Services.tsx
│   │   ├── Contact.tsx
│   │   ├── Support.tsx      # Create a ticket (/support)
│   │   ├── Ticket.tsx       # Look up and reply (/ticket)
│   │   ├── Privacy.tsx
│   │   └── NotFound.tsx
│   ├── App.tsx              # Root component + routes
│   ├── main.tsx             # Entry point
│   ├── index.css           # Global styles + Tailwind
│   └── vite-env.d.ts
├── index.html               # HTML template with SEO meta tags
├── package.json
├── vite.config.ts
├── vitest.config.ts         # Frontend test runner (jsdom)
├── tailwind.config.js
├── postcss.config.js
├── tsconfig.json            # Root (references app + node configs)
├── tsconfig.app.json        # App source config
├── tsconfig.node.json       # Vite config TS
└── README.md
```

## Configuration

Site-wide values live in **`src/config/site.ts`**:

| Field | Description | Current value |
|---|---|---|
| `SITE_CONFIG.url` | Public site domain | `https://nexora.christina.dpdns.org` |
| `SITE_CONFIG.contactEmails` | Contact mailboxes shown on `/contact` | `nexoranta@gmail.com`, `admin@kristina.de5.net` |
| `SITE_CONFIG.social.twitter` | X URL (empty = hidden) | `https://x.com/nexoranta` |
| `SITE_CONFIG.social.instagram` | Instagram URL (empty = hidden) | `https://instagram.com/nexoranta` |
| `SITE_CONFIG.apiBaseUrl` | Backend base URL, from `VITE_API_BASE_URL` at build time | empty by default |

`SITE_CONFIG.url` is kept in sync with the backend `PUBLIC_ORIGIN` default and with `index.html`, `public/robots.txt`, `public/sitemap.xml`. **Confirm the final public domain before go-live** — this value is currently inherited from the backend configuration, not from a verified deployment.

Create `.env.local` at the repository root only when the API is available:

```bash
VITE_API_BASE_URL=https://3000-<machine-id>.<instabox-domain>
```

When it is empty, the contact form keeps its static-site behaviour (validate, then ask the visitor to email directly), and the support pages show a clear “service not configured” notice instead of submitting.

## Contact Form & Email Verification

The contact form (`/contact`) posts to the Express + SQLite API in **`backend/`**.
See [`backend/README.md`](backend/README.md) for the full API, configuration and
sandbox deployment notes.

When `VITE_API_BASE_URL` is set, the form requires email verification before it
submits:

1. Visitor enters an address; the form calls `POST /api/auth/email/send-code`.
2. A 6-digit code is emailed via Resend. It is valid for 10 minutes, single-use,
   and limited to 5 wrong attempts.
3. `POST /api/auth/email/verify-code` exchanges the code for a server-signed
   `emailProofToken`. The token is bound to that address and expires in 15 minutes.
4. Only after success does the form allow `POST /api/contact`.

The frontend sends `emailProofToken` with every `/api/contact` submission, and
the backend verifies its signature, address binding and expiry before writing
a row. The token is bound to one address; changing the email in the form
invalidates the frontend verification state, and the backend would reject the
old token anyway. The proof is currently **not one-time-use** — only the
verification code is.

Front-end validation covers name (≥2), email format, service selection, subject
(≤120) and message (10–5000). The server re-validates everything and adds
per-IP rate limiting, a honeypot field and submit-timing checks.

## AI Chat & AI Administration

Registered users can chat with an AI assistant at **`/ai-chat`**; Owners manage
the AI platform from seven `/admin/ai/*` pages (dashboard, providers, models,
routing, API keys, logs, statistics).

- **Gateway**: one entry point (`completeChat`) → routing engine → provider
  manager (circuit breaker) → OpenAI-compatible adapter. Non-streaming in the
  first phase.
- **Provider (first phase)**: NJFU AI Hub, OpenAI-compatible
  `POST https://acm.njfu.edu.cn/aihub/api/v1/chat/completions`, default model
  `deepseek-flash` (the only officially confirmed model; `glm-5.3` is **not**
  part of the confirmed catalogue).
- **Quota**: per-user daily allowance with an atomic reservation ledger;
  failed requests never consume quota. A startup recovery pass releases
  reservations left behind if the process dies mid-provider-call.
- **Security**: provider API keys are encrypted at rest (AES-256-GCM,
  `AI_KEY_ENCRYPTION_SECRET`); upstream calls are pinned to an SSRF host
  allow-list; access is Owner-only in the console and email-verified-user-only
  in chat. Chat renders model output through a dependency-free whitelist
  renderer (`SafeMarkdown`) — no `dangerouslySetInnerHTML`.

Full design and acceptance records: `docs/NEXORA_AI_PHASE*.md`.

## Support Center & Tickets

Two visitor-facing pages were added on top of the existing feedback API:

| Route | Purpose |
|---|---|
| `/support` | Create a ticket: verified email, type, title, description, optional name |
| `/ticket` | Look up a ticket with reference + access token, read the thread and reply |

**Workflow.** `/support` reuses the same `useEmailVerification` hook and code
input as the contact form. A ticket carrying an email address must include the
server-signed `emailProofToken`; `/api/feedback` verifies its signature, address
binding and expiry before writing a row. Anonymous API submissions remain
supported for backward compatibility, but this frontend always supplies email.

On success the page shows the ticket reference and the access token **once**.
The token is shown in the UI and stored only in `sessionStorage` for the current
tab, never in the URL, `localStorage`, console output or analytics. `/ticket`
restores that pair after a refresh and fetches the ticket contents from the
server again. All credentials travel in POST bodies.

A ticket in `closed` state cannot be replied to from the UI. The backend itself
would reopen it on a valid visitor reply, so this is an intentional frontend
restriction. Administrators can reopen explicitly from the console.

### API overview

| Method | Path | Auth | Purpose |
|---|---|---|---|
| `GET` | `/health` | none | Liveness + DB/schema readiness |
| `GET` | `/api/contact/token` | none | Signed anti-bot timestamp |
| `POST` | `/api/contact` | `emailProofToken` in body | Submit a contact message |
| `GET` | `/api/feedback/types` | none | Ticket types and field limits |
| `GET` | `/api/feedback/token` | none | Signed anti-bot timestamp (feedback purpose) |
| `POST` | `/api/feedback` | `emailProofToken` when email is supplied | Create a support ticket |
| `POST` | `/api/feedback/lookup` | reference + accessToken | Read a ticket and public thread |
| `POST` | `/api/feedback/reply` | reference + accessToken | Add a visitor reply |
| `POST` | `/api/auth/email/send-code` | none | Email a verification code |
| `POST` | `/api/auth/email/verify-code` | none | Verify a code, receive `emailProofToken` |
| `GET/PATCH` | `/api/admin/messages` | Bearer (optional) | Legacy contact-message admin API |
| `POST` | `/api/admin/auth/send-code` | whitelisted email | Email a one-time admin login code |
| `POST` | `/api/admin/auth/verify-code` | code | Create an HttpOnly session, return CSRF token |
| `POST` | `/api/admin/auth/password` | whitelisted email + password | Sign in with an account password, create an HttpOnly session and return CSRF token |
| `GET` | `/api/admin/auth/me` | session | Restore console state |
| `POST` | `/api/admin/auth/logout` | session + CSRF | Revoke the session |
| `GET` | `/api/admin/console/*` | session | Dashboard, tickets, users, mail, admins, audit |
| `POST` | `/api/ai/chat` | user session + CSRF | Send a chat turn to the AI Gateway |
| `GET` | `/api/ai/conversations` | user session | List the user's AI conversations |
| `GET/PATCH/DELETE` | `/api/ai/conversations/:id` | user session + CSRF | Read/rename/truncate/delete own conversation |
| `GET/PUT` | `/api/admin/console/ai/*` | Owner session + CSRF | AI providers, models, routing, keys, logs, statistics |

The console lives at `/admin` and uses its own shell (no public navigation).
All console writes require a CSRF header; role checks are enforced server-side.

### Admin console

| Path | Purpose |
|---|---|
| `/admin/login` | Email + one-time code, or email + password |
| `/admin` | Dashboard: ticket counts, mail stats, recent activity |
| `/admin/tickets` | Ticket search/filter, detail, public replies, internal notes, status |
| `/admin/users` | Contact email, ticket counts and history |
| `/admin/mail` | Send ledger, per-address quotas, policy and exceptions |
| `/admin/admins` | Administrator whitelist and roles (Owner only) |
| `/admin/audit` | Privileged-action log (Owner only) |
| `/admin/ai/*` | AI dashboard, providers, models, routing, API keys, logs, statistics (Owner only) |

Owners are **not** seeded at boot and are never promoted automatically. Run the
explicit one-time bootstrap (refuses if an Owner already exists unless the
explicit recovery confirmation is supplied):

```bash
cd backend
npm run admin:bootstrap-owner -- owner@example.com
```

The command stores only a scrypt hash and records `owner_bootstrapped` in the
audit log. After that, manage ordinary Admins from `/admin/admins`: create
with an initial password (shown once, must be changed at first sign-in), reset
the password (sessions revoked, forced change re-armed), suspend/restore,
revoke sessions or soft-delete while preserving audit and ticket history.
Owner accounts are protected from those lifecycle actions. The visitor
`emailProofToken` cannot open an admin session.

### Password sign-in (optional, per account)

The emailed code is the default path and keeps working unchanged. An operator
can additionally give one allow-listed address a password:

```bash
cd backend
npm run admin:password -- agent@example.com --username agent
```

This creates new accounts as ordinary admins only (never Owner) and resets the
password of an existing account while revoking all of that account's sessions.

The command prompts with echo disabled, or reads `NEXORA_ADMIN_PASSWORD` when
stdin is not a terminal. `NEXORA_ADMIN_PASSWORD` is consumed only by this
one-off CLI initialization script; it is not a server runtime variable and is
deliberately not listed in `backend/.env.example`. It upserts the administrator
row if the address is not on the allow-list yet, stores only a scrypt hash
(`scrypt$N$r$p$salt$key`), and never prints, logs or prints back the password.
Accounts without a password keep the `random$...` placeholder that no password
can satisfy.

Rules: the password is hashed exactly as typed (no trim, no case folding),
must be 10–200 printable ASCII characters, and is compared in constant time.
Every failed attempt — unknown address, disabled account, no password set,
wrong password — returns the same `401 invalid_credentials`, and the password
route shares the code route's IP and per-account rate limits. Audit rows record
the method only, never the password.

## Testing

```bash
npm --prefix backend test          # backend suite (node:test)
npm --prefix backend run db:check  # schema, integrity and foreign keys
npm test                           # frontend suite (Vitest + Testing Library)
npm run build                      # production frontend build
npx tsc --noEmit -p tsconfig.app.json
```

Latest run on this branch: **617 backend tests, 617 pass** (strict
`--unhandled-rejections=strict` mode) and **143 frontend tests, 143 pass**.
Verification-code and admin login tests stub the Resend endpoint, so no real
email is sent by either suite; password sign-in sends no email at all. AI tests
run against throwaway databases with a mocked OpenAI-compatible upstream — no
real NJFU AI Hub request is ever made by the suites. Frontend tests exercise
the API clients, tab-scoped credential storage, both support pages, the admin
login (code and password methods) and ticket console, the AI chat page and the
admin AI pages' access guard, duplicate-submit guards, closed-ticket
restrictions, mobile viewport rendering and refresh recovery.

## Database

Migrations live in `backend/src/database/migrations/` and are applied in order,
tracked by SQLite `PRAGMA user_version`:

| Version | File | Adds |
|---|---|---|
| 1 | `001_init.sql` | Contact messages, fixed-window rate limits |
| 2 | `002_feedback.sql` | Administrators, sessions, audit log, tickets, replies, events |
| 3 | `003_email_verification.sql` | Verification codes (hash only), send ledger |
| 4 | `004_admin_console.sql` | Admin email identities, CSRF/revocation columns, login codes, email policy |
| 5 | `005_username_unique.sql` | Case-insensitive unique index on administrator usernames (`COLLATE NOCASE`) |
| 6 | `006_user_accounts.sql` | Registered user accounts, sessions, email codes and send ledger; ticket ownership |
| 7 | `007_email_domain_allowlist.sql` | Database-backed registration email-domain allowlist |
| 8 | `008_admin_lifecycle.sql` | Forced password change, password timestamps and soft delete for administrators |
| 9 | `009_admin_permissions.sql` | Fine-grained permission catalogue and per-Admin grants |
| 10 | `010_admin_audit_sessions.sql` | Audit identity snapshots, login history and session indexes |
| 11 | `011_admin_impersonation.sql` | Owner impersonation sessions, audit context and impersonation capability |
| 12 | `012_ai_foundation.sql` | AI foundation: providers, models, conversations, messages, usage, settings + 5 owner-only permissions |
| 13 | `013_ai_admin_api.sql` | AI scheduling/settings columns (provider type, enabled, timeouts) |
| 14 | `014_ai_gateway_ledger.sql` | Gateway request ledger with idempotency (`request_id`) |
| 15 | `015_ai_chat_api.sql` | Chat quota reservations, conversation public IDs, message request IDs |

Run `npm --prefix backend run db:init` to create/upgrade the database and
`npm --prefix backend run db:check` to verify structure. Database files are
gitignored; never commit them.

## Deployment preparation

1. Configure `backend/.env` from `.env.example` with real secrets, `DB_PATH`,
   `ALLOWED_ORIGINS`, `PUBLIC_ORIGIN`, and the two optional Resend values. Set
   `ADMIN_COOKIE_SAMESITE=None` and `ADMIN_COOKIE_SECURE=true` when the SPA and
   API are on different sites. AI additionally requires
   `AI_KEY_ENCRYPTION_SECRET` (a dedicated random secret, independent of
   `IP_SALT`/`FORM_SECRET`) — without it provider keys cannot be decrypted and
   chat stays disabled (fail-closed).
2. Install backend dependencies with `npm ci` (the lock file is committed) and
   run `npm run db:init`. Then create the first Owner explicitly with
   `npm run admin:bootstrap-owner -- <owner-email>` (never automatic).
3. Run the API. Production front-end builds default to the published API
   `https://alexmike.lxi.be`; override with `VITE_API_BASE_URL` at build time
   if the API host changes, then rebuild with `npm run build`.
4. Deploy `dist/` to Cloudflare Pages. `public/_redirects` keeps SPA routes
   working. Sign in at `/admin/login` to verify the cookie/CSRF configuration.

Do not put `.env`, database files, tokens or private keys under version control.

## Roadmap / 待确认事项

- Confirm the final public domain (currently inherited from backend `PUBLIC_ORIGIN`).
- Make `emailProofToken` single-use; it is currently a replayable stateless HMAC.
- `emailProofToken` replay protection for the console is out of scope: the
  admin session uses independent one-time login codes and is not affected.
- Existing per-address sending overrides (created by earlier deployments) keep
  the IP limiter and global switch; confirm this is the intended abuse
  trade-off before go-live. New deployments start without an automatic override.
- The current Resend key is send-only; it cannot query domains or message status.

## Deploy to Cloudflare Pages

### Method 1: Git Integration (Recommended)

1. Push this project to a GitHub repository.
2. Log in to [Cloudflare Pages](https://pages.cloudflare.com).
3. Click **Create a project** → **Connect to Git**.
4. Select your repository.
5. Configure the build:
   - **Framework preset:** Vite
   - **Build command:** `npm run build`
   - **Build output directory:** `dist`
6. Click **Save and Deploy**.

Cloudflare will automatically build and deploy. The `public/_redirects` file ensures SPA routing works (all routes serve `index.html`).

### Method 2: Wrangler CLI

```bash
# Install Wrangler globally
npm install -g wrangler

# Build the project
npm run build

# Deploy to Cloudflare Pages
wrangler pages deploy dist --project-name nexora
```

## GitHub Upload

```bash
# Initialize git (if not already)
git init

# Add all files
git add .

# Commit
git commit -m "Initial commit: Nexora website"

# Add remote and push
git remote add origin https://github.com/your-username/nexora.git
git branch -M main
git push -u origin main
```

## SEO

- **Title:** Nexora | IT Consulting & Technology Solutions
- **Meta Description:** Configured per page via the `SEO` component
- **Open Graph:** Configured in `index.html`, updated per page
- **robots.txt:** Located in `public/robots.txt`
- **sitemap.xml:** Located in `public/sitemap.xml`
- **URL structure:** Clean paths (`/`, `/about`, `/services`, `/contact`, `/support`, `/ticket`, `/privacy`)

## License

© Nexora. All rights reserved.
