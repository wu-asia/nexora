/**
 * The password route shares the admin login throttles with the code route, so
 * switching method cannot double an attacker's attempt budget. This file runs
 * with a deliberately tiny IP limit to prove it.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-adminpwlimit-"));
process.env.DB_PATH = path.join(tmpDir, "limit.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ADMIN_OWNER_EMAIL = "owner@example.test";
process.env.LOGIN_MAX_ATTEMPTS_PER_IP = "3";
process.env.LOGIN_MAX_ATTEMPTS_PER_USER = "100";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { closeDb } = await import("../src/database/index.js");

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

function login(body) {
  return fetch(`${baseUrl}/api/admin/auth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("repeated password attempts from one IP are throttled", async () => {
  const statuses = [];
  for (let i = 0; i < 4; i += 1) {
    const res = await login({ email: "owner@example.test", password: `wrong-${i}-password` });
    statuses.push(res.status);
  }
  assert.deepEqual(statuses.slice(0, 3), [401, 401, 401]);

  const last = await login({ email: "owner@example.test", password: "wrong-again" });
  assert.equal(last.status, 429);
  const body = await last.json();
  assert.equal(body.error, "rate_limited");
  assert.ok(Number(body.retryAfterSeconds) > 0);
});

test("the throttle applies to the code route too, not just passwords", async () => {
  const res = await fetch(`${baseUrl}/api/admin/auth/send-code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "owner@example.test" }),
  });
  assert.equal(res.status, 429);
});
