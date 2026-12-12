/**
 * The database contract expected by the application.
 *
 * Business code only ever calls the methods listed here. Keeping the list in
 * one place makes the adapter boundaries explicit and lets us fail loudly if
 * a future driver version stops providing one of them. Methods outside the
 * contract are deliberately rejected rather than silently behaving
 * differently between drivers.
 */

export const REQUIRED_DATABASE_METHODS = [
  "prepare",
  "exec",
  "pragma",
  "transaction",
  "close",
];

export const REQUIRED_STATEMENT_METHODS = ["run", "get", "all"];

/** Native-only capabilities that the application does not use. */
export const UNSUPPORTED_DATABASE_METHODS = [
  "function",
  "aggregate",
  "loadExtension",
  "backup",
  "serialize",
];

export const UNSUPPORTED_STATEMENT_METHODS = [
  "iterate",
  "pluck",
  "raw",
  "columns",
  "bind",
  "reset",
  "finalize",
  "reader",
  "safeIntegers",
];

export function assertDatabaseContract(database, driverName) {
  const missing = REQUIRED_DATABASE_METHODS.filter(
    (name) => typeof database?.[name] !== "function"
  );
  if (missing.length > 0) {
    throw new Error(
      `${driverName} driver does not satisfy the database contract; missing: ${missing.join(", ")}`
    );
  }
  return database;
}

export function assertStatementContract(statement, driverName) {
  const missing = REQUIRED_STATEMENT_METHODS.filter(
    (name) => typeof statement?.[name] !== "function"
  );
  if (missing.length > 0) {
    throw new Error(
      `${driverName} driver does not satisfy the statement contract; missing: ${missing.join(", ")}`
    );
  }
  return statement;
}

/**
 * Fail loudly if future code reaches for a capability the adapter intentionally
 * does not provide. Silently returning undefined would be far worse.
 */
export function unsupported(capability, driverName = "node:sqlite") {
  throw new Error(
    `${driverName} adapter does not implement ${capability}. ` +
      `The application only relies on prepare/run/get/all/pragma/exec/transaction/close.`
  );
}

/**
 * Attach a diagnostic to a thrown value without ever silently losing it.
 *
 * Frozen/sealed errors and primitive throw values cannot be modified. A plain
 * assignment throws (strict mode) or silently no-ops, which used to discard
 * the diagnostic entirely. Here the value is defined as a normal writable
 * property when possible, and logged otherwise. The thrown value itself is
 * never replaced, so callers still observe exactly the error that was raised.
 */
export function attachDiagnostic(target, key, value) {
  const description = value instanceof Error ? value.message : String(value);

  if (
    target !== null &&
    (typeof target === "object" || typeof target === "function")
  ) {
    try {
      Object.defineProperty(target, key, {
        value,
        enumerable: true,
        configurable: true,
        writable: true,
      });
      return;
    } catch {
      // Non-extensible / sealed / non-configurable target: log instead.
    }
  }

  console.warn(
    `[db] ${key} could not be attached to thrown value: ${description}`
  );
}

/**
 * Assert the database contract and close the handle if the assertion fails.
 *
 * A future incompatible driver version used to leave the just-opened
 * connection open while the process shut down. The contract error is always
 * rethrown unchanged; a failure while closing is attached as a diagnostic
 * rather than swallowed, so no error information disappears.
 */
export function verifyDatabaseContract(database, driverName) {
  try {
    return assertDatabaseContract(database, driverName);
  } catch (error) {
    try {
      if (typeof database?.close === "function") database.close();
    } catch (closeError) {
      attachDiagnostic(error, "closeError", closeError);
    }
    throw error;
  }
}
