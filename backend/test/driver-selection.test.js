/**
 * Driver selection tests.
 *
 * These assert the selection rules themselves, not the SQL behaviour of a
 * driver. A driver that is unavailable in the current environment is reported
 * with an explicit skip reason — never silently treated as passing.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  VALID_DRIVERS,
  isNativeAvailable,
  isBuiltinAvailable,
  normalizeDriver,
  resolveDriver,
  openDatabase,
} from "../src/database/driver/index.js";

const backendRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);

const nativeAvailable = isNativeAvailable();
const builtinAvailable = isBuiltinAvailable();

test("normalizeDriver defaults to auto", () => {
  assert.equal(normalizeDriver(), "auto");
  assert.equal(normalizeDriver("  NODE:SQLITE "), "node:sqlite");
});

test("normalizeDriver rejects an unknown value", () => {
  assert.throws(
    () => normalizeDriver("sqlite3"),
    (error) => error.message.includes("Invalid DB_DRIVER")
  );
});

test("VALID_DRIVERS exposes exactly the three supported modes", () => {
  assert.deepEqual(VALID_DRIVERS, ["auto", "better-sqlite3", "node:sqlite"]);
});

test("auto resolves to a usable driver", () => {
  const resolved = resolveDriver("auto");
  assert.ok(VALID_DRIVERS.includes(resolved.name));
  assert.match(resolved.reason, /^auto/);
});

test(
  "explicit better-sqlite3 resolves when the native binary is usable",
  { skip: nativeAvailable ? false : "better-sqlite3 bindings are unavailable in this environment" },
  () => {
    assert.deepEqual(resolveDriver("better-sqlite3"), {
      name: "better-sqlite3",
      reason: "explicit",
    });
  }
);

test(
  "explicit node:sqlite resolves when the built-in module is usable",
  { skip: builtinAvailable ? false : `node:sqlite unavailable (Node ${process.version})` },
  () => {
    assert.deepEqual(resolveDriver("node:sqlite"), {
      name: "node:sqlite",
      reason: "explicit",
    });
  }
);

test("explicit better-sqlite3 never silently falls back", () => {
  if (nativeAvailable) return; // Nothing to assert: an explicit success is tested above.
  assert.throws(
    () => resolveDriver("better-sqlite3"),
    (error) => error.message.includes("DB_DRIVER=better-sqlite3 was requested")
  );
});

test("explicit node:sqlite never silently falls back", () => {
  if (builtinAvailable) return;
  assert.throws(
    () => resolveDriver("node:sqlite"),
    (error) => error.message.includes("DB_DRIVER=node:sqlite was requested")
  );
});

test(
  "openDatabase returns an object with the application contract",
  { skip: !nativeAvailable && !builtinAvailable ? "no SQLite driver available" : false },
  () => {
    const db = openDatabase(":memory:", "auto");
    for (const method of ["prepare", "exec", "pragma", "transaction", "close"]) {
      assert.equal(typeof db[method], "function", `missing ${method}`);
    }
    db.close();
  }
);

test("config fails fast on an invalid DB_DRIVER", () => {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", 'import("./src/config/index.js")'],
    {
      cwd: backendRoot,
      encoding: "utf8",
      env: { ...process.env, DB_DRIVER: "not-a-driver" },
    }
  );
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /DB_DRIVER must be one of/);
});
