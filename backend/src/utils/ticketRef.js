import crypto from "node:crypto";

/**
 * Ticket references and lookup tokens.
 *
 * A ticket is reachable only with two independent secrets:
 *   - reference   the human-friendly code the visitor sees, e.g. NX-8K3M4Q
 *   - accessToken a 32-byte random string shown once at submission time
 *
 * Guessing either half is infeasible, and guessing both is not a meaningful
 * threat model. Neither value is derived from the database id, so the id
 * sequence tells an attacker nothing.
 */

// Crockford-style alphabet: no I, L, O, U — avoids most character confusion
// when a code is read aloud or typed from a screenshot.
const REF_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const REF_LENGTH = 8; // 10^8-ish space per prefix, 32^8 possible codes overall
const REF_PREFIX = "NX-";

/**
 * Cryptographically random reference.
 * Uses rejection sampling so each character is uniformly distributed —
 * a naive `random % 32` over 256 values would bias the first 8 letters.
 */
export function generateReference() {
  let code = "";
  while (code.length < REF_LENGTH) {
    for (const byte of crypto.randomBytes(REF_LENGTH * 2)) {
      if (byte >= 256 - (256 % REF_ALPHABET.length)) continue;
      code += REF_ALPHABET[byte % REF_ALPHABET.length];
      if (code.length === REF_LENGTH) break;
    }
  }
  return `${REF_PREFIX}${code}`;
}

/** 32 bytes → 43 chars of base64url. URL- and copy/paste-safe. */
export function generateAccessToken() {
  return crypto.randomBytes(32).toString("base64url");
}

/**
 * Tokens are stored only as a SHA-256 digest. Fast hashing is appropriate
 * here: the input already has 256 bits of entropy, so there is nothing to
 * brute-force, and lookups must stay cheap.
 */
export function hashAccessToken(token) {
  return crypto
    .createHash("sha256")
    .update(String(token))
    .digest("hex");
}

/** Constant-time comparison for two token digests. */
export function safeDigestEquals(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/**
 * Accepts what a visitor is likely to type: lower case, spaces instead of
 * dashes, missing prefix. Returns the canonical form, or null if it cannot
 * possibly be a valid reference.
 *
 * Note: this only normalises. Existence is never confirmed to the caller.
 */
export function normalizeReference(input) {
  if (typeof input !== "string") return null;

  const compact = input
    .trim()
    .toUpperCase()
    .normalize("NFKC")
    .replace(/[\s_]+/g, "-") // "NX 8K3M" and "NX_8K3M" both become "NX-8K3M"
    .replace(/[^A-Z0-9-]/g, "");

  const body = compact.startsWith(REF_PREFIX)
    ? compact.slice(REF_PREFIX.length)
    : compact;

  if (body.length !== REF_LENGTH) return null;
  for (const char of body) {
    if (!REF_ALPHABET.includes(char)) return null;
  }
  return `${REF_PREFIX}${body}`;
}

export function isValidAccessTokenShape(token) {
  return (
    typeof token === "string" && token.length >= 20 && token.length <= 128
  );
}

/**
 * Generates a reference that is not yet taken.
 * Collisions are vanishingly unlikely (1 in ~10^12 at 10k tickets), but the
 * insert path also relies on the UNIQUE index as the final guarantee.
 */
export function createUniqueReference(exists) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const reference = generateReference();
    if (!exists(reference)) return reference;
  }
  throw new Error("Could not allocate a unique ticket reference.");
}
