/**
 * Rate limiting on the feedback endpoints.
 *
 * Runs in its own process with deliberately tiny limits, because config is
 * read once at module load and the limiter counters live in SQLite.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-fblimit-"));
process.env.DB_PATH = path.join(tmpDir, "limit.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.MIN_SUBMIT_SECONDS = "0";
process.env.MAX_FORM_AGE_SECONDS = "3600";
process.env.LOG_LEVEL = "error";
process.env.FEEDBACK_RATE_LIMIT_PER_IP = "3";
process.env.FEEDBACK_RATE_LIMIT_IP_WINDOW_SECONDS = "600";
process.env.FEEDBACK_RATE_LIMIT_GLOBAL = "10000";
process.env.LOOKUP_RATE_LIMIT_PER_IP = "2";
process.env.LOOKUP_RATE_LIMIT_IP_WINDOW_SECONDS = "600";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const { issueFormToken, issueEmailProofToken } = await import("../src/utils/token.js");

const app = createApp();
let server;
let baseUrl;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function submit() {
  return fetch(`${baseUrl}/api/feedback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      type: "question",
      title: "Rate limit probe",
      description: "This submission exists to exercise the rate limiter.",
      formToken: issueFormToken(Date.now() - 5_000, "feedback"),
    }),
  });
}

function lookup() {
  return fetch(`${baseUrl}/api/feedback/lookup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ reference: "NX-AAAAAAAA", accessToken: "D".repeat(43) }),
  });
}

test("submissions are allowed up to the limit, then answered 429", async () => {
  const statuses = [];
  for (let i = 0; i < 4; i += 1) statuses.push((await submit()).status);

  assert.deepEqual(statuses.slice(0, 3), [201, 201, 201]);
  assert.equal(statuses[3], 429);
});

test("a 429 carries Retry-After and a machine-readable code", async () => {
  const res = await submit();
  assert.equal(res.status, 429);

  const retryAfter = Number(res.headers.get("retry-after"));
  assert.ok(Number.isInteger(retryAfter) && retryAfter > 0 && retryAfter <= 600);

  const body = await res.json();
  assert.equal(body.error, "rate_limited");
  assert.equal(typeof body.message, "string");
  assert.equal(body.retryAfterSeconds, retryAfter);
});

test("the stored counter matches the limit, not the attempts", async () => {
  // Three allowed + one rejected: the counter must stop at the limit so a
  // flood cannot inflate it and extend the window indefinitely.
  const rows = getDb()
    .prepare("SELECT * FROM rate_limits WHERE key LIKE 'feedback:submit:ip:%'")
    .all();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].count, 3);
});

test("lookups have their own tighter budget", async () => {
  const first = await lookup();
  const second = await lookup();
  const third = await lookup();

  assert.equal(first.status, 404); // valid shape, unknown ticket
  assert.equal(second.status, 404);
  assert.equal(third.status, 429);
});

test("submit and lookup limits are independent", async () => {
  // Submit is exhausted, lookup was just exhausted too, but they must not
  // share a bucket: reset the lookup window by using a fresh key prefix check.
  const keys = getDb()
    .prepare("SELECT key FROM rate_limits")
    .all()
    .map((row) => row.key);

  assert.ok(keys.some((key) => key.startsWith("feedback:submit:ip:")));
  assert.ok(keys.some((key) => key.startsWith("feedback:lookup:ip:")));
});

test("the contact form keeps its own separate budget", async () => {
  const tokenRes = await fetch(`${baseUrl}/api/contact/token`);
  const { token } = await tokenRes.json();

  const res = await fetch(`${baseUrl}/api/contact`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Rate Test",
      email: "rate@example.com",
      service: "Other",
      subject: "independent budget",
      message: "This should not be blocked by the feedback limiter.",
      formToken: token,
      emailProofToken: issueEmailProofToken("rate@example.com"),
    }),
  });

  // Contact has its own default ceiling (3/10min) and no attempts here yet.
  assert.equal(res.status, 201);
});
