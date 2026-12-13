/**
 * Single entry point for opening the application database.
 *
 * Two drivers are supported:
 *   - better-sqlite3: native, used where a compatible binary is available.
 *   - node:sqlite: built into Node 22.5+, used where native compilation or a
 *     prebuilt binary is unavailable (notably LXI Managed Runtime).
 *
 * Selection is explicit via DB_DRIVER, with a deterministic `auto` default:
 * probe native first, then fall back to the built-in driver. An explicit
 * choice never falls back — production must not silently change semantics.
 */

import {
  isNativeAvailable,
  getNativeLoadError,
  openNativeDatabase,
} from "./native.js";
import {
  isBuiltinAvailable,
  getBuiltinLoadError,
  openBuiltinDatabase,
} from "./builtin.js";

export const VALID_DRIVERS = ["auto", "better-sqlite3", "node:sqlite"];

/** Native binding errors list a dozen candidate paths; keep logs to one line. */
function brief(error) {
  const message = error?.message ?? (error ? String(error) : "unavailable");
  return String(message).split(/\r?\n/)[0].trim();
}

/** Validate and normalize a DB_DRIVER value. Fails fast on garbage. */
export function normalizeDriver(value = "auto") {
  const driver = String(value ?? "auto").trim().toLowerCase();
  if (!VALID_DRIVERS.includes(driver)) {
    throw new Error(
      `Invalid DB_DRIVER "${value}". Expected one of: ${VALID_DRIVERS.join(", ")}.`
    );
  }
  return driver;
}

/**
 * Resolve which driver will be used, without opening a business database.
 * The native probe only opens and closes an in-memory database.
 *
 * @returns {{name: "better-sqlite3" | "node:sqlite", reason: string}}
 */
export function resolveDriver(requested = "auto") {
  const mode = normalizeDriver(requested);

  if (mode === "better-sqlite3") {
    if (!isNativeAvailable()) {
      throw new Error(
        `DB_DRIVER=better-sqlite3 was requested, but the driver is unavailable: ${
          brief(getNativeLoadError()) || "native binding could not be loaded"
        }`
      );
    }
    return { name: "better-sqlite3", reason: "explicit" };
  }

  if (mode === "node:sqlite") {
    if (!isBuiltinAvailable()) {
      throw new Error(
        `DB_DRIVER=node:sqlite was requested, but it is unavailable: ${
          brief(getBuiltinLoadError()) || "node:sqlite is not exported"
        } (requires Node 22.5+; current: ${process.version})`
      );
    }
    return { name: "node:sqlite", reason: "explicit" };
  }

  if (isNativeAvailable()) {
    return { name: "better-sqlite3", reason: "auto: native driver available" };
  }

  if (isBuiltinAvailable()) {
    return {
      name: "node:sqlite",
      reason: `auto: native unavailable (${brief(
        getNativeLoadError()
      )}), fell back to built-in driver`,
    };
  }

  throw new Error(
    "No usable SQLite driver. " +
      `better-sqlite3: ${brief(getNativeLoadError())}; ` +
      `node:sqlite: ${brief(getBuiltinLoadError())}.`
  );
}

/**
 * Open a database handle with the selected driver. The returned object is
 * transparent to callers: both adapters expose the same method surface.
 */
export function openDatabase(dbPath, requestedDriver = "auto") {
  const { name, reason } = resolveDriver(requestedDriver);
  console.log(`[db] driver=${name} (${reason})`);

  return name === "better-sqlite3"
    ? openNativeDatabase(dbPath)
    : openBuiltinDatabase(dbPath);
}

export { isNativeAvailable, isBuiltinAvailable };
