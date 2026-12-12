/**
 * Email domain whitelist — matching rules and bypass resistance.
 *
 * Pure unit tests: no server, no database, no network. The point is to prove
 * that no spelling of an address can make an unsupported provider pass.
 */
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

// The module under test imports utils/validation.js, which has no config
// dependency, but set the secrets anyway so a future import chain does not
// break this file.
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.DB_PATH = path.join(
  process.env.TMPDIR || "/tmp",
  "nexora-domain-unused.db"
);

const {
  extractDomain,
  isSupportedEmailDomain,
  normalizeSupportedEmail,
  supportedDomainList,
} = await import("../src/utils/emailDomain.js");
const { SUPPORTED_EMAIL_DOMAINS, SUPPORTED_EMAIL_DOMAIN_SET } = await import(
  "../src/config/emailDomains.js"
);

// ---------------------------------------------------------------------------
// Whitelist data integrity
// ---------------------------------------------------------------------------

test("whitelist contains the headline providers the spec names", () => {
  const required = [
    "gmail.com",
    "outlook.com",
    "qq.com",
    "163.com",
    "126.com",
    "foxmail.com",
  ];
  for (const domain of required) {
    assert.ok(
      SUPPORTED_EMAIL_DOMAIN_SET.has(domain),
      `${domain} must be whitelisted`
    );
  }
});

test("whitelist has no duplicates and no malformed entries", () => {
  assert.equal(
    new Set(SUPPORTED_EMAIL_DOMAINS).size,
    SUPPORTED_EMAIL_DOMAINS.length,
    "duplicate domain in whitelist"
  );
  for (const domain of SUPPORTED_EMAIL_DOMAINS) {
    assert.equal(domain, domain.toLowerCase(), `${domain} must be lower-case`);
    assert.ok(!domain.startsWith("@"), `${domain} must not start with @`);
    assert.ok(!domain.includes("/"), `${domain} must not contain a path`);
    assert.ok(domain.includes("."), `${domain} must have a dot`);
  }
});

test("whitelist is frozen so a caller cannot mutate policy at runtime", () => {
  assert.ok(Object.isFrozen(SUPPORTED_EMAIL_DOMAINS));
  assert.throws(() => {
    SUPPORTED_EMAIL_DOMAINS.push("evil.com");
  }, TypeError);
});

// ---------------------------------------------------------------------------
// Domain extraction
// ---------------------------------------------------------------------------

test("extractDomain lower-cases and trims", () => {
  assert.equal(extractDomain("  User@GMAIL.COM  "), "gmail.com");
});

test("extractDomain uses the LAST @ so a planted separator cannot win", () => {
  // If this used indexOf, the domain would read "gmail.com@evil.com".
  assert.equal(extractDomain('"a@gmail.com"@evil.com'), "evil.com");
  assert.equal(extractDomain("a@gmail.com@evil.com"), "evil.com");
});

test("extractDomain returns empty string for values without a usable @", () => {
  assert.equal(extractDomain(""), "");
  assert.equal(extractDomain("gmail.com"), "");
  assert.equal(extractDomain("@gmail.com"), "");
  assert.equal(extractDomain(null), "");
  assert.equal(extractDomain(undefined), "");
});

// ---------------------------------------------------------------------------
// Accepting legitimate addresses
// ---------------------------------------------------------------------------

test("accepts supported providers regardless of case and surrounding space", () => {
  const accepted = [
    "user@gmail.com",
    "USER@GMAIL.COM",
    "  user@Gmail.Com  ",
    "user@gmail.com ",
    "user@outlook.com",
    "user@hotmail.com",
    "user@qq.com",
    "user@vip.qq.com",
    "user@foxmail.com",
    "user@163.com",
    "user@126.com",
    "user@vip.163.com",
    "user@yeah.net",
    "user@icloud.com",
    "user@proton.me",
    "user@yandex.com",
  ];
  for (const email of accepted) {
    assert.equal(isSupportedEmailDomain(email), true, `${email} should pass`);
  }
});

test("accepts a fully-qualified domain spelling with a trailing dot", () => {
  assert.equal(isSupportedEmailDomain("user@gmail.com."), true);
});

// ---------------------------------------------------------------------------
// Bypass attempts — every one of these must be rejected
// ---------------------------------------------------------------------------

test("rejects a whitelisted domain with an appended look-alike suffix", () => {
  const attempts = [
    "a@gmail.com.evil.com",
    "a@163.com.attacker.net",
    "a@qq.com.phish.io",
    "a@outlook.com.cn", // a real domain, but not the one whitelisted
  ];
  for (const email of attempts) {
    assert.equal(isSupportedEmailDomain(email), false, `${email} must fail`);
  }
});

test("rejects near-miss top-level domains", () => {
  const attempts = ["a@gmail.co", "a@gmail.comm", "a@gmailcom", "a@163.co"];
  for (const email of attempts) {
    assert.equal(isSupportedEmailDomain(email), false, `${email} must fail`);
  }
});

test("rejects sub-domains of whitelisted domains", () => {
  const attempts = [
    "a@sub.gmail.com",
    "a@mail.gmail.com",
    "a@x.163.com",
    "a@corp.qq.com", // note: vip.qq.com is listed explicitly; corp is not
  ];
  for (const email of attempts) {
    assert.equal(isSupportedEmailDomain(email), false, `${email} must fail`);
  }
});

test("rejects punycode and IDN spellings of look-alike hosts", () => {
  const attempts = [
    "a@xn--fiqs8s.com",
    "a@xn--gmail-9va.com",
    "a@gnail.com", // one letter swapped
    "a@gmai1.com", // digit instead of letter
  ];
  for (const email of attempts) {
    assert.equal(isSupportedEmailDomain(email), false, `${email} must fail`);
  }
});

test("rejects addresses where the @ is only in the local part", () => {
  const attempts = ["gmail.com", "@gmail.com", "user@gmailcom", "user"];
  for (const email of attempts) {
    assert.equal(isSupportedEmailDomain(email), false, `${email} must fail`);
  }
});

test("rejects non-string input without throwing", () => {
  const values = [null, undefined, 0, 1, true, {}, [], ["a@gmail.com"]];
  for (const value of values) {
    assert.equal(isSupportedEmailDomain(value), false, `${String(value)} must fail`);
  }
});

test("rejects embedded whitespace that would break a naive contains check", () => {
  const attempts = ["a@gmail .com", "a@ gmail.com", "a@gmail\t.com"];
  for (const email of attempts) {
    assert.equal(isSupportedEmailDomain(email), false, `${email} must fail`);
  }
});

// ---------------------------------------------------------------------------
// normalizeSupportedEmail — the guarded helper
// ---------------------------------------------------------------------------

test("normalizeSupportedEmail returns the canonical address for supported input", () => {
  assert.equal(normalizeSupportedEmail("  User@Gmail.COM "), "user@gmail.com");
});

test("normalizeSupportedEmail returns null instead of passing an off-list address through", () => {
  assert.equal(normalizeSupportedEmail("a@gmail.com.evil.com"), null);
  assert.equal(normalizeSupportedEmail("a@sub.gmail.com"), null);
  assert.equal(normalizeSupportedEmail("not-an-email"), null);
  assert.equal(normalizeSupportedEmail(null), null);
});

test("supportedDomainList is a readable, comma-separated string", () => {
  const list = supportedDomainList();
  assert.equal(typeof list, "string");
  assert.ok(list.includes("gmail.com"));
  assert.ok(list.includes(", "));
});
