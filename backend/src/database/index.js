import { openDatabase } from "./driver/index.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config/index.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const MIGRATIONS_DIR = path.join(__dirname, "migrations");

/**
 * Ordered migration list. Files are applied once and tracked by
 * PRAGMA user_version.
 *
 * The list is explicit rather than readdir-based: a stray .sql file dropped
 * into the migrations folder can never run by accident.
 */
const MIGRATIONS = [
  { version: 1, file: "001_init.sql", name: "contact form baseline" },
  { version: 2, file: "002_feedback.sql", name: "feedback & support centre" },
  { version: 3, file: "003_email_verification.sql", name: "email verification" },
  { version: 4, file: "004_admin_console.sql", name: "admin console foundation" },
  {
    version: 5,
    file: "005_username_unique.sql",
    name: "case-insensitive username uniqueness",
    /**
     * Read-only guard. A database that already holds two usernames differing
     * only by case would make the unique index fail with a raw SQLite error at
     * boot. Reporting the conflicting accounts is far more useful than that,
     * and nothing is renamed, merged or deleted here — the operator decides.
     */
    precheck(database) {
      const conflicts = database
        .prepare(
          `SELECT lower(username) AS folded,
                  group_concat(id) AS ids,
                  group_concat(username, ' | ') AS names
             FROM administrators
            GROUP BY lower(username)
           HAVING count(*) > 1`
        )
        .all();

      if (conflicts.length > 0) {
        const detail = conflicts
          .map((row) => `usernames [${row.names}] (ids ${row.ids})`)
          .join("; ");
        throw new Error(
          `Migration 005 cannot run: ${conflicts.length} username group(s) differ only by case: ` +
            `${detail}. Resolve these accounts manually (rename or merge) and restart. ` +
            `No data was modified.`
        );
      }
    },
  },
  {
    version: 6,
    file: "006_user_accounts.sql",
    name: "registered user accounts",
  },
  {
    version: 7,
    file: "007_email_domain_allowlist.sql",
    name: "email domain allowlist",
  },
  {
    version: 8,
    file: "008_admin_lifecycle.sql",
    name: "administrator account lifecycle",
  },
  {
    version: 9,
    file: "009_admin_permissions.sql",
    name: "fine-grained administrator permissions",
  },
  {
    version: 10,
    file: "010_admin_audit_sessions.sql",
    name: "admin login history, audit snapshots and session indexes",
  },
  {
    version: 11,
    file: "011_admin_impersonation.sql",
    name: "secure admin impersonation sessions and audit context",
  },
  {
    version: 12,
    file: "012_ai_foundation.sql",
    name: "AI providers, encrypted secrets, models, routing, chats and usage",
  },
  {
    version: 13,
    file: "013_ai_admin_api.sql",
    name: "AI admin API provider columns and scheduling settings",
  },
  {
    version: 14,
    file: "014_ai_gateway_ledger.sql",
    name: "AI gateway logical request id and duplicate-billing ledger",
  },
  {
    version: 15,
    file: "015_ai_chat_api.sql",
    name: "AI user chat public ids, message request ids and atomic quota ledger",
  },
  {
    version: 16,
    file: "016_ai_timeout_tuning.sql",
    name: "AI timeout tuning: widen the provider call window to 60s",
  },
  {
    version: 17,
    file: "017_ai_user_quota_management.sql",
    name: "Owner-managed per-user AI quota overrides and adjustment audit",
  },
  {
    version: 18,
    file: "018_ai_support_knowledge_and_quota_ledger.sql",
    name: "Support knowledge base, dual-bucket quota policy and token debt ledger",
  },
];

const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

let db = null;

function applyMigrations(database) {
  const current = database.pragma("user_version", { simple: true });

  if (current > LATEST_VERSION) {
    throw new Error(
      `Database schema version ${current} is newer than this build (${LATEST_VERSION}). ` +
        `Refusing to start — upgrade the code or restore a matching database.`
    );
  }

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;

    // Refuse before touching anything when the data cannot satisfy the new
    // constraint; the error text names the offending rows.
    if (typeof migration.precheck === "function") {
      migration.precheck(database);
    }

    const filePath = path.join(MIGRATIONS_DIR, migration.file);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Migration file missing: ${migration.file}`);
    }

    const sql = fs.readFileSync(filePath, "utf8");

    // Each migration runs in one transaction: a failure rolls back cleanly and
    // leaves user_version untouched, so it is retried on the next boot.
    const apply = database.transaction(() => {
      database.exec(sql);
      database.pragma(`user_version = ${migration.version}`);
    });

    try {
      apply();
      console.log(
        `[db] applied migration ${migration.version} (${migration.name})`
      );
    } catch (error) {
      throw new Error(`Migration ${migration.file} failed: ${error.message}`);
    }
  }
}

/**
 * Opens the database, applies pending migrations and returns the handle.
 * Called before the server listens, so a broken schema fails at boot rather
 * than on the first request.
 */
export function getDb() {
  if (db) return db;

  db = openDatabase(config.dbPath, config.dbDriver);

  // WAL lets readers work during a write and survives abrupt shutdowns
  // better than the default rollback journal.
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  applyMigrations(db);

  return db;
}

/**
 * Runs `fn` inside a SQLite transaction and returns its result.
 *
 * Note the double call: better-sqlite3's db.transaction() returns a wrapped
 * function; it must be invoked to actually run. Passing a non-function or
 * forgetting the invocation would silently yield undefined instead of the
 * caller's value, so this helper exists to make that mistake impossible.
 *
 * Any extra arguments are forwarded to `fn`.
 */
export function transaction(fn, ...args) {
  if (typeof fn !== "function") {
    throw new TypeError("transaction(fn) expects a function");
  }
  return getDb().transaction(fn)(...args);
}

/**
 * Readiness probe for /health. Returns false rather than throwing so the
 * route can answer 503 without leaking the error text.
 */
export function isDbUp() {
  try {
    const row = getDb().prepare("SELECT 1 AS ok").get();
    return row?.ok === 1;
  } catch {
    return false;
  }
}

/**
 * Structural self-check used by `npm run db:check` and the test suite.
 */
export function inspectSchema() {
  const database = getDb();

  const expected = [
    "ai_chat_quota_reservations",
    "ai_knowledge_articles",
    "ai_knowledge_terms",
    "ai_scope_rules",
    "ai_token_daily_buckets",
    "ai_token_ledger",
    "ai_user_quota_policies",
    "ai_conversations",
    "ai_messages",
    "ai_models",
    "ai_providers",
    "ai_provider_secrets",
    "ai_request_logs",
    "ai_routing_policies",
    "ai_settings",
    "ai_usage_events",
    "ai_user_quota_adjustments",
    "ai_user_quota_overrides",
    "administrators",
    "admin_audit_log",
    "admin_impersonations",
    "admin_login_codes",
    "admin_login_history",
    "admin_permissions",
    "admin_permission_grants",
    "admin_sessions",
    "email_domain_allowlist",
    "email_policy",
    "email_policy_overrides",
    "email_send_log",
    "email_verification_codes",
    "feedback",
    "feedback_events",
    "feedback_replies",
    "user_email_codes",
    "user_email_send_log",
    "user_events",
    "user_sessions",
    "users",
  ];

  const tables = database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name);

  // Reports rows that violate a declared relation, and any page corruption.
  const foreignKeyErrors = database.pragma("foreign_key_check");
  const integrity = database.pragma("integrity_check", { simple: true });

  return {
    ok: integrity === "ok" && foreignKeyErrors.length === 0,
    version: database.pragma("user_version", { simple: true }),
    expectedVersion: LATEST_VERSION,
    integrity,
    tables,
    missing: expected.filter((name) => !tables.includes(name)),
    foreignKeyErrors,
  };
}

export function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}

export { LATEST_VERSION, applyMigrations };
