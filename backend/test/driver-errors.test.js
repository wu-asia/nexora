/**
 * SQLite error normalization tests.
 *
 * This is the R1 gap identified in the design document: the application checks
 * `error.code.startsWith("SQLITE_CONSTRAINT")` in four places, so a raw
 * node:sqlite error (code ERR_SQLITE_ERROR) would escape business handling and
 * become a 500. These tests pin the translation and the resulting behaviour.
 */
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  isNativeAvailable,
  isBuiltinAvailable,
  openDatabase,
} from "../src/database/driver/index.js";
import {
  sqliteCodeFromErrcode,
  normalizeSqliteError,
} from "../src/database/driver/errors.js";

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

test("errcode maps UNIQUE / NOT NULL / FOREIGN KEY / CHECK / PRIMARY KEY", () => {
  assert.equal(sqliteCodeFromErrcode(2067), "SQLITE_CONSTRAINT_UNIQUE");
  assert.equal(sqliteCodeFromErrcode(1299), "SQLITE_CONSTRAINT_NOTNULL");
  assert.equal(sqliteCodeFromErrcode(787), "SQLITE_CONSTRAINT_FOREIGNKEY");
  assert.equal(sqliteCodeFromErrcode(275), "SQLITE_CONSTRAINT_CHECK");
  assert.equal(sqliteCodeFromErrcode(1555), "SQLITE_CONSTRAINT_PRIMARYKEY");
});

test("errcode maps non-constraint SQLite codes", () => {
  assert.equal(sqliteCodeFromErrcode(1), "SQLITE_ERROR");
  assert.equal(sqliteCodeFromErrcode(5), "SQLITE_BUSY");
  assert.equal(sqliteCodeFromErrcode(8), "SQLITE_READONLY");
});

test("a missing errcode is not converted into a fake database error", () => {
  assert.equal(sqliteCodeFromErrcode(undefined), null);
  assert.equal(sqliteCodeFromErrcode(0), null);
});

test("a node:sqlite shaped error is normalized to native shape", () => {
  const raw = new Error("UNIQUE constraint failed: t.u");
  raw.code = "ERR_SQLITE_ERROR";
  raw.errcode = 2067;
  raw.errstr = "constraint failed";

  const normalized = normalizeSqliteError(raw);
  assert.equal(normalized.name, "SqliteError");
  assert.equal(normalized.code, "SQLITE_CONSTRAINT_UNIQUE");
  assert.equal(normalized.message, raw.message);
  assert.equal(normalized.errcode, 2067);
  assert.equal(normalized.cause, raw);
});

test("an already native error is returned unchanged", () => {
  const native = new Error("UNIQUE constraint failed: t.u");
  native.name = "SqliteError";
  native.code = "SQLITE_CONSTRAINT_UNIQUE";
  assert.equal(normalizeSqliteError(native), native);
});

test("an unrelated JavaScript error is returned unchanged", () => {
  const jsError = new TypeError("bad argument");
  jsError.code = "ERR_INVALID_ARG_TYPE";
  assert.equal(normalizeSqliteError(jsError), jsError);
});

const drivers = [];
if (isNativeAvailable()) drivers.push("better-sqlite3");
if (isBuiltinAvailable()) drivers.push("node:sqlite");

for (const driver of drivers) {
  describe(`constraint errors through ${driver}`, () => {
    function fixture(t) {
      const db = openDatabase(":memory:", driver);
      db.exec(
        `PRAGMA foreign_keys = ON;
         CREATE TABLE p (id INTEGER PRIMARY KEY, u TEXT UNIQUE NOT NULL, n INTEGER CHECK (n > 0));
         CREATE TABLE c (pid INTEGER REFERENCES p(id));`
      );
      t.after(() => db.close());
      return db;
    }

    test("UNIQUE violation exposes SQLITE_CONSTRAINT_UNIQUE", (t) => {
      const db = fixture(t);
      db.prepare("INSERT INTO p (u, n) VALUES (?, ?)").run("x", 1);
      assert.throws(
        () => db.prepare("INSERT INTO p (u, n) VALUES (?, ?)").run("x", 2),
        (err) => err.code === "SQLITE_CONSTRAINT_UNIQUE"
      );
    });

    test("NOT NULL violation exposes SQLITE_CONSTRAINT_NOTNULL", (t) => {
      const db = fixture(t);
      assert.throws(
        () => db.prepare("INSERT INTO p (u, n) VALUES (?, ?)").run(null, 1),
        (err) => err.code === "SQLITE_CONSTRAINT_NOTNULL"
      );
    });

    test("FOREIGN KEY violation exposes SQLITE_CONSTRAINT_FOREIGNKEY", (t) => {
      const db = fixture(t);
      assert.throws(
        () => db.prepare("INSERT INTO c (pid) VALUES (?)").run(999),
        (err) => err.code === "SQLITE_CONSTRAINT_FOREIGNKEY"
      );
    });

    test("CHECK violation exposes SQLITE_CONSTRAINT_CHECK", (t) => {
      const db = fixture(t);
      assert.throws(
        () => db.prepare("INSERT INTO p (u, n) VALUES (?, ?)").run("x", -1),
        (err) => err.code === "SQLITE_CONSTRAINT_CHECK"
      );
    });
  });

  test(`insertCode() returns a conflict result instead of throwing (${driver})`, () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `nexora-err-${driver.replace(/:/, "-")}-`));
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { insertCode } = await import("./src/repositories/adminLoginCodes.js");
         const args = { email: "admin@example.test", codeHash: "hash", expiresAt: "2099-01-01 00:00:00" };
         const a = insertCode(args);
         const b = insertCode(args);
         console.log(JSON.stringify({ a, b }));`,
      ],
      {
        cwd: backendRoot,
        encoding: "utf8",
        env: {
          ...process.env,
          DB_PATH: path.join(dir, "app.db"),
          DB_DRIVER: driver,
          IP_SALT: "test-salt-value-long-enough",
          FORM_SECRET: "test-form-secret-long-enough",
          ADMIN_TOKEN: "",
          LOG_LEVEL: "error",
        },
      }
    );
    fs.rmSync(dir, { recursive: true, force: true });
    assert.equal(result.status, 0, result.stderr);
    // The driver logs "[db] driver=..." lines; the JSON result is the last line.
    const jsonLine = result.stdout
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.startsWith("{"))
      .at(-1);
    assert.ok(jsonLine, `no result JSON in stdout: ${result.stdout}`);
    assert.deepEqual(JSON.parse(jsonLine), {
      a: { ok: true, id: 1 },
      b: { ok: false, reason: "conflict" },
    });
  });
}

test("constraint tests ran against at least one driver", () => {
  assert.ok(drivers.length > 0);
});
