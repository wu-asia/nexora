/**
 * node:sqlite (Node built-in) adapter.
 *
 * This mirrors the observable behaviour of better-sqlite3 for the narrow API
 * surface the application actually uses:
 *   new Database(path), prepare(), run/get/all, pragma(), exec(),
 *   transaction(), close(), lastInsertRowid, changes.
 *
 * Differences that are deliberately normalized here:
 *   - undefined bindings: native treats them as NULL, node:sqlite throws.
 *   - error shape: node:sqlite uses ERR_SQLITE_ERROR + numeric errcode.
 *   - pragma(): node:sqlite has no pragma method; read pragmas are executed
 *     through prepare().all(), write pragmas through exec().
 *   - transaction(): node:sqlite has no transaction helper; BEGIN/COMMIT/
 *     ROLLBACK are managed here, with SAVEPOINTs for nested calls.
 *
 * node:sqlite is loaded lazily so this module can still be imported on Node
 * versions that do not ship it (e.g. Node 20). The failure is reported through
 * isBuiltinAvailable()/getBuiltinLoadError() instead of breaking module load.
 */

import { createRequire } from "node:module";
import { normalizeSqliteError } from "./errors.js";
import {
  assertStatementContract,
  verifyDatabaseContract,
  attachDiagnostic,
  unsupported as unsupportedMethod,
} from "./contract.js";

const require = createRequire(import.meta.url);

let loadResult;
let loadError = null;

function loadBuiltin() {
  if (loadResult !== undefined) return loadResult;

  try {
    const sqlite = require("node:sqlite");
    loadResult =
      typeof sqlite?.DatabaseSync === "function" ? sqlite.DatabaseSync : null;
    if (loadResult === null) {
      loadError = new Error("node:sqlite did not export DatabaseSync");
    }
  } catch (error) {
    loadResult = null;
    loadError = error;
  }

  return loadResult;
}

/** True when this Node version exposes a usable node:sqlite implementation. */
export function isBuiltinAvailable() {
  return loadBuiltin() !== null;
}

/** The reason node:sqlite loading failed, or null. */
export function getBuiltinLoadError() {
  loadBuiltin();
  return loadError;
}

/** Run a driver call, translating only SQLite errors; JS errors pass through. */
function call(fn) {
  try {
    return fn();
  } catch (error) {
    throw normalizeSqliteError(error);
  }
}

/**
 * better-sqlite3 accepts both `stmt.run(a, b)` and `stmt.run([a, b])`.
 * node:sqlite only accepts the variadic form, so flatten a single array
 * argument. `undefined` must become NULL to match native binding semantics.
 */
function normalizeBindings(args) {
  const values = args.length === 1 && Array.isArray(args[0]) ? args[0] : args;
  return values.map((value) => (value === undefined ? null : value));
}

// A pragma with `=` is a setter. Parenthesized pragmas such as
// foreign_key_list(table) are reads and must keep returning rows.
// better-sqlite3 accepts the keyword-less form db.pragma("journal_mode = WAL"),
// so `PRAGMA` is optional here.
const WRITE_PRAGMA = /^\s*(?:PRAGMA\s+)?[\w.]+\s*=/i;

/** node:sqlite needs the PRAGMA keyword; better-sqlite3 callers omit it. */
function normalizePragmaSql(sql) {
  const trimmed = String(sql).trim();
  return /^\s*PRAGMA\s/i.test(trimmed) ? trimmed : `PRAGMA ${trimmed}`;
}

/** Statement wrapper exposed to business code. */
class BuiltinStatement {
  #statement;

  constructor(statement) {
    this.#statement = statement;
  }

  run(...args) {
    return call(() => this.#statement.run(...normalizeBindings(args)));
  }

  get(...args) {
    return call(() => this.#statement.get(...normalizeBindings(args)));
  }

  all(...args) {
    return call(() => this.#statement.all(...normalizeBindings(args)));
  }

  // Deliberately absent capabilities fail loudly rather than returning a
  // different shape than the native driver would.
  iterate() {
    unsupportedMethod("Statement#iterate", "node:sqlite");
  }

  pluck() {
    unsupportedMethod("Statement#pluck", "node:sqlite");
  }

  raw() {
    unsupportedMethod("Statement#raw", "node:sqlite");
  }

  columns() {
    unsupportedMethod("Statement#columns", "node:sqlite");
  }

  bind() {
    unsupportedMethod("Statement#bind", "node:sqlite");
  }

  reset() {
    unsupportedMethod("Statement#reset", "node:sqlite");
  }

  safeIntegers() {
    unsupportedMethod("Statement#safeIntegers", "node:sqlite");
  }
}

/** Database wrapper exposed to business code. */
class BuiltinDatabase {
  #db;
  #transactionDepth = 0;
  #savepointCounter = 0;

  constructor(dbPath) {
    const DatabaseSync = loadBuiltin();
    if (!DatabaseSync) {
      throw new Error(
        `node:sqlite driver requested but unavailable: ${
          loadError?.message ?? loadError ?? "DatabaseSync is not exported"
        }`
      );
    }
    // Opening the file can itself fail (e.g. SQLITE_CANTOPEN). Route it through
    // call() so startup errors carry the same SQLITE_* shape as the native
    // driver instead of a raw ERR_SQLITE_ERROR.
    this.#db = call(() => new DatabaseSync(dbPath));
  }

  prepare(sql) {
    const statement = call(() => this.#db.prepare(sql));
    const wrapped = new BuiltinStatement(statement);
    assertStatementContract(wrapped, "node:sqlite");
    return wrapped;
  }

  exec(sql) {
    return call(() => this.#db.exec(sql));
  }

  /**
   * better-sqlite3's pragma() returns a scalar with {simple:true} and an array
   * of row objects otherwise. Write pragmas return no useful rows.
   */
  pragma(sql, options = {}) {
    if (WRITE_PRAGMA.test(String(sql))) {
      this.exec(normalizePragmaSql(sql));
      return [];
    }

    const rows = call(() => this.#db.prepare(normalizePragmaSql(sql)).all());
    if (options?.simple !== true) return rows;
    if (rows.length === 0) return undefined;

    const first = rows[0];
    const keys = Object.keys(first);
    return keys.length > 0 ? first[keys[0]] : undefined;
  }

  /**
   * Returns a function that must be invoked to run the transaction, matching
   * better-sqlite3. Nested calls (a transaction started inside another one)
   * use uniquely named SAVEPOINTs. On failure the original error is rethrown;
   * a rollback failure is attached as `rollbackError` rather than replacing it.
   */
  transaction(fn) {
    if (typeof fn !== "function") {
      throw new TypeError("transaction(fn) expects a function");
    }

    const db = this;

    return function transactionWrapper(...args) {
      const nested = db.#transactionDepth > 0;
      const savepoint = nested
        ? `nexora_sp_${++db.#savepointCounter}`
        : null;

      db.#rawExec(nested ? `SAVEPOINT ${savepoint}` : "BEGIN");
      db.#transactionDepth += 1;

      try {
        const result = fn.apply(this, args);
        db.#rawExec(nested ? `RELEASE SAVEPOINT ${savepoint}` : "COMMIT");
        return result;
      } catch (error) {
        try {
          db.#rawExec(
            nested
              ? `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`
              : "ROLLBACK"
          );
        } catch (rollbackError) {
          // Never silently drop this diagnostic: frozen/sealed throw values
          // cannot be modified, so attachDiagnostic logs it in that case.
          attachDiagnostic(error, "rollbackError", rollbackError);
        }
        throw error;
      } finally {
        db.#transactionDepth -= 1;
      }
    };
  }

  close() {
    return call(() => this.#db.close());
  }

  function() {
    unsupportedMethod("Database#function", "node:sqlite");
  }

  aggregate() {
    unsupportedMethod("Database#aggregate", "node:sqlite");
  }

  loadExtension() {
    unsupportedMethod("Database#loadExtension", "node:sqlite");
  }

  backup() {
    unsupportedMethod("Database#backup", "node:sqlite");
  }

  serialize() {
    unsupportedMethod("Database#serialize", "node:sqlite");
  }

  #rawExec(sql) {
    return call(() => this.#db.exec(sql));
  }
}

/** Open a real database with the built-in driver. */
export function openBuiltinDatabase(dbPath) {
  const db = new BuiltinDatabase(dbPath);
  return verifyDatabaseContract(db, "node:sqlite");
}
