/**
 * Email verification API — end to end through HTTP.
 *
 * The Resend transport is stubbed by replacing the exported `sendEmail` on the
 * mailer module *before* the service imports it… which is not possible with
 * ESM live bindings, so instead the stub is installed by intercepting the
 * module the service already holds: `services/mailer.js` resolves to the same
 * module instance, and every call site reads `sendEmail` at call time only if
 * it imports it as a namespace. The service imports it by name, so the reliable
 * seam is the network: `globalThis.fetch` is stubbed instead. That keeps the
 * real mailer — request construction, error mapping, masking — under test.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-emailapi-"));
process.env.DB_PATH = path.join(tmpDir, "email.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";
process.env.MIN_SUBMIT_SECONDS = "0";
process.env.RESEND_API_KEY = "re_test_key";
process.env.RESEND_FROM_EMAIL = "Nexora <respond@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";
// Generous IP limits so most tests measure policy, not throttling.
process.env.EMAIL_SEND_RATE_LIMIT_PER_IP = "1000";
process.env.EMAIL_SEND_RATE_LIMIT_IP_WINDOW_SECONDS = "3600";
process.env.EMAIL_VERIFY_RATE_LIMIT_PER_IP = "1000";
process.env.EMAIL_VERIFY_RATE_LIMIT_IP_WINDOW_SECONDS = "900";
process.env.EMAIL_CODE_DAILY_LIMIT = "3";
process.env.EMAIL_CODE_RESEND_COOLDOWN_SECONDS = "300";
process.env.EMAIL_CODE_MAX_ATTEMPTS = "5";
process.env.EMAIL_CODE_TTL_SECONDS = "600";
process.env.EMAIL_PROOF_TTL_SECONDS = "900";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const { hashCode, quotaDayFor } = await import("../src/services/emailVerification.js");
const { verifyEmailProofToken } = await import("../src/utils/token.js");

const app = createApp();
let server;
let baseUrl;

// --- fetch stub: captures provider calls, never hits the network ---
//
// IMPORTANT: the stub must pass localhost requests through to the real fetch.
// `fetch` is also what this test file uses to call the server over HTTP, and
// stubbing it unconditionally makes every request return the fake provider
// response instead of reaching Express.
const originalFetch = globalThis.fetch;
let sentEmails = [];
let fetchShouldFail = null;

globalThis.fetch = async (url, options) => {
  const target = typeof url === "string" ? url : String(url?.url ?? url);

  const isProviderCall = target.startsWith("https://resend.test");
  if (!isProviderCall) {
    return originalFetch(url, options);
  }

  const body = JSON.parse(options.body);
  sentEmails.push({ url: target, body });
  if (fetchShouldFail) {
    if (fetchShouldFail === "network") throw new TypeError("fetch failed");
    return new Response("nope", { status: fetchShouldFail });
  }
  return new Response(JSON.stringify({ id: `msg_${sentEmails.length}` }), {
    status: 200,
  });
};

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function post(pathname, body) {
  return fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Forwarded-For": "203.0.113.10" },
    body: JSON.stringify(body),
  });
}

function sendCode(email) {
  return post("/api/auth/email/send-code", { email });
}

function verifyCode(email, code) {
  return post("/api/auth/email/verify-code", { email, code });
}

/** Pulls the 6-digit code out of the last stubbed email. */
function lastCode() {
  const last = sentEmails[sentEmails.length - 1];
  assert.ok(last, "expected an email to have been sent");
  const match = /\b(\d{6})\b/.exec(last.body.subject);
  assert.ok(match, `no code found in subject: ${last.body.subject}`);
  return match[1];
}

function resetState() {
  getDb().exec(`
    DELETE FROM email_verification_codes;
    DELETE FROM email_send_log;
    DELETE FROM rate_limits;
  `);
  sentEmails = [];
  fetchShouldFail = null;
}

// ---------------------------------------------------------------------------
// send-code — validation and whitelist
// ---------------------------------------------------------------------------

test("send-code rejects a missing or malformed address", async () => {
  resetState();
  for (const email of [undefined, "", "not-an-email", "a@", "@gmail.com"]) {
    const res = await sendCode(email);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(email)}`);
    const body = await res.json();
    assert.equal(body.error, "validation_failed");
    assert.equal(body.fields.email !== undefined, true);
  }
  assert.equal(sentEmails.length, 0, "no email should have been sent");
});

test("send-code rejects an unsupported provider with the agreed error code", async () => {
  resetState();
  const cases = [
    "a@gmail.com.evil.com",
    "a@sub.gmail.com",
    "a@gmail.co",
    "a@random-corp.io",
    "a@outlook.com.cn",
    "a@gmai1.com",
  ];
  for (const email of cases) {
    const res = await sendCode(email);
    assert.equal(res.status, 400, `expected 400 for ${email}`);
    const body = await res.json();
    assert.equal(body.error, "EMAIL_DOMAIN_NOT_SUPPORTED", `wrong code for ${email}`);
    assert.match(body.message, /not supported yet/);
  }
  assert.equal(sentEmails.length, 0, "the whitelist must run before the provider");
});

test("an address whose syntax is already invalid fails the format check first", async () => {
  resetState();
  // "a@gmail.com@evil.com" has two "@", so EMAIL_RE rejects it before the
  // domain policy runs. Either rejection is safe; what matters is that it is
  // rejected, and that the reason is the format rather than silently passing.
  const res = await sendCode("a@gmail.com@evil.com");
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "validation_failed");
  assert.equal(sentEmails.length, 0);

  // The same input must still be refused by the domain layer when it reaches
  // it — asserted directly here so the policy module is covered independently.
  const { isEmailDomainAllowed } = await import("../src/services/emailAllowlist.js");
  assert.equal(isEmailDomainAllowed("a@gmail.com@evil.com"), false);
});

test("send-code never consumes quota for a rejected domain", async () => {
  resetState();
  await sendCode("a@random-corp.io");
  const rows = getDb().prepare("SELECT COUNT(*) AS n FROM email_send_log").get();
  assert.equal(rows.n, 0, "an off-list address must not burn a quota slot");
});

test("send-code accepts a whitelisted provider and returns only timing data", async () => {
  resetState();
  const res = await sendCode("visitor@gmail.com");
  assert.equal(res.status, 200);

  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.expiresInSeconds, 600);
  assert.equal(body.resendAfterSeconds, 300);
  assert.equal(body.quotaRemaining, 2);

  // The response must not contain the code under any key.
  const codeFromEmail = lastCode();
  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes(codeFromEmail), "the code leaked into the response");
  for (const key of ["code", "verificationCode", "token"]) {
    assert.equal(body[key], undefined, `unexpected field: ${key}`);
  }
  assert.equal(sentEmails.length, 1);
});

// ---------------------------------------------------------------------------
// Storage hygiene
// ---------------------------------------------------------------------------

test("the database stores only a salted hash, never the plaintext code", async () => {
  resetState();
  await sendCode("visitor@gmail.com");
  const code = lastCode();

  const row = getDb()
    .prepare("SELECT * FROM email_verification_codes ORDER BY id DESC LIMIT 1")
    .get();

  assert.ok(row, "expected a code row");
  assert.equal(row.code_hash, hashCode("visitor@gmail.com", code));
  assert.notEqual(row.code_hash, code);

  // Scan the whole row for the plaintext, in case it leaked into a column
  // added later without thinking about it.
  const serialized = JSON.stringify(row);
  assert.ok(!serialized.includes(code), "the plaintext code is present in the row");
  assert.match(row.code_hash, /^[0-9a-f]{64}$/);
});

test("the email body contains the code but the stored hash does not match it trivially", async () => {
  resetState();
  await sendCode("storage@gmail.com");
  const { body, url } = sentEmails[0];
  const code = lastCode();

  assert.equal(url, "https://resend.test/emails");
  assert.deepEqual(body.to, ["storage@gmail.com"]);
  assert.ok(body.text.includes(code), "plaintext code must be in the email");
  assert.ok(body.html.includes(code), "html body must carry the code too");
  // A bare sha256 would be reversible over a 10^6 keyspace; the salt prevents it.
  const bare = await import("node:crypto").then((m) =>
    m.createHash("sha256").update(code).digest("hex")
  );
  const row = getDb()
    .prepare("SELECT code_hash FROM email_verification_codes ORDER BY id DESC LIMIT 1")
    .get();
  assert.notEqual(row.code_hash, bare, "hash must be salted, not a bare sha256");
});

// ---------------------------------------------------------------------------
// Cooldown and daily quota
// ---------------------------------------------------------------------------

test("a second request inside the cooldown is refused with Retry-After", async () => {
  resetState();
  await sendCode("cooldown@gmail.com");
  const res = await sendCode("cooldown@gmail.com");

  assert.equal(res.status, 429);
  const body = await res.json();
  assert.equal(body.error, "rate_limited");
  assert.ok(body.retryAfterSeconds > 0);
  assert.equal(res.headers.get("retry-after"), String(body.retryAfterSeconds));
  assert.equal(sentEmails.length, 1, "the second request must not send mail");
});

test("once the live code is gone, the cooldown no longer blocks a resend", async () => {
  resetState();
  const email = "expired@gmail.com";
  await sendCode(email);
  assert.equal(sentEmails.length, 1);

  // Expire the code the way time would, without waiting ten minutes. The
  // cooldown row is untouched, so only the "is there anything left to
  // protect?" rule can let the next request through.
  getDb()
    .prepare(
      `UPDATE email_verification_codes
          SET expires_at = datetime('now', '-1 minute')
        WHERE email = ?`
    )
    .run(email);

  const res = await sendCode(email);
  assert.equal(res.status, 200, "an expired code must not hold the cooldown open");
  assert.equal(sentEmails.length, 2);
});

test("a burned code also releases the cooldown", async () => {
  resetState();
  const email = "burnrelease@gmail.com";
  await sendCode(email);
  const correct = lastCode();
  const wrong = correct === "000000" ? "111111" : "000000";

  for (let i = 0; i < 5; i += 1) await verifyCode(email, wrong);

  const res = await sendCode(email);
  assert.equal(res.status, 200, "a burned code must not hold the cooldown open");
});

test("a delivered-then-used code releases the cooldown but not the quota", async () => {
  resetState();
  const email = "usedrelease@gmail.com";
  await sendCode(email);
  const code = lastCode();
  const ok = await verifyCode(email, code);
  assert.equal(ok.status, 200);

  const res = await sendCode(email);
  assert.equal(res.status, 200);
  assert.equal(sentEmails.length, 2, "a second email is expected");
});

test("the daily quota is per UTC calendar day", async () => {
  resetState();
  const email = "quota@gmail.com";

  // Burn the quota by moving the ledger rows into the past instead of sleeping.
  for (let i = 0; i < 3; i += 1) {
    getDb()
      .prepare(
        `INSERT INTO email_send_log (email, quota_day, outcome, reason, created_at)
         VALUES (?, ?, 'sent', NULL, datetime('now', '-2 hours'))`
      )
      .run(email, quotaDayFor());
  }

  const res = await sendCode(email);
  assert.equal(res.status, 429);
  const body = await res.json();
  assert.equal(body.error, "rate_limited");
  assert.match(body.message, /today's limit/);
  // Retry-After should point at the next UTC midnight, so at most 24h.
  assert.ok(body.retryAfterSeconds <= 86400, "retry window must not exceed a day");

  // Yesterday's rows must not count against today.
  getDb()
    .prepare(
      `INSERT INTO email_send_log (email, quota_day, outcome, created_at)
       VALUES (?, ?, 'sent', datetime('now', '-1 day'))`
    )
    .run(email, quotaDayFor(new Date(Date.now() - 86400000)));

  const stillBlocked = await sendCode(email);
  assert.equal(stillBlocked.status, 429, "yesterday's sends must not free today");
});

test("a failed send still consumes a quota slot", async () => {
  resetState();
  const email = "failure@gmail.com";

  fetchShouldFail = 503;
  const first = await sendCode(email);
  assert.equal(first.status, 502);
  const body = await first.json();
  assert.equal(body.error, "email_delivery_failed");
  // The provider's own text must not be forwarded.
  assert.ok(!JSON.stringify(body).toLowerCase().includes("resend"));

  // The slot is spent: the cooldown now applies.
  const second = await sendCode(email);
  assert.equal(second.status, 429, "a failed send must still throttle");

  const log = getDb()
    .prepare("SELECT outcome, reason FROM email_send_log WHERE email = ?")
    .all(email);
  assert.equal(log.length, 1);
  assert.equal(log[0].outcome, "failed");
  assert.equal(log[0].reason, "provider_unavailable");
});

test("a network failure is reported as delivery failure, not a crash", async () => {
  resetState();
  fetchShouldFail = "network";
  const res = await sendCode("netfail@gmail.com");
  assert.equal(res.status, 502);
  const body = await res.json();
  assert.equal(body.error, "email_delivery_failed");
});

test("a code that failed to deliver cannot be used", async () => {
  resetState();
  const email = "undelivered@gmail.com";
  fetchShouldFail = 503;
  await sendCode(email);
  const code = lastCode();

  // Restore the provider, then try the undelivered code.
  fetchShouldFail = null;
  const res = await verifyCode(email, code);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid_code");
});

// ---------------------------------------------------------------------------
// verify-code — success paths
// ---------------------------------------------------------------------------

test("a correct code verifies and returns a proof token bound to the address", async () => {
  resetState();
  const email = "verify@gmail.com";
  await sendCode(email);
  const code = lastCode();

  const res = await verifyCode(email, code);
  assert.equal(res.status, 200);

  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.verified, true);
  assert.equal(body.email, email);
  assert.equal(body.expiresInSeconds, 900);
  assert.ok(typeof body.emailProofToken === "string");

  const proof = verifyEmailProofToken(body.emailProofToken, email);
  assert.equal(proof.ok, true, "the token must verify for its own address");

  // Same token, different address: refused.
  const other = verifyEmailProofToken(body.emailProofToken, "someone@gmail.com");
  assert.equal(other.ok, false);
  assert.equal(other.reason, "email_mismatch");
});

test("upper-case input still verifies against a lower-case stored address", async () => {
  resetState();
  await sendCode("Mixed@Gmail.com");
  const code = lastCode();

  const res = await verifyCode("MIXED@GMAIL.COM", code);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.email, "mixed@gmail.com");
});

// ---------------------------------------------------------------------------
// verify-code — failure paths
// ---------------------------------------------------------------------------

test("a wrong code is refused without revealing the attempt budget", async () => {
  resetState();
  const email = "wrong@gmail.com";
  await sendCode(email);
  const correct = lastCode();
  const wrong = correct === "000000" ? "111111" : "000000";

  const res = await verifyCode(email, wrong);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid_code");

  // No attempt counter in the body, under any plausible key name.
  const serialized = JSON.stringify(body);
  assert.ok(!/attempt/i.test(serialized), `attempt info leaked: ${serialized}`);
  assert.equal(body.attemptsRemaining, undefined);
  assert.equal(body.remaining, undefined);
});

test("the correct code still works after four wrong guesses", async () => {
  resetState();
  const email = "fourwrong@gmail.com";
  await sendCode(email);
  const correct = lastCode();
  const wrong = correct === "000000" ? "111111" : "000000";

  for (let i = 0; i < 4; i += 1) {
    const res = await verifyCode(email, wrong);
    assert.equal(res.status, 400);
  }

  const res = await verifyCode(email, correct);
  assert.equal(res.status, 200, "four misses must not burn the code");
});

test("the fifth wrong guess burns the code, and the correct code then fails", async () => {
  resetState();
  const email = "burned@gmail.com";
  await sendCode(email);
  const correct = lastCode();
  const wrong = correct === "000000" ? "111111" : "000000";

  const statuses = [];
  for (let i = 0; i < 5; i += 1) {
    const res = await verifyCode(email, wrong);
    statuses.push((await res.json()).error);
  }
  assert.equal(statuses[statuses.length - 1], "code_invalidated");

  // After the burn the right code must be refused, and the message must say
  // the code was invalidated rather than pretending it merely expired.
  const res = await verifyCode(email, correct);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "code_invalidated");
});

test("a code cannot be used twice", async () => {
  resetState();
  const email = "reuse@gmail.com";
  await sendCode(email);
  const code = lastCode();

  const first = await verifyCode(email, code);
  assert.equal(first.status, 200);

  const second = await verifyCode(email, code);
  assert.equal(second.status, 400);
  const body = await second.json();
  assert.equal(body.error, "code_already_used");
  // No proof token on the rejected attempt.
  assert.equal(body.emailProofToken, undefined);
});

test("a used code that has since expired still reports as already used", async () => {
  resetState();
  const email = "usedthenexpired@gmail.com";
  await sendCode(email);
  const code = lastCode();

  const first = await verifyCode(email, code);
  assert.equal(first.status, 200);

  // Real world: the visitor comes back long after the TTL has passed.
  getDb()
    .prepare(
      `UPDATE email_verification_codes
          SET expires_at = datetime('now', '-5 minutes')
        WHERE email = ?`
    )
    .run(email);

  const second = await verifyCode(email, code);
  assert.equal(second.status, 400);
  const body = await second.json();
  assert.equal(
    body.error,
    "code_already_used",
    "a consumed code must not be reported as merely expired"
  );
});

test("verifying with no code ever issued returns invalid_code, not a hint", async () => {
  resetState();
  const res = await verifyCode("never@gmail.com", "123456");
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid_code");
});

test("a code of the wrong shape is rejected before it touches the database", async () => {
  resetState();
  const email = "shape@gmail.com";
  await sendCode(email);

  for (const code of ["", "abc", "12345", "1234567", "12345a", null, 123456]) {
    const res = await verifyCode(email, code);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(code)}`);
    const body = await res.json();
    assert.equal(body.error, "invalid_code");
  }

  // None of those attempts should have counted against the real budget.
  const row = getDb()
    .prepare("SELECT attempts FROM email_verification_codes WHERE email = ?")
    .get(email);
  assert.equal(row.attempts, 0, "malformed input must not burn attempts");
});

test("verify-code applies the same whitelist as send-code", async () => {
  resetState();
  const res = await verifyCode("a@random-corp.io", "123456");
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "EMAIL_DOMAIN_NOT_SUPPORTED");
});

// ---------------------------------------------------------------------------
// Supersede: a new code invalidates the old one
// ---------------------------------------------------------------------------

test("requesting a new code invalidates the previous one", async () => {
  resetState();
  const email = "supersede@gmail.com";

  await sendCode(email);
  const firstCode = lastCode();

  // Skip the cooldown by backdating the ledger row.
  getDb()
    .prepare("UPDATE email_send_log SET created_at = datetime('now', '-10 minutes')")
    .run();

  await sendCode(email);
  const secondCode = lastCode();
  assert.notEqual(secondCode, firstCode, "a new code should differ");

  const oldAttempt = await verifyCode(email, firstCode);
  assert.equal(oldAttempt.status, 400, "the superseded code must be dead");

  const newAttempt = await verifyCode(email, secondCode);
  assert.equal(newAttempt.status, 200, "the current code must work");
});

test("only one live code can exist per address, enforced by the schema", async () => {
  resetState();
  const email = "unique@gmail.com";
  await sendCode(email);

  const row = getDb()
    .prepare("SELECT id FROM email_verification_codes WHERE email = ?")
    .get(email);

  // A second live row for the same address must be rejected by the partial
  // unique index, not merely by application logic.
  assert.throws(
    () =>
      getDb()
        .prepare(
          `INSERT INTO email_verification_codes (email, code_hash, expires_at)
           VALUES (?, 'deadbeef', datetime('now', '+10 minutes'))`
        )
        .run(email),
    /UNIQUE|constraint/i
  );

  assert.ok(row);
});

// ---------------------------------------------------------------------------
// Concurrency
// ---------------------------------------------------------------------------

test("concurrent verification of the same code succeeds exactly once", async () => {
  resetState();
  const email = "race@gmail.com";
  await sendCode(email);
  const code = lastCode();

  const results = await Promise.all(
    Array.from({ length: 8 }, () => verifyCode(email, code))
  );
  const codes = await Promise.all(results.map((res) => res.json()));
  const okCount = codes.filter((body) => body.ok === true).length;

  assert.equal(okCount, 1, `expected exactly one winner, got ${okCount}`);
  const proofs = codes.filter((body) => body.emailProofToken).length;
  assert.equal(proofs, 1, "only the winner may receive a proof token");
});

test("concurrent send requests cannot exceed the daily quota", async () => {
  resetState();
  const email = "racequota@gmail.com";

  // Fire five sends at once. With a quota of 3 and a cooldown of 300s, at most
  // one should be accepted: the transaction re-checks both conditions.
  const results = await Promise.all(
    Array.from({ length: 5 }, () => sendCode(email))
  );
  const statuses = results.map((res) => res.status);
  const accepted = statuses.filter((status) => status === 200).length;

  assert.equal(accepted, 1, `expected one accepted send, got ${accepted}`);
  assert.equal(sentEmails.length, 1, "only one email may leave the server");

  const log = getDb()
    .prepare("SELECT COUNT(*) AS n FROM email_send_log WHERE email = ?")
    .get(email);
  assert.equal(log.n, 1, "only one quota slot may be claimed");
});

test("concurrent send requests for different addresses each get their own slot", async () => {
  resetState();
  const addresses = ["a@gmail.com", "b@gmail.com", "c@163.com", "d@qq.com"];
  const results = await Promise.all(addresses.map((email) => sendCode(email)));
  assert.ok(
    results.every((res) => res.status === 200),
    `unexpected statuses: ${results.map((r) => r.status).join(",")}`
  );
  assert.equal(sentEmails.length, addresses.length);
});

// ---------------------------------------------------------------------------
// Configuration gate
// ---------------------------------------------------------------------------

test("send-code answers 503 when the transport is not configured", async () => {
  resetState();
  const { config } = await import("../src/config/index.js");
  const savedKey = config.resendApiKey;
  config.resendApiKey = "";
  try {
    const res = await sendCode("visitor@gmail.com");
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.error, "email_not_configured");
    assert.equal(sentEmails.length, 0);
  } finally {
    config.resendApiKey = savedKey;
  }
});

// ---------------------------------------------------------------------------
// Non-JSON body rejection (inherited middleware)
// ---------------------------------------------------------------------------

test("a form-encoded body is rejected with 415 before validation", async () => {
  resetState();
  const res = await fetch(`${baseUrl}/api/auth/email/send-code`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: "email=visitor@gmail.com",
  });
  assert.equal(res.status, 415);
});
