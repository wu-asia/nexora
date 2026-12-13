/**
 * Hardening tests for the three low-risk edges found in the Stage 2.5 audit:
 *
 *   A-1  new DatabaseSync(dbPath) failure was not routed through call(),
 *        so startup errors kept the raw ERR_SQLITE_ERROR shape.
 *   A-2  assertDatabaseContract() failure left the just-opened handle open.
 *   A-3  a rollback failure attached to a frozen thrown value was silently
 *        discarded by an inner try/catch.
 *
 * Driver-dependent cases guard on availability and never pretend an absent
 * driver passed, matching the convention in driver-selection.test.js.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  isNativeAvailable,
  isBuiltinAvailable,
} from "../src/database/driver/index.js";
import { openBuiltinDatabase } from "../src/database/driver/builtin.js";
import { openNativeDatabase } from "../src/database/driver/native.js";
import {
  attachDiagnostic,
  verifyDatabaseContract,
} from "../src/database/driver/contract.js";

const nativeAvailable = isNativeAvailable();
const builtinAvailable = isBuiltinAvailable();

/** Capture console.warn without leaking the stub into other tests. */
function startWarnCapture() {
  const lines = [];
  const original = console.warn;
  console.warn = (...args) => lines.push(args.map(String).join(" "));
  return { lines, restore: () => { console.warn = original; } };
}

/** Create a directory to use as an unopenable database path. */
function withTempDirectory(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-hardening-"));
  try {
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** End the transaction inside fn so the following ROLLBACK itself fails. */
function transactionWithFailingRollback(db, thrownValue) {
  db.transaction(() => {
    db.exec("COMMIT");
    throw thrownValue;
  })();
}

// ---------------------------------------------------------------------------
// A-1: constructor-time SQLite errors are normalized
// ---------------------------------------------------------------------------

test(
  "A-1 node:sqlite open failure becomes SqliteError with SQLITE_* code",
  { skip: builtinAvailable ? false : "node:sqlite unavailable" },
  () => {
    withTempDirectory((dir) => {
      assert.throws(
        () => openBuiltinDatabase(dir),
        (error) => {
          assert.equal(error.name, "SqliteError");
          assert.equal(error.code, "SQLITE_CANTOPEN");
          assert.match(error.message, /unable to open database file/);
          assert.equal(typeof error.errcode, "number");
          assert.ok(error.cause instanceof Error);
          assert.equal(error.cause.code, "ERR_SQLITE_ERROR");
          return true;
        }
      );
    });
  }
);

test("A-1 both available drivers expose SQLITE_* for an unopenable path", () => {
  withTempDirectory((dir) => {
    const opens = [];
    if (builtinAvailable) opens.push(["node:sqlite", openBuiltinDatabase]);
    if (nativeAvailable) opens.push(["better-sqlite3", openNativeDatabase]);

    for (const [label, open] of opens) {
      assert.throws(
        () => open(dir),
        (error) => {
          assert.equal(error.name, "SqliteError", label);
          assert.ok(error.code.startsWith("SQLITE_"), `${label}: ${error.code}`);
          assert.match(error.code, /^SQLITE_CANTOPEN/);
          return true;
        }
      );
    }
  });
});

test(
  "A-1 successful open is unchanged by constructor normalization",
  { skip: builtinAvailable ? false : "node:sqlite unavailable" },
  () => {
    const db = openBuiltinDatabase(":memory:");
    try {
      assert.equal(db.pragma("user_version", { simple: true }), 0);
      assert.equal(db.prepare("SELECT 1 AS ok").get().ok, 1);
    } finally {
      db.close();
    }
  }
);

// ---------------------------------------------------------------------------
// A-2: contract assertion failure closes the handle
// ---------------------------------------------------------------------------

test("A-2 verifyDatabaseContract closes the handle when the contract fails", () => {
  // Has close(), but is missing the four other required methods.
  const fake = {
    close() {
      this.closed = true;
    },
  };
  assert.throws(
    () => verifyDatabaseContract(fake, "fake"),
    /does not satisfy the database contract/
  );
  assert.equal(fake.closed, true);
});

test("A-2 a close failure is kept as a diagnostic, not swallowed", () => {
  const closeError = new Error("close failed");
  const fake = {
    close() {
      throw closeError;
    },
  };
  let thrown;
  assert.throws(
    () => verifyDatabaseContract(fake, "fake"),
    (error) => {
      thrown = error;
      return /does not satisfy the database contract/.test(error.message);
    }
  );
  assert.equal(thrown.closeError, closeError);
});

test("A-2 a handle without close() still yields the contract error", () => {
  assert.throws(
    () => verifyDatabaseContract({}, "fake"),
    /does not satisfy the database contract/
  );
});

test("A-2 real drivers still satisfy the contract (regression)", () => {
  const opens = [];
  if (builtinAvailable) opens.push(["node:sqlite", openBuiltinDatabase]);
  if (nativeAvailable) opens.push(["better-sqlite3", openNativeDatabase]);

  for (const [label, open] of opens) {
    const db = open(":memory:");
    try {
      for (const method of ["prepare", "exec", "pragma", "transaction", "close"]) {
        assert.equal(typeof db[method], "function", `${label}: ${method}`);
      }
    } finally {
      db.close();
    }
  }
});

// ---------------------------------------------------------------------------
// A-3: rollback diagnostics are never silently lost
// ---------------------------------------------------------------------------

test("A-3 attachDiagnostic defines a normal writable property", () => {
  const error = new Error("original");
  const diagnostic = new Error("detail");
  const cap = startWarnCapture();
  try {
    attachDiagnostic(error, "rollbackError", diagnostic);
  } finally {
    cap.restore();
  }

  assert.equal(error.rollbackError, diagnostic);
  const descriptor = Object.getOwnPropertyDescriptor(error, "rollbackError");
  assert.deepEqual(
    {
      enumerable: descriptor.enumerable,
      writable: descriptor.writable,
      configurable: descriptor.configurable,
    },
    { enumerable: true, writable: true, configurable: true }
  );
  assert.equal(cap.lines.length, 0);
});

test("A-3 attachDiagnostic logs instead of dropping a frozen error", () => {
  const frozen = Object.freeze(new Error("frozen"));
  const cap = startWarnCapture();
  try {
    attachDiagnostic(frozen, "rollbackError", new Error("detail message"));
  } finally {
    cap.restore();
  }

  assert.equal(frozen.rollbackError, undefined);
  assert.equal(cap.lines.length, 1);
  assert.match(cap.lines[0], /rollbackError could not be attached/);
  assert.match(cap.lines[0], /detail message/);
});

test("A-3 attachDiagnostic logs for primitive throw values", () => {
  const cap = startWarnCapture();
  try {
    attachDiagnostic("plain string", "rollbackError", new Error("diag"));
  } finally {
    cap.restore();
  }
  assert.equal(cap.lines.length, 1);
});

test(
  "A-3 rollback failure is attached to an extensible thrown error",
  { skip: builtinAvailable ? false : "node:sqlite unavailable" },
  () => {
    const db = openBuiltinDatabase(":memory:");
    const boom = new Error("boom");
    try {
      assert.throws(
        () => transactionWithFailingRollback(db, boom),
        (error) => error === boom
      );
      assert.ok(boom.rollbackError instanceof Error);
      assert.match(boom.rollbackError.message, /no transaction is active/);
    } finally {
      db.close();
    }
  }
);

test(
  "A-3 frozen thrown error keeps identity and rollback diagnostic is logged",
  { skip: builtinAvailable ? false : "node:sqlite unavailable" },
  () => {
    const db = openBuiltinDatabase(":memory:");
    const frozen = Object.freeze(new Error("frozen boom"));
    const cap = startWarnCapture();
    try {
      assert.throws(
        () => transactionWithFailingRollback(db, frozen),
        (error) => error === frozen
      );
      assert.equal(frozen.rollbackError, undefined);
    } finally {
      cap.restore();
      db.close();
    }
    assert.equal(cap.lines.length, 1);
    assert.match(cap.lines[0], /rollbackError could not be attached/);
    assert.match(cap.lines[0], /no transaction is active/);
  }
);

test(
  "A-3 a successful rollback attaches nothing and logs nothing",
  { skip: builtinAvailable ? false : "node:sqlite unavailable" },
  () => {
    const db = openBuiltinDatabase(":memory:");
    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT)");
    const boom = new Error("plain boom");
    const cap = startWarnCapture();
    try {
      assert.throws(
        () =>
          db.transaction(() => {
            db.prepare("INSERT INTO t (v) VALUES (?)").run("x");
            throw boom;
          })(),
        (error) => error === boom
      );
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM t").get().n, 0);
      assert.equal(boom.rollbackError, undefined);
    } finally {
      cap.restore();
      db.close();
    }
    assert.equal(cap.lines.length, 0);
  }
);
