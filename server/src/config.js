import "dotenv/config";
import fs from "node:fs";
import path from "node:path";

/**
 * Reads and validates environment configuration once at startup.
 * Fails fast with a clear message instead of silently running
 * with insecure defaults.
 */

function required(name) {
  const value = process.env[name];
  if (!value || !value.trim()) {
    throw new Error(
      `Missing required environment variable: ${name}. ` +
        `Copy server/.env.example to server/.env and fill it in.`
    );
  }
  return value.trim();
}

function optional(name, fallback = "") {
  const value = process.env[name];
  return value && value.trim() ? value.trim() : fallback;
}

const isProduction = process.env.NODE_ENV === "production";

// Placeholder values shipped in .env.example — refuse to start with them
// in production, warn loudly in development.
const PLACEHOLDERS = new Set([
  "change-me-to-a-long-random-string",
  "change-me-to-another-long-random-string",
]);

function secret(name) {
  const value = required(name);
  if (PLACEHOLDERS.has(value)) {
    const message =
      `${name} is still set to its placeholder value. Generate a real secret, e.g. ` +
      `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`;
    if (isProduction) throw new Error(message);
    console.warn(`[config] WARNING: ${message}`);
  }
  if (value.length < 16) {
    throw new Error(`${name} must be at least 16 characters long.`);
  }
  return value;
}

const port = Number.parseInt(optional("PORT", "3000"), 10);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error("PORT must be an integer between 1 and 65535.");
}

const dbPath = path.resolve(optional("DB_PATH", "./data/nexora.db"));

// Ensure the database directory exists before SQLite tries to open the file.
fs.mkdirSync(path.dirname(dbPath), { recursive: true });

const allowedOrigins = optional(
  "ALLOWED_ORIGINS",
  "http://localhost:5173"
)
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);

const adminToken = optional("ADMIN_TOKEN", "");

export const config = {
  isProduction,
  port,
  dbPath,
  allowedOrigins,
  // An empty admin token means the admin routes are switched off entirely.
  adminToken,
  adminEnabled: adminToken.length > 0,
  ipSalt: secret("IP_SALT"),
  formSecret: secret("FORM_SECRET"),
  logLevel: optional("LOG_LEVEL", "info"),
  // Anti-bot: a submission faster than this is treated as automated.
  minSubmitSeconds: Number.parseInt(optional("MIN_SUBMIT_SECONDS", "3"), 10),
  // Anti-bot: form tokens older than this are rejected (stale page).
  maxFormAgeSeconds: Number.parseInt(
    optional("MAX_FORM_AGE_SECONDS", "21600"),
    10
  ),
  bodyLimit: optional("BODY_LIMIT", "64kb"),
  // Rate limits are tunable so tests can exercise them deterministically.
  rateLimitPerIp: Number.parseInt(optional("RATE_LIMIT_PER_IP", "3"), 10),
  rateLimitIpWindowSeconds: Number.parseInt(
    optional("RATE_LIMIT_IP_WINDOW_SECONDS", "600"),
    10
  ),
  rateLimitGlobal: Number.parseInt(optional("RATE_LIMIT_GLOBAL", "200"), 10),
  rateLimitGlobalWindowSeconds: Number.parseInt(
    optional("RATE_LIMIT_GLOBAL_WINDOW_SECONDS", "3600"),
    10
  ),
};
