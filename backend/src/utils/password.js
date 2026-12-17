/**
 * Administrator password hashing.
 *
 * Format stored in administrators.password_hash:
 *
 *     scrypt$<N>$<r>$<p>$<salt base64>$<derived key base64>
 *
 * Parameters live in the string so a future cost increase can be applied to
 * new passwords without breaking existing accounts: verification reads the
 * parameters that were used to write the hash.
 *
 * Two things this module deliberately does NOT do:
 *
 *   * It never trims, lower-cases or normalises the password. The value that
 *     is hashed is exactly the value the operator typed, so a password that
 *     begins or ends with a space still verifies.
 *   * It never returns or logs the plaintext. Every failure is a bare `false`.
 *
 * Accounts created by the email-first flow carry a `random$...` placeholder
 * that no input can satisfy; verifyPassword() rejects it as malformed rather
 * than attempting a comparison.
 */

import crypto from "node:crypto";

const ALGORITHM = "scrypt";

/** Cost parameters for newly written hashes. */
const N = 16_384;
const R = 8;
const P = 1;
const KEY_LENGTH = 64;
const SALT_BYTES = 16;

/**
 * Upper bounds accepted while *reading* a stored hash. A hostile or corrupted
 * record must not be able to turn a login into an arbitrary-cost computation.
 */
const MAX_N = 1 << 20;
const MAX_R = 32;
const MAX_P = 16;
const MAX_KEY_LENGTH = 128;
const MAX_SALT_BYTES = 64;

/** 128 * N * r bytes, with headroom above the default 32 MiB scrypt cap. */
const MAX_MEM = 128 * MAX_N * MAX_R;

function derive(password, salt, { n, r, p, keyLength }) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(
      password,
      salt,
      keyLength,
      { N: n, r, p, maxmem: MAX_MEM },
      (error, key) => (error ? reject(error) : resolve(key))
    );
  });
}

/**
 * Hashes a password for storage.
 *
 * @param {string} password
 * @returns {Promise<string>} the encoded hash, safe to persist
 */
export async function hashPassword(password) {
  if (typeof password !== "string" || password.length === 0) {
    throw new TypeError("hashPassword(password) requires a non-empty string");
  }
  const salt = crypto.randomBytes(SALT_BYTES);
  const key = await derive(password, salt, {
    n: N,
    r: R,
    p: P,
    keyLength: KEY_LENGTH,
  });
  return [
    ALGORITHM,
    N,
    R,
    P,
    salt.toString("base64"),
    key.toString("base64"),
  ].join("$");
}

function parseStored(stored) {
  if (typeof stored !== "string") return null;
  const parts = stored.split("$");
  if (parts.length !== 6) return null;
  const [algorithm, rawN, rawR, rawP, rawSalt, rawKey] = parts;
  if (algorithm !== ALGORITHM) return null;

  const n = Number(rawN);
  const r = Number(rawR);
  const p = Number(rawP);
  if (!Number.isInteger(n) || n < 2 || n > MAX_N || (n & (n - 1)) !== 0) return null;
  if (!Number.isInteger(r) || r < 1 || r > MAX_R) return null;
  if (!Number.isInteger(p) || p < 1 || p > MAX_P) return null;

  let salt;
  let key;
  try {
    salt = Buffer.from(rawSalt, "base64");
    key = Buffer.from(rawKey, "base64");
  } catch {
    return null;
  }
  if (salt.length < 8 || salt.length > MAX_SALT_BYTES) return null;
  if (key.length < 16 || key.length > MAX_KEY_LENGTH) return null;

  return { n, r, p, salt, key };
}

/**
 * Checks a password against a stored hash in constant time.
 *
 * @param {string} password
 * @param {string|null|undefined} stored
 * @returns {Promise<boolean>} true only for a match
 */
export async function verifyPassword(password, stored) {
  if (typeof password !== "string" || password.length === 0) return false;
  const parsed = parseStored(stored);
  // Legacy `random$...` placeholders, NULLs and any other format land here.
  if (!parsed) return false;

  let derived;
  try {
    derived = await derive(password, parsed.salt, {
      n: parsed.n,
      r: parsed.r,
      p: parsed.p,
      keyLength: parsed.key.length,
    });
  } catch {
    // Out-of-memory or a rejected parameter set is a failed login, not a crash.
    return false;
  }

  if (derived.length !== parsed.key.length) return false;
  return crypto.timingSafeEqual(derived, parsed.key);
}

/**
 * True when the stored value is a real scrypt hash, i.e. the account can in
 * principle use password sign-in. Used for reporting, never for authorisation.
 */
export function hasUsablePasswordHash(stored) {
  return parseStored(stored) !== null;
}
