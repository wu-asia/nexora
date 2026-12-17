/**
 * Migration 006 upgrade path.
 *
 * Builds a v5 database by applying migrations 001–005 directly, inserts a
 * pre-existing guest ticket, then boots the real migration runner and checks
 * that only 006 is applied and the legacy data is preserved.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.join(HERE, "../src/database/migrations");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-upgrade-"));
const dbPath = path.join(tmpDir, "v5.db");

process.env.DB_PATH = dbPath;
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

// Build the v5 schema with the raw driver before the app's singleton opens it.
const { openDatabase } = await import("../src/database/driver/index.js");
const legacy = openDatabase(dbPath, "auto");
legacy.pragma("foreign_keys = ON");
for (const file of [
  "001_init.sql",
  "002_feedback.sql",
  "003_email_verification.sql",
  "004_admin_console.sql",
  "005_username_unique.sql",
]) {
  legacy.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
}
legacy.pragma("user_version = 5");
legacy
  .prepare(
    `INSERT INTO feedback (reference, type, title, description, status, access_token_hash)
     VALUES ('NX-LEGACY01', 'bug', 'Legacy guest ticket', 'Written before accounts existed.', 'new', 'legacyhash')`
  )
  .run();
legacy.close();

const { getDb, closeDb, LATEST_VERSION, inspectSchema } = await import(
  "../src/database/index.js"
);

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("a v5 database upgrades to the latest version and keeps existing tickets untouched", () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 11);
  assert.equal(db.pragma("user_version", { simple: true }), 11);
  assert.deepEqual(inspectSchema().missing, []);

  const legacyRow = db
    .prepare("SELECT reference, user_id, claimed_at FROM feedback WHERE reference = 'NX-LEGACY01'")
    .get();
  assert.ok(legacyRow);
  assert.equal(legacyRow.user_id, null);
  assert.equal(legacyRow.claimed_at, null);

  // Migration 007 seeds the legacy 31-domain allowlist.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM email_domain_allowlist").get().n, 31);
  assert.ok(
    db.prepare("SELECT 1 AS ok FROM email_domain_allowlist WHERE domain = 'gmail.com'").get()
  );

  // Ownership tables are usable immediately.
  const info = db
    .prepare(
      "INSERT INTO users (email, password_hash) VALUES ('upgrade@gmail.com', 'scrypt$placeholder')"
    )
    .run();
  assert.ok(Number(info.lastInsertRowid) > 0);

  // Case-insensitive uniqueness is enforced by SQLite.
  assert.throws(() =>
    db
      .prepare(
        "INSERT INTO users (email, password_hash) VALUES ('UPGRADE@gmail.com', 'scrypt$placeholder')"
      )
      .run()
  );

  // Migration 008 adds lifecycle columns with compatibility defaults.
  const adminCols = db
    .prepare("PRAGMA table_info(administrators)")
    .all()
    .map((row) => row.name);
  assert.ok(adminCols.includes("must_change_password"));
  assert.ok(adminCols.includes("password_updated_at"));
  assert.ok(adminCols.includes("deleted_at"));
});
