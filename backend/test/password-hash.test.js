/**
 * scrypt password hashing — unit tests.
 *
 * No database and no HTTP: these lock the storage format and the verification
 * contract that the admin password route depends on.
 */
import test from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";

const { hashPassword, verifyPassword, hasUsablePasswordHash } = await import(
  "../src/utils/password.js"
);

test("a password verifies against its own hash", async () => {
  const hash = await hashPassword("correct horse battery staple");
  assert.equal(await verifyPassword("correct horse battery staple", hash), true);
});

test("a different password does not verify", async () => {
  const hash = await hashPassword("correct horse battery staple");
  assert.equal(await verifyPassword("correct horse battery stapl", hash), false);
  assert.equal(await verifyPassword("Correct Horse Battery Staple", hash), false);
});

test("the stored value never contains the password", async () => {
  const password = "Sunflower!2026";
  const hash = await hashPassword(password);
  assert.ok(!hash.includes(password));
  assert.ok(hash.startsWith("scrypt$"));
});

test("the parameters are recorded in the hash", async () => {
  const hash = await hashPassword("parameters-are-recorded");
  const [algorithm, n, r, p, salt, key] = hash.split("$");
  assert.equal(algorithm, "scrypt");
  assert.equal(Number(n), 16384);
  assert.equal(Number(r), 8);
  assert.equal(Number(p), 1);
  assert.ok(Buffer.from(salt, "base64").length >= 16);
  assert.ok(Buffer.from(key, "base64").length >= 32);
});

test("two hashes of the same password differ (unique salt)", async () => {
  const first = await hashPassword("same-password-twice");
  const second = await hashPassword("same-password-twice");
  assert.notEqual(first, second);
  assert.equal(await verifyPassword("same-password-twice", first), true);
  assert.equal(await verifyPassword("same-password-twice", second), true);
});

test("casing and surrounding whitespace are part of the secret", async () => {
  const hash = await hashPassword("  Spaced Out  ");
  assert.equal(await verifyPassword("  Spaced Out  ", hash), true);
  assert.equal(await verifyPassword("Spaced Out", hash), false);
  assert.equal(await verifyPassword("  spaced out  ", hash), false);
});

test("the documented maximum length still verifies", async () => {
  const longest = "A1".repeat(100);
  assert.equal(longest.length, 200);
  const hash = await hashPassword(longest);
  assert.equal(await verifyPassword(longest, hash), true);
  assert.equal(await verifyPassword(`${longest}A`, hash), false);
});

test("the email-first placeholder can never be satisfied", async () => {
  const placeholder = `random$${"f".repeat(64)}`;
  assert.equal(hasUsablePasswordHash(placeholder), false);
  assert.equal(await verifyPassword("anything-at-all", placeholder), false);
  assert.equal(await verifyPassword("", placeholder), false);
});

test("missing or malformed stored values fail closed", async () => {
  const cases = [
    null,
    undefined,
    "",
    "not-a-hash",
    "scrypt$16384$8$1$only-five-parts",
    "bcrypt$16384$8$1$c2FsdHNhbHQ=$aGFzaGhhc2g=",
    "scrypt$abc$8$1$c2FsdHNhbHQ=$aGFzaGhhc2hoYXNoaGFzaA==",
    "scrypt$0$8$1$c2FsdHNhbHQ=$aGFzaGhhc2hoYXNoaGFzaA==",
    "scrypt$12345$8$1$c2FsdHNhbHQ=$aGFzaGhhc2hoYXNoaGFzaA==",
    "scrypt$16384$0$1$c2FsdHNhbHQ=$aGFzaGhhc2hoYXNoaGFzaA==",
    "scrypt$16384$8$1$c2FsdA==$aGFzaGhhc2hoYXNoaGFzaA==",
  ];
  for (const stored of cases) {
    assert.equal(await verifyPassword("whatever-goes-here", stored), false, String(stored));
  }
});

test("an empty candidate is rejected before any hashing", async () => {
  const hash = await hashPassword("non-empty-password");
  assert.equal(await verifyPassword("", hash), false);
  assert.equal(await verifyPassword(null, hash), false);
});

test("hashing refuses an empty password", async () => {
  await assert.rejects(() => hashPassword(""), TypeError);
  await assert.rejects(() => hashPassword(null), TypeError);
});

test("hasUsablePasswordHash recognises real hashes only", async () => {
  const hash = await hashPassword("recognise-this-one");
  assert.equal(hasUsablePasswordHash(hash), true);
  assert.equal(hasUsablePasswordHash(`random$${"a".repeat(64)}`), false);
  assert.equal(hasUsablePasswordHash(null), false);
});
