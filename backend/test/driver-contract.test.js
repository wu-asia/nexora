/**
 * Per-driver contract tests.
 *
 * Every case runs against a throwaway on-disk SQLite file using a specific
 * driver. Both adapters must expose identical observable behaviour for the API
 * the application uses. A driver missing from the environment is skipped with
 * an explicit reason.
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

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

const drivers = [];
if (isNativeAvailable()) drivers.push("better-sqlite3");
if (isBuiltinAvailable()) drivers.push("node:sqlite");

/** Fresh isolated file per test; removed in after(). */
function createFixture(t, driver, name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `nexora-${name}-`));
  const db = openDatabase(path.join(dir, "fixture.db"), driver);
  t.after(() => {
    try {
      db.close();
    } catch {
      // A test that intentionally closed the database is fine.
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  db.exec(
    `CREATE TABLE items (
       id   INTEGER PRIMARY KEY AUTOINCREMENT,
       name TEXT UNIQUE NOT NULL,
       note TEXT
     );
     CREATE TABLE child (item_id INTEGER REFERENCES items(id));`
  );
  return db;
}

for (const driver of drivers) {
  describe(`driver contract: ${driver}`, () => {
    test("run() reports lastInsertRowid and changes", (t) => {
      const db = createFixture(t, driver, "run");
      const info = db.prepare("INSERT INTO items (name, note) VALUES (?, ?)").run("a", "n");
      assert.equal(typeof info.lastInsertRowid, "number");
      assert.equal(info.lastInsertRowid, 1);
      assert.equal(info.changes, 1);
    });

    test("UPDATE changes reflects affected rows", (t) => {
      const db = createFixture(t, driver, "changes");
      db.prepare("INSERT INTO items (name, note) VALUES (?, ?)").run("a", "n");
      db.prepare("INSERT INTO items (name, note) VALUES (?, ?)").run("b", "n");
      assert.equal(db.prepare("UPDATE items SET note = ?").run("x").changes, 2);
    });

    test("get() returns a row or undefined", (t) => {
      const db = createFixture(t, driver, "get");
      db.prepare("INSERT INTO items (name) VALUES (?)").run("a");
      const row = db.prepare("SELECT * FROM items WHERE name = ?").get("a");
      assert.equal(row.name, "a");
      assert.equal(db.prepare("SELECT * FROM items WHERE name = ?").get("missing"), undefined);
    });

    test("all() returns rows or an empty array", (t) => {
      const db = createFixture(t, driver, "all");
      db.prepare("INSERT INTO items (name) VALUES (?)").run("a");
      assert.equal(db.prepare("SELECT * FROM items").all().length, 1);
      assert.deepEqual(db.prepare("SELECT * FROM items WHERE id = ?").all(999), []);
    });

    test("undefined bindings become SQL NULL (native semantics)", (t) => {
      const db = createFixture(t, driver, "undefined");
      const info = db.prepare("INSERT INTO items (name, note) VALUES (?, ?)").run("a", undefined);
      assert.equal(info.changes, 1);
      assert.equal(db.prepare("SELECT note FROM items WHERE id = ?").get(1).note, null);
    });

    test("a single array argument is accepted as bindings", (t) => {
      const db = createFixture(t, driver, "arraybind");
      db.prepare("INSERT INTO items (name, note) VALUES (?, ?)").run(["a", "note"]);
      assert.equal(db.prepare("SELECT note FROM items WHERE name = ?").get("a").note, "note");
    });

    test("pragma(simple:true) returns a scalar", (t) => {
      const db = createFixture(t, driver, "pragmasimple");
      assert.equal(db.pragma("user_version", { simple: true }), 0);
      assert.equal(db.pragma("integrity_check", { simple: true }), "ok");
    });

    test("pragma write is reflected by a subsequent read", (t) => {
      const db = createFixture(t, driver, "pragmawrite");
      db.pragma("user_version = 4");
      assert.equal(db.pragma("user_version", { simple: true }), 4);
    });

    test("pragma without simple returns row objects", (t) => {
      const db = createFixture(t, driver, "pragarow");
      const rows = db.pragma("foreign_key_list(child)");
      assert.ok(Array.isArray(rows));
      assert.equal(rows[0].table, "items");
      assert.deepEqual(db.pragma("foreign_key_check"), []);
    });

    test("startup pragmas are effective", (t) => {
      const db = createFixture(t, driver, "startuppragma");
      db.pragma("foreign_keys = ON");
      db.pragma("busy_timeout = 5000");
      assert.equal(db.pragma("foreign_keys", { simple: true }), 1);
      assert.equal(db.pragma("busy_timeout", { simple: true }), 5000);
    });

    test("exec() runs multiple statements", (t) => {
      const db = createFixture(t, driver, "exec");
      db.exec(
        `INSERT INTO items (name) VALUES ('m1');
         INSERT INTO items (name) VALUES ('m2');`
      );
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM items").get().n, 2);
    });

    test("unsupported native-only methods fail loudly", (t) => {
      const db = createFixture(t, driver, "unsupported");
      if (driver === "node:sqlite") {
        assert.throws(() => db.prepare("SELECT 1").iterate(), /does not implement/);
        assert.throws(() => db.backup(), /does not implement/);
      } else {
        // The native driver really provides these; verify the contract is the
        // same for the methods the application relies on instead.
        assert.equal(typeof db.prepare("SELECT 1").all, "function");
      }
    });

    test("database close is observable", (t) => {
      const db = createFixture(t, driver, "close");
      db.close();
      assert.throws(() => db.prepare("SELECT 1").all());
    });

    test("migrations 1-8 apply and survive reopen", (t) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), `nexora-migrations-${driver.replace(/:/, "-")}-`));
      t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
      const dbPath = path.join(dir, "app.db");

      const run = (script) =>
        spawnSync(process.execPath, ["--input-type=module", "-e", script], {
          cwd: backendRoot,
          encoding: "utf8",
          env: {
            ...process.env,
            DB_PATH: dbPath,
            DB_DRIVER: driver,
            IP_SALT: "test-salt-value-long-enough",
            FORM_SECRET: "test-form-secret-long-enough",
            ADMIN_TOKEN: "",
            LOG_LEVEL: "error",
          },
        });

      const first = run(
        `const m = await import("./src/database/index.js");
         const r = m.inspectSchema();
         console.log(JSON.stringify({ version: r.version, ok: r.ok, missing: r.missing.length, integrity: r.integrity }));
         m.closeDb();`
      );
      assert.equal(first.status, 0, first.stderr);
      // Driver/migration logs precede the JSON result line.
      const firstJson = first.stdout
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.startsWith("{"))
        .at(-1);
      assert.deepEqual(JSON.parse(firstJson), {
        version: 11,
        ok: true,
        missing: 0,
        integrity: "ok",
      });

      const second = run(
        `const m = await import("./src/database/index.js");
         const r = m.inspectSchema();
         console.log(JSON.stringify({ version: r.version, ok: r.ok }));
         m.closeDb();`
      );
      assert.equal(second.status, 0, second.stderr);
      const secondJson = second.stdout
        .trim()
        .split(/\r?\n/)
        .filter((line) => line.startsWith("{"))
        .at(-1);
      assert.deepEqual(JSON.parse(secondJson), { version: 11, ok: true });
    });
  });
}

test("at least one driver is available for contract testing", () => {
  assert.ok(drivers.length > 0, "Neither better-sqlite3 nor node:sqlite is available");
});
