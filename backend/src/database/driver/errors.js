/**
 * SQLite error normalization.
 *
 * better-sqlite3 reports failures as `SqliteError` with a readable code such
 * as SQLITE_CONSTRAINT_UNIQUE. Node's built-in `node:sqlite` reports them as a
 * plain `Error` with `code = "ERR_SQLITE_ERROR"` and a numeric `errcode`.
 *
 * Four places in the application branch on `error.code.startsWith("SQLITE_")`
 * (adminLoginCodes, verificationCodes, adminAuth, errorHandler). If a builtin
 * driver error reaches them unmodified, a recoverable constraint conflict would
 * surface as a 500 instead of the intended business response. This module is
 * the single place that translates the builtin error shape into the native one.
 *
 * The mapping is derived from SQLite's extended result codes:
 *   base   = errcode & 0xFF       (primary result code, e.g. 19 = CONSTRAINT)
 *   detail = errcode >>> 8        (extended code, e.g. 8 = UNIQUE)
 */

// Primary SQLite result codes that better-sqlite3 exposes as SQLITE_*.
const PRIMARY_CODES = {
  1: "SQLITE_ERROR",
  2: "SQLITE_INTERNAL",
  3: "SQLITE_PERM",
  4: "SQLITE_ABORT",
  5: "SQLITE_BUSY",
  6: "SQLITE_LOCKED",
  7: "SQLITE_NOMEM",
  8: "SQLITE_READONLY",
  9: "SQLITE_INTERRUPT",
  10: "SQLITE_IOERR",
  11: "SQLITE_CORRUPT",
  12: "SQLITE_NOTFOUND",
  13: "SQLITE_FULL",
  14: "SQLITE_CANTOPEN",
  15: "SQLITE_PROTOCOL",
  16: "SQLITE_EMPTY",
  17: "SQLITE_SCHEMA",
  18: "SQLITE_TOOBIG",
  19: "SQLITE_CONSTRAINT",
  20: "SQLITE_MISMATCH",
  21: "SQLITE_MISUSE",
  22: "SQLITE_NOLFS",
  23: "SQLITE_AUTH",
  24: "SQLITE_FORMAT",
  25: "SQLITE_RANGE",
  26: "SQLITE_NOTADB",
  27: "SQLITE_NOTICE",
  28: "SQLITE_WARNING",
};

// Extended codes within SQLITE_CONSTRAINT. Verified against both drivers on
// Node 22.23.4: CHECK=275 (1), FOREIGNKEY=787 (3), NOTNULL=1299 (5),
// PRIMARYKEY=1555 (6), UNIQUE=2067 (8).
const CONSTRAINT_DETAILS = {
  1: "CHECK",
  2: "FUNCTION",
  3: "FOREIGNKEY",
  5: "NOTNULL",
  6: "PRIMARYKEY",
  7: "TRIGGER",
  8: "UNIQUE",
  9: "VTAB",
  10: "ROWID",
  11: "PINNED",
  12: "DATATYPE",
};

/**
 * Translate a numeric node:sqlite errcode into a better-sqlite3 style code.
 * Returns null when the error carries no usable SQLite result code, so the
 * caller can leave an unrelated JavaScript error untouched.
 */
export function sqliteCodeFromErrcode(errcode) {
  if (!Number.isInteger(errcode) || errcode <= 0) return null;

  const base = errcode & 0xff;
  const detail = errcode >>> 8;

  if (base === 19) {
    const suffix = CONSTRAINT_DETAILS[detail];
    return suffix ? `SQLITE_CONSTRAINT_${suffix}` : "SQLITE_CONSTRAINT";
  }

  return PRIMARY_CODES[base] ?? "SQLITE_ERROR";
}

/**
 * Produce the better-sqlite3 code for any thrown value, if one can be derived.
 * Already-normalized and native errors are returned unchanged.
 */
export function toSqliteCode(error) {
  if (!error || typeof error !== "object") return null;
  if (typeof error.code === "string" && error.code.startsWith("SQLITE_")) {
    return error.code;
  }
  return sqliteCodeFromErrcode(error.errcode);
}

/**
 * Normalize a thrown error to the native driver's shape.
 *
 * Non-SQLite errors are rethrown unchanged — we never convert a programming
 * error into a database error. On success the returned error keeps the
 * original message, exposes `code` in the expected format, and retains the
 * numeric `errcode` / `errstr` plus the original error as `cause` for logging.
 */
export function normalizeSqliteError(error) {
  const code = toSqliteCode(error);
  if (!code) return error;
  if (error.code === code && error.name === "SqliteError") return error;

  const normalized = new Error(error.message ?? String(error));
  normalized.name = "SqliteError";
  normalized.code = code;
  if (Number.isInteger(error.errcode)) normalized.errcode = error.errcode;
  if (typeof error.errstr === "string") normalized.errstr = error.errstr;
  normalized.cause = error;
  return normalized;
}

/** Run `fn`, normalizing only errors that are actually SQLite failures. */
export function callWithSqliteErrors(fn) {
  try {
    return fn();
  } catch (error) {
    throw normalizeSqliteError(error);
  }
}
