/**
 * Unit tests for ticket references and access tokens.
 *
 * These are the two secrets that gate a ticket, so the properties that matter
 * are uniqueness, randomness quality, canonicalisation and hash safety.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ref-"));
process.env.DB_PATH = path.join(tmpDir, "ref.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const {
  generateReference,
  generateAccessToken,
  hashAccessToken,
  safeDigestEquals,
  normalizeReference,
  isValidAccessTokenShape,
  createUniqueReference,
} = await import("../src/utils/ticketRef.js");

test("references look like NX-XXXXXXXX and avoid ambiguous characters", () => {
  for (let i = 0; i < 200; i += 1) {
    const ref = generateReference();
    assert.match(ref, /^NX-[0-9A-HJKMNP-TV-Z]{8}$/);
    const body = ref.slice(3);
    for (const forbidden of ["I", "L", "O", "U"]) {
      assert.ok(!body.includes(forbidden), `${ref} contains ${forbidden}`);
    }
  }
});

test("references are not sequential or repeated", () => {
  const seen = new Set();
  for (let i = 0; i < 500; i += 1) {
    const ref = generateReference();
    assert.ok(!seen.has(ref), `collision after ${i} draws`);
    seen.add(ref);
  }
  // Sanity: the character distribution is not concentrated on one letter.
  const counts = {};
  for (const ref of seen) {
    for (const char of ref.slice(3)) counts[char] = (counts[char] || 0) + 1;
  }
  assert.ok(Object.keys(counts).length >= 25, "alphabet should be well used");
});

test("access tokens are long, unique and url-safe", () => {
  const seen = new Set();
  for (let i = 0; i < 200; i += 1) {
    const token = generateAccessToken();
    assert.match(token, /^[A-Za-z0-9_-]+$/);
    assert.ok(token.length >= 43);
    assert.ok(!seen.has(token));
    seen.add(token);
    assert.equal(isValidAccessTokenShape(token), true);
  }
});

test("token hashing is deterministic, opaque and full length", () => {
  const token = generateAccessToken();
  const a = hashAccessToken(token);
  const b = hashAccessToken(token);

  assert.equal(a, b);
  assert.equal(a.length, 64);
  assert.ok(!a.includes(token));
  assert.notEqual(a, hashAccessToken(`${token}x`));
});

test("digest comparison is constant-time safe and exact", () => {
  const token = generateAccessToken();
  const digest = hashAccessToken(token);

  assert.equal(safeDigestEquals(digest, digest), true);
  assert.equal(safeDigestEquals(digest, hashAccessToken(`${token}-other`)), false);
  assert.equal(safeDigestEquals(digest, digest.slice(0, 63)), false);
  assert.equal(safeDigestEquals(null, digest), false);
});

test("normalizeReference accepts what a human would type", () => {
  const canonical = "NX-8K3M4Q7T";

  const accepted = [
    canonical,
    canonical.toLowerCase(),
    "nx-8k3m4q7t",
    "NX 8K3M4Q7T",
    "nx_8k3m4q7t",
    "8K3M4Q7T", // missing prefix
    "  nx-8k3m4q7t  ",
  ];

  for (const input of accepted) {
    assert.equal(normalizeReference(input), canonical, input);
  }
});

test("normalizeReference rejects anything that cannot be a reference", () => {
  const rejected = [
    "",
    "NX-",
    "NX-123",
    "NX-8K3M4Q7TX", // too long
    "NX-8K3M4Q7I", // I is not in the alphabet
    "NX-8K3M4Q7O", // O is not in the alphabet
    null,
    undefined,
    12345,
    {},
    "'; DROP TABLE feedback; --",
  ];

  for (const input of rejected) {
    assert.equal(normalizeReference(input), null, String(input));
  }
});

test("access token shape guard rejects short and non-string values", () => {
  for (const value of ["", "short", "A".repeat(19), null, 42, {}]) {
    assert.equal(isValidAccessTokenShape(value), false, String(value));
  }
  assert.equal(isValidAccessTokenShape("A".repeat(20)), true);
  assert.equal(isValidAccessTokenShape("A".repeat(128)), true);
  assert.equal(isValidAccessTokenShape("A".repeat(129)), false);
});

test("createUniqueReference retries past collisions and gives up loudly", () => {
  let calls = 0;
  const taken = new Set([generateReference(), generateReference()]);

  const ref = createUniqueReference((candidate) => {
    calls += 1;
    return taken.has(candidate);
  });
  assert.match(ref, /^NX-/);

  assert.throws(
    () => createUniqueReference(() => true),
    /unique ticket reference/
  );
});
