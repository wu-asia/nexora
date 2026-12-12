/**
 * Transaction semantics for both adapters: commit, rollback, return values,
 * argument forwarding, nested SAVEPOINTs and error preservation.
 */
import test, { describe } from "node:test";
import assert from "node:assert/strict";
import {
  isNativeAvailable,
  isBuiltinAvailable,
  openDatabase,
} from "../src/database/driver/index.js";

const drivers = [];
if (isNativeAvailable()) drivers.push("better-sqlite3");
if (isBuiltinAvailable()) drivers.push("node:sqlite");

for (const driver of drivers) {
  describe(`transactions: ${driver}`, () => {
    function fixture(t) {
      const db = openDatabase(":memory:", driver);
      db.exec(
        "CREATE TABLE t (id INTEGER PRIMARY KEY, label TEXT UNIQUE, n INTEGER DEFAULT 0)"
      );
      t.after(() => {
        try {
          db.close();
        } catch {
          // already closed by a test
        }
      });
      return db;
    }

    test("transaction() returns the wrapped function result", (t) => {
      const db = fixture(t);
      assert.equal(
        db.transaction(() => {
          db.prepare("INSERT INTO t (label) VALUES (?)").run("a");
          return 42;
        })(),
        42
      );
    });

    test("committed writes are visible", (t) => {
      const db = fixture(t);
      db.transaction(() => {
        db.prepare("INSERT INTO t (label) VALUES (?)").run("a");
      })();
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM t").get().n, 1);
    });

    test("a thrown error is rethrown unchanged", (t) => {
      const db = fixture(t);
      const boom = new Error("BOOM");
      assert.throws(
        () =>
          db.transaction(() => {
            throw boom;
          })(),
        (err) => err === boom
      );
    });

    test("a failed transaction rolls back all writes", (t) => {
      const db = fixture(t);
      assert.throws(() =>
        db.transaction(() => {
          db.prepare("INSERT INTO t (label) VALUES (?)").run("a");
          db.prepare("INSERT INTO t (label) VALUES (?)").run("b");
          throw new Error("abort");
        })()
      );
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM t").get().n, 0);
    });

    test("nested transactions commit both levels", (t) => {
      const db = fixture(t);
      db.transaction(() => {
        db.prepare("INSERT INTO t (label) VALUES (?)").run("outer");
        db.transaction(() => {
          db.prepare("INSERT INTO t (label) VALUES (?)").run("inner");
        })();
      })();
      assert.deepEqual(
        db.prepare("SELECT label FROM t ORDER BY id").all().map((r) => r.label),
        ["outer", "inner"]
      );
    });

    test("nested rollback undoes only the inner level", (t) => {
      const db = fixture(t);
      db.transaction(() => {
        db.prepare("INSERT INTO t (label) VALUES (?)").run("outer");
        try {
          db.transaction(() => {
            db.prepare("INSERT INTO t (label) VALUES (?)").run("inner");
            throw new Error("inner abort");
          })();
        } catch {
          // expected: inner failure must not abort the outer transaction
        }
        db.prepare("INSERT INTO t (label) VALUES (?)").run("after-inner");
      })();
      assert.deepEqual(
        db.prepare("SELECT label FROM t ORDER BY id").all().map((r) => r.label),
        ["outer", "after-inner"]
      );
    });

    test("extra arguments are forwarded to the transaction body", (t) => {
      const db = fixture(t);
      const result = db.transaction((label, n) => {
        db.prepare("INSERT INTO t (label, n) VALUES (?, ?)").run(label, n);
        return label + n;
      })("a", 7);
      assert.equal(result, "a7");
      assert.equal(db.prepare("SELECT n FROM t WHERE label = ?").get("a").n, 7);
    });

    test("a transaction wrapper can be invoked more than once", (t) => {
      const db = fixture(t);
      const add = db.transaction((label) =>
        db.prepare("INSERT INTO t (label) VALUES (?)").run(label).changes
      );
      assert.equal(add("a"), 1);
      assert.equal(add("b"), 1);
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM t").get().n, 2);
    });

    test("transaction() rejects a non-function", (t) => {
      const db = fixture(t);
      assert.throws(() => db.transaction("not a function"), TypeError);
    });
  });
}

test("transaction tests ran against at least one driver", () => {
  assert.ok(drivers.length > 0);
});
