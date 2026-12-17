/**
 * Migration 005 safety check.
 *
 * Enforcing case-insensitive username uniqueness must never rewrite existing
 * rows. If a database already holds "Dup" and "dup", the migration has to stop
 * with a readable message and leave the data untouched — the operator decides
 * which account keeps the name.
 *
 * The migration runs inside database/index.js, which caches a single handle,
 * so each case is exercised in a child process against its own file.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const backendRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const migrationsDir = path.join(backendRoot, "src", "database", "migrations");

async function openRaw(dbPath) {
  try {
    const { default: Database } = await import("better-sqlite3");
    return new Database(dbPath);
  } catch {
    const { DatabaseSync } = await import("node:sqlite");
    return new DatabaseSync(dbPath);
  }
}

/** Builds a schema at version 4, the state a production database is in today. */
async function seedVersion4(dbPath, usernames) {
  const database = await openRaw(dbPath);
  for (const file of ["001_init.sql", "002_feedback.sql", "003_email_verification.sql", "004_admin_console.sql"]) {
    database.exec(fs.readFileSync(path.join(migrationsDir, file), "utf8"));
  }
  for (const [index, username] of usernames.entries()) {
    database
      .prepare(
        `INSERT INTO administrators (username, password_hash, role, email)
         VALUES (?, ?, 'admin', ?)`
      )
      .run(username, `random$${"a".repeat(64)}`, `seed${index}@gmail.com`);
  }
  database.exec("PRAGMA user_version = 4");
  const close = database.close?.bind(database);
  if (close) close();
}

function runMigration(dbPath) {
  return spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `const m = await import("./src/database/index.js");
       const r = m.inspectSchema();
       console.log(JSON.stringify({ version: r.version, ok: r.ok }));
       m.closeDb();`,
    ],
    {
      cwd: backendRoot,
      encoding: "utf8",
      env: {
        ...process.env,
        DB_PATH: dbPath,
        IP_SALT: "test-salt-value-long-enough",
        FORM_SECRET: "test-form-secret-long-enough",
        ADMIN_TOKEN: "",
        ADMIN_OWNER_EMAIL: "",
        LOG_LEVEL: "error",
      },
    }
  );
}

async function readState(dbPath) {
  const database = await openRaw(dbPath);
  const version = database.prepare("PRAGMA user_version").get();
  const usernames = database
    .prepare("SELECT username FROM administrators ORDER BY id")
    .all()
    .map((row) => row.username);
  const indexes = database
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'administrators'")
    .all()
    .map((row) => row.name);
  const close = database.close?.bind(database);
  if (close) close();
  return { version: Object.values(version)[0], usernames, indexes };
}

test("a case-only duplicate stops the migration without changing data", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-mig5-conflict-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, "conflict.db");

  await seedVersion4(dbPath, ["Dup_Name", "dup_name"]);
  const before = await readState(dbPath);

  const result = runMigration(dbPath);
  assert.notEqual(result.status, 0, "the process must refuse to start");
  assert.match(result.stderr + result.stdout, /differ only by case/);
  assert.match(result.stderr + result.stdout, /No data was modified/);

  const after = await readState(dbPath);
  assert.equal(after.version, 4, "user_version must stay at 4");
  assert.deepEqual(after.usernames, before.usernames, "usernames must be untouched");
  assert.equal(after.indexes.includes("idx_admin_username_nocase"), false);
});

test("a clean database migrates to the latest version and gains the NOCASE index", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-mig5-clean-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dbPath = path.join(dir, "clean.db");

  await seedVersion4(dbPath, ["Alex", "alex_2"]);
  const result = runMigration(dbPath);
  assert.equal(result.status, 0, result.stderr);

  const json = result.stdout
    .trim()
    .split(/\r?\n/)
    .filter((line) => line.startsWith("{"))
    .at(-1);
  assert.deepEqual(JSON.parse(json), { version: 11, ok: true });

  const after = await readState(dbPath);
  assert.equal(after.version, 11);
  assert.deepEqual(after.usernames, ["Alex", "alex_2"], "casing is preserved");
  assert.ok(after.indexes.includes("idx_admin_username_nocase"));
});
