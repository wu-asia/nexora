import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "../config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(__dirname, "migrations");

let db = null;

/**
 * Executes migration files in filename order. Each file is applied once,
 * tracked by PRAGMA user_version. Migrations must be idempotent-safe:
 * a migration that fails rolls back and stops startup.
 */
function runMigrations(database) {
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();

  const current = database.pragma("user_version", { simple: true });

  files.forEach((file, index) => {
    const version = index + 1;
    if (version <= current) return;

    const sql = fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
    const apply = database.transaction(() => {
      database.exec(sql);
      database.pragma(`user_version = ${version}`);
    });

    try {
      apply();
      console.log(`[db] applied migration ${file}`);
    } catch (error) {
      throw new Error(`Migration ${file} failed: ${error.message}`);
    }
  });
}

export function getDb() {
  if (db) return db;

  db = new Database(config.dbPath);

  // WAL lets readers work while a write is in progress, and survives
  // abrupt shutdowns better than the default rollback journal.
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");
  db.pragma("busy_timeout = 5000");

  runMigrations(db);

  return db;
}

/**
 * Lightweight readiness probe for /health.
 * Returns true only if a trivial query succeeds.
 */
export function isDbUp() {
  try {
    getDb().prepare("SELECT 1 AS ok").get();
    return true;
  } catch {
    return false;
  }
}

export function closeDb() {
  if (db) {
    db.close();
    db = null;
  }
}
