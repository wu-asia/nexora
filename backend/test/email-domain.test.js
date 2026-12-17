/**
 * Email domain allowlist — seed parity, matching rules and bypass resistance.
 *
 * The legacy hardcoded list is migrated into the database (migration 007).
 * These tests boot an isolated temporary database and verify:
 *   - the migrated seed is exactly the legacy list;
 *   - domain extraction and input validation are safe;
 *   - no spelling of an address can make an unsupported provider pass.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-domain-"));
process.env.DB_PATH = path.join(tmpDir, "domain.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const {
  extractDomain,
  canonicalDomain,
  normalizeDomainInput,
} = await import("../src/utils/emailDomain.js");
const { isEmailDomainAllowed } = await import("../src/services/emailAllowlist.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const { SUPPORTED_EMAIL_DOMAINS, SUPPORTED_EMAIL_DOMAIN_SET } = await import(
  "../src/config/emailDomains.js"
);

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Migrated seed integrity
// ---------------------------------------------------------------------------

test("migration 007 seeds exactly the legacy hardcoded allowlist", () => {
  const rows = getDb()
    .prepare("SELECT domain FROM email_domain_allowlist ORDER BY domain COLLATE NOCASE")
    .all()
    .map((row) => row.domain);

  assert.equal(rows.length, 31);
  assert.equal(new Set(rows).size, rows.length, "duplicate domain in allowlist");
  assert.deepEqual([...rows].sort(), [...SUPPORTED_EMAIL_DOMAINS].sort());
  for (const domain of SUPPORTED_EMAIL_DOMAINS) {
    assert.ok(SUPPORTED_EMAIL_DOMAIN_SET.has(domain));
    assert.equal(domain, domain.toLowerCase());
  }
});

test("legacy whitelist contains the headline providers the spec names", () => {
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

test("legacy whitelist is frozen so a caller cannot mutate it at runtime", () => {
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

test("canonicalDomain strips trailing dots and lower-cases", () => {
  assert.equal(canonicalDomain("GMAIL.COM."), "gmail.com");
  // Internal whitespace is preserved so it cannot be trimmed into a match.
  assert.equal(canonicalDomain(" gmail.com"), " gmail.com");
});

// ---------------------------------------------------------------------------
// Administrator input validation
// ---------------------------------------------------------------------------

test("normalizeDomainInput lower-cases and trims valid bare domains", () => {
  assert.equal(normalizeDomainInput("  Example.COM  "), "example.com");
  assert.equal(normalizeDomainInput("Sub.Example.co.uk"), "sub.example.co.uk");
  assert.equal(normalizeDomainInput("xn--fiqs8s.com"), "xn--fiqs8s.com");
});

test("normalizeDomainInput rejects malformed or unsafe domains", () => {
  const bad = [
    "",
    "   ",
    null,
    undefined,
    42,
    {},
    ["gmail.com"],
    "@gmail.com",
    "user@gmail.com",
    "https://gmail.com",
    "http://gmail.com",
    "gmail.com/path",
    "gmail.com:25",
    "gmail .com",
    "gmail\t.com",
    "a..b.com",
    ".example.com",
    "example.com.",
    "-bad.com",
    "bad-.com",
    "example.123",
    "localhost",
    `${"a".repeat(64)}.com`,
    `${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(60)}.com`,
  ];
  for (const value of bad) {
    assert.equal(normalizeDomainInput(value), null, `${String(value)} must be rejected`);
  }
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
    assert.equal(isEmailDomainAllowed(email), true, `${email} should pass`);
  }
});

test("accepts a fully-qualified domain spelling with a trailing dot", () => {
  assert.equal(isEmailDomainAllowed("user@gmail.com."), true);
});

// ---------------------------------------------------------------------------
// Bypass attempts — every one of these must be rejected
// ---------------------------------------------------------------------------

test("rejects a whitelisted domain with an appended look-alike suffix", () => {
  const attempts = [
    "a@gmail.com.evil.com",
    "a@163.com.attacker.net",
    "a@qq.com.phish.io",
    "a@outlook.com.cn",
  ];
  for (const email of attempts) {
    assert.equal(isEmailDomainAllowed(email), false, `${email} must fail`);
  }
});

test("rejects near-miss top-level domains", () => {
  const attempts = ["a@gmail.co", "a@gmail.comm", "a@gmailcom", "a@163.co"];
  for (const email of attempts) {
    assert.equal(isEmailDomainAllowed(email), false, `${email} must fail`);
  }
});

test("rejects sub-domains of whitelisted domains", () => {
  const attempts = [
    "a@sub.gmail.com",
    "a@mail.gmail.com",
    "a@x.163.com",
    "a@corp.qq.com",
  ];
  for (const email of attempts) {
    assert.equal(isEmailDomainAllowed(email), false, `${email} must fail`);
  }
});

test("rejects punycode and IDN spellings of look-alike hosts", () => {
  const attempts = [
    "a@xn--fiqs8s.com",
    "a@xn--gmail-9va.com",
    "a@gnail.com",
    "a@gmai1.com",
  ];
  for (const email of attempts) {
    assert.equal(isEmailDomainAllowed(email), false, `${email} must fail`);
  }
});

test("rejects addresses where the @ is only in the local part", () => {
  const attempts = ["gmail.com", "@gmail.com", "user@gmailcom", "user"];
  for (const email of attempts) {
    assert.equal(isEmailDomainAllowed(email), false, `${email} must fail`);
  }
});

test("rejects non-string input without throwing", () => {
  const values = [null, undefined, 0, 1, true, {}, [], ["a@gmail.com"]];
  for (const value of values) {
    assert.equal(isEmailDomainAllowed(value), false, `${String(value)} must fail`);
  }
});

test("rejects embedded whitespace that would break a naive contains check", () => {
  const attempts = ["a@gmail .com", "a@ gmail.com", "a@gmail\t.com"];
  for (const email of attempts) {
    assert.equal(isEmailDomainAllowed(email), false, `${email} must fail`);
  }
});
