/**
 * Token / anti-bot unit tests.
 * Env must be set before importing modules that read config.
 */

import test from "node:test";
import assert from "node:assert/strict";

process.env.PORT = "3000";
process.env.DB_PATH = "./data/test-token.db";
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.MIN_SUBMIT_SECONDS = "3";
process.env.MAX_FORM_AGE_SECONDS = "3600";

const { issueFormToken, verifyFormToken, hashIp, safeTokenEquals } =
  await import("../src/utils/token.js");

test("a token issued now is valid a few seconds later", () => {
  const now = Date.now();
  const token = issueFormToken(now);
  const result = verifyFormToken(token, now + 5_000);
  assert.equal(result.ok, true);
});

test("rejects a submission that arrives too fast", () => {
  const now = Date.now();
  const token = issueFormToken(now);
  const result = verifyFormToken(token, now + 500);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "too_fast");
});

test("rejects an expired token", () => {
  const now = Date.now();
  const token = issueFormToken(now);
  const result = verifyFormToken(token, now + 3_600_000 + 10_000);
  assert.equal(result.ok, false);
  assert.equal(result.reason, "expired");
});

test("rejects a tampered token", () => {
  const token = issueFormToken(Date.now() - 10_000);
  const [issuedAt, purpose, signature] = token.split(".");
  const forged = `${Number(issuedAt) - 100}.${purpose}.${signature}`;
  const result = verifyFormToken(forged, Date.now());
  assert.equal(result.ok, false);
  assert.equal(result.reason, "bad_signature");
});

test("a token issued for another form cannot be replayed", () => {
  const token = issueFormToken(Date.now() - 10_000, "feedback");
  assert.equal(verifyFormToken(token, Date.now(), "feedback").ok, true);

  const replayed = verifyFormToken(token, Date.now(), "contact");
  assert.equal(replayed.ok, false);
  assert.equal(replayed.reason, "wrong_purpose");
});

test("a token whose purpose is swapped fails the signature check", () => {
  const token = issueFormToken(Date.now() - 10_000, "contact");
  const [issuedAt, , signature] = token.split(".");
  const swapped = `${issuedAt}.feedback.${signature}`;
  const result = verifyFormToken(swapped, Date.now(), "feedback");
  assert.equal(result.ok, false);
  assert.equal(result.reason, "bad_signature");
});

test("rejects malformed and missing tokens", () => {
  for (const token of ["", "abc", "abc.def.ghi", null, 123]) {
    const result = verifyFormToken(token);
    assert.equal(result.ok, false);
  }
});

test("ip hashing is stable and does not contain the raw IP", () => {
  const a = hashIp("203.0.113.9");
  const b = hashIp("203.0.113.9");
  const c = hashIp("203.0.113.10");
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.ok(!a.includes("203.0.113.9"));
  assert.equal(a.length, 64);
});

test("token comparison is exact", () => {
  assert.equal(safeTokenEquals("abc", "abc"), true);
  assert.equal(safeTokenEquals("abc", "abd"), false);
  assert.equal(safeTokenEquals("abc", "abcd"), false);
  assert.equal(safeTokenEquals(undefined, "abc"), false);
});
