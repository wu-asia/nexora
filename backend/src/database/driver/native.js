/**
 * better-sqlite3 adapter.
 *
 * The native driver already defines the semantics the application was written
 * against (including readable SQLITE_* error codes), so this adapter is
 * intentionally thin: it loads the module lazily, performs a harmless in-memory
 * probe so `auto` mode can tell whether the native binary is really usable,
 * and returns the native database object unchanged.
 *
 * No method is wrapped here. Wrapping would risk changing native error objects
 * or statement semantics; the contract assertion exists only to fail early if
 * an incompatible better-sqlite3 major version is ever installed.
 */

import { createRequire } from "node:module";
import { verifyDatabaseContract } from "./contract.js";

const require = createRequire(import.meta.url);

/** Cached probe result: { Ctor, error }. Never re-probes after the first call. */
let probeResult;

function loadNative() {
  if (probeResult !== undefined) return probeResult;

  try {
    const loaded = require("better-sqlite3");
    const Ctor = loaded?.default ?? loaded;
    if (typeof Ctor !== "function") {
      throw new Error("better-sqlite3 did not export a database constructor");
    }

    // A constructor can load successfully while its native bindings cannot.
    // Open and close an in-memory database so ABI/binding problems are caught
    // here, in the driver selector, rather than after the app has booted.
    const probe = new Ctor(":memory:");
    probe.close();

    probeResult = { Ctor, error: null };
  } catch (error) {
    probeResult = { Ctor: null, error };
  }

  return probeResult;
}

/** True when better-sqlite3 can actually open a database in this process. */
export function isNativeAvailable() {
  return loadNative().Ctor !== null;
}

/** The reason native loading failed, or null. Used in explicit error messages. */
export function getNativeLoadError() {
  return loadNative().error;
}

/** Open a real database with the native driver. */
export function openNativeDatabase(dbPath) {
  const { Ctor, error } = loadNative();
  if (!Ctor) {
    throw new Error(
      `better-sqlite3 driver requested but unavailable: ${error?.message ?? error}`
    );
  }

  const db = new Ctor(dbPath);
  return verifyDatabaseContract(db, "better-sqlite3");
}
