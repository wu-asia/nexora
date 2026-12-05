# Nexora API

Contact form backend for the Nexora website. Express + SQLite, served over an
InstaBox published HTTPS port.

## What it does

| Endpoint | Auth | Purpose |
|---|---|---|
| `GET /health` | none | Uptime + coarse DB flag |
| `GET /api/contact/token` | none | Signed timestamp for anti-bot submit timing |
| `POST /api/contact` | none | Accept a contact submission |
| `GET /api/admin/messages` | Bearer | Paginated message list |
| `GET /api/admin/messages/:id` | Bearer | Full message |
| `PATCH /api/admin/messages/:id` | Bearer | Update `status` (new / read / archived) |

Admin routes answer `503` when `ADMIN_TOKEN` is empty — they never run
unauthenticated.

## Local development

```bash
cd server
npm install
cp .env.example .env      # then fill in real secrets
npm run dev               # http://localhost:3000
npm test                  # 48 tests
```

Generate secrets:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## Configuration

All values come from `server/.env` (never committed). See `.env.example`.

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `3000` | Port to listen on |
| `DB_PATH` | `./data/nexora.db` | Use `/data/nexora/data.db` in the sandbox |
| `ALLOWED_ORIGINS` | `http://localhost:5173` | Comma-separated CORS allow-list, no trailing slash |
| `IP_SALT` | — | Salt for IP hashing (required, ≥16 chars) |
| `FORM_SECRET` | — | HMAC key for form tokens (required, ≥16 chars) |
| `ADMIN_TOKEN` | empty | Empty disables admin routes |
| `MIN_SUBMIT_SECONDS` | `3` | Submissions faster than this are rejected |
| `MAX_FORM_AGE_SECONDS` | `21600` | Stale form tokens are rejected |
| `RATE_LIMIT_PER_IP` | `3` | Per-IP submissions per window |
| `RATE_LIMIT_IP_WINDOW_SECONDS` | `600` | Per-IP window |
| `RATE_LIMIT_GLOBAL` | `200` | Global submissions per window |
| `BODY_LIMIT` | `64kb` | Max request body |

## Deploy to the InstaBox sandbox

Run inside the sandbox:

```bash
mkdir -p /data/nexora
cd /data/nexora && git clone https://github.com/wu-asia/nexora.git app
cd app/server && npm install --omit=dev
cp .env.example .env        # edit: DB_PATH=/data/nexora/data.db, real secrets
```

Start it as a detached process so it survives the SSH session:

```bash
cd /data/nexora/app/server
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
