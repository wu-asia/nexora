/**
 * IP-level throttling on the email verification endpoints.
 *
 * Runs in its own process with deliberately tiny limits, because config is
 * read once at module load. This is the layer that stops one host from
 * cycling through many addresses; the per-address daily quota is covered in
 * email-verification.test.js.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-emaillimit-"));
process.env.DB_PATH = path.join(tmpDir, "limit.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";
process.env.MIN_SUBMIT_SECONDS = "0";
process.env.RESEND_API_KEY = "re_test_key";
process.env.RESEND_FROM_EMAIL = "Nexora <respond@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";

// Small windows so a test does not have to wait.
process.env.EMAIL_SEND_RATE_LIMIT_PER_IP = "2";
process.env.EMAIL_SEND_RATE_LIMIT_IP_WINDOW_SECONDS = "900";
process.env.EMAIL_VERIFY_RATE_LIMIT_PER_IP = "3";
process.env.EMAIL_VERIFY_RATE_LIMIT_IP_WINDOW_SECONDS = "900";
// Wide policy limits so only the IP limiter can fire.
process.env.EMAIL_CODE_DAILY_LIMIT = "100";
process.env.EMAIL_CODE_RESEND_COOLDOWN_SECONDS = "0";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");

const app = createApp();
let server;
let baseUrl;

const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  const target = typeof url === "string" ? url : String(url?.url ?? url);
  if (!target.startsWith("https://resend.test")) {
    return originalFetch(url, options);
  }
  return new Response(JSON.stringify({ id: "msg" }), { status: 200 });
};

test.before(async () => {
  // The send policy is database-backed now; configure it here instead of
  // relying on the old compile-time env values.
  getDb()
    .prepare(
      `UPDATE email_policy
          SET ip_send_limit = 2, ip_window_seconds = 900,
              daily_limit_per_email = 100, cooldown_seconds = 0,
              global_daily_limit = 0, paused = 0
        WHERE id = 1`
    )
    .run();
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

/** Posts from a given client IP, so two "hosts" can be simulated. */
function post(pathname, body, ip) {
  return fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Forwarded-For": ip,
    },
    body: JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// send-code limiter
// ---------------------------------------------------------------------------

test("send-code stops after the per-IP limit and returns Retry-After", async () => {
  const ip = "198.51.100.1";
  const statuses = [];

  for (let i = 0; i < 4; i += 1) {
    const res = await post(
      "/api/auth/email/send-code",
      { email: `host-${i}@gmail.com` },
      ip
    );
    statuses.push(res.status);
    if (res.status === 429) {
      const body = await res.json();
      assert.equal(body.error, "rate_limited");
      assert.ok(body.retryAfterSeconds > 0);
      assert.equal(
        res.headers.get("retry-after"),
        String(body.retryAfterSeconds)
      );
    }
  }

  // First two pass, the rest are refused — and the differing addresses prove
  // the limiter keys on IP, not on the email.
  assert.deepEqual(statuses.slice(0, 2), [200, 200]);
  assert.ok(
    statuses.slice(2).every((status) => status === 429),
    `expected 429 after the limit, got ${statuses.join(",")}`
  );
});

test("the send limiter is per IP: another host is unaffected", async () => {
  const res = await post(
    "/api/auth/email/send-code",
    { email: "other-host@gmail.com" },
    "198.51.100.99"
  );
  assert.equal(res.status, 200);
});

test("the X-RateLimit headers describe the send bucket", async () => {
  const res = await post(
    "/api/auth/email/send-code",
    { email: "headers@gmail.com" },
    "198.51.100.200"
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("x-ratelimit-limit"), "2");
  assert.equal(res.headers.get("x-ratelimit-remaining"), "1");
});

// ---------------------------------------------------------------------------
// verify-code limiter
// ---------------------------------------------------------------------------

test("verify-code stops after the per-IP limit", async () => {
  const ip = "203.0.113.50";
  const statuses = [];

  for (let i = 0; i < 5; i += 1) {
    const res = await post(
      "/api/auth/email/verify-code",
      { email: "guess@gmail.com", code: "123456" },
      ip
    );
    statuses.push(res.status);
  }

  assert.deepEqual(statuses.slice(0, 3).every((s) => s === 400), true);
  assert.ok(
    statuses.slice(3).every((s) => s === 429),
    `expected 429 after the verify limit, got ${statuses.join(",")}`
  );
});

test("the verify limiter does not consume the send bucket", async () => {
  // A host that has exhausted verify attempts can still request a code.
  const res = await post(
    "/api/auth/email/send-code",
    { email: "still-ok@gmail.com" },
    "203.0.113.50"
  );
  assert.notEqual(res.status, 429, "the two buckets must be independent");
});

// ---------------------------------------------------------------------------
// Rejected requests must not be counted by the limiter's own promises
// ---------------------------------------------------------------------------

test("the limiter counts attempts, not successful outcomes", async () => {
  // Every call below is a 400 (wrong code). They must still count toward the
  // bucket, otherwise an attacker could probe indefinitely by sending bad
  // input and never tripping the limit.
  const ip = "203.0.113.77";
  const statuses = [];
  for (let i = 0; i < 3; i += 1) {
    const res = await post(
      "/api/auth/email/verify-code",
      { email: "bad@gmail.com", code: "000000" },
      ip
    );
    statuses.push(res.status);
  }
  assert.deepEqual(statuses, [400, 400, 400]);

  const blocked = await post(
    "/api/auth/email/verify-code",
    { email: "bad@gmail.com", code: "000000" },
    ip
  );
  assert.equal(blocked.status, 429);
});
