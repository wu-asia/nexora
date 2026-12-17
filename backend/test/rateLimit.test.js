/**
 * Rate limiting tests — separate file so it gets its own process with
 * a deliberately tiny limit (env is read once at module load).
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-rate-"));
process.env.PORT = "3198";
process.env.DB_PATH = path.join(tmpDir, "rate.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "test-admin-token-for-rate-tests";
// Explicitly enable the legacy bearer guard so the "no credentials → 401"
// boundary is exercised (disabled guard would answer 503).
process.env.ADMIN_TOKEN_ENABLED = "true";
// This file validates the contact form limiter only; the legacy admin token
// guard is covered by infra.test.js and api.test.js.
process.env.ALLOWED_ORIGINS = "http://localhost:5173";
process.env.MIN_SUBMIT_SECONDS = "0";
process.env.MAX_FORM_AGE_SECONDS = "3600";
process.env.LOG_LEVEL = "error";
process.env.RATE_LIMIT_PER_IP = "3";
process.env.RATE_LIMIT_IP_WINDOW_SECONDS = "600";
process.env.RATE_LIMIT_GLOBAL = "10000";
process.env.RATE_LIMIT_GLOBAL_WINDOW_SECONDS = "3600";

const { createApp } = await import("../src/app.js");
const { closeDb } = await import("../src/database/index.js");
const { issueFormToken, issueEmailProofToken } = await import("../src/utils/token.js");

const app = createApp();
let server;
let baseUrl;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => {
  server?.close();
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function submit() {
  return fetch(`${baseUrl}/api/contact`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      name: "Jane Doe",
      email: "jane@example.com",
      service: "IT Consulting",
      message: "We need help rebuilding our corporate website this quarter.",
      website: "",
      formToken: issueFormToken(Date.now() - 10_000),
      emailProofToken: issueEmailProofToken("jane@example.com"),
    }),
  });
}

test("the 4th submission from one IP within the window is rate limited", async () => {
  const statuses = [];
  for (let i = 0; i < 4; i += 1) {
    const res = await submit();
    statuses.push(res.status);
  }

  assert.deepEqual(statuses.slice(0, 3), [201, 201, 201]);
  assert.equal(statuses[3], 429);
});

test("a rate-limited response carries Retry-After and a retry hint", async () => {
  const res = await submit();
  const body = await res.json();

  assert.equal(res.status, 429);
  assert.equal(body.ok, false);
  assert.equal(body.error, "rate_limited");
  assert.equal(typeof body.retryAfterSeconds, "number");
  assert.ok(body.retryAfterSeconds > 0);
  assert.ok(res.headers.get("retry-after"));
});

test("rate limiting does not leak internal detail", async () => {
  const raw = JSON.stringify(await (await submit()).json());
  assert.ok(!raw.includes(tmpDir));
  assert.ok(!raw.includes(".db"));
});

test("admin routes reject a request without credentials", async () => {
  const res = await fetch(`${baseUrl}/api/admin/messages`);
  assert.equal(res.status, 401);
});
