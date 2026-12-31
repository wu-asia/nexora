/**
 * Reverse-proxy path normalisation regression tests.
 *
 * When an upstream proxy percent-encodes hyphens (`-` -> `%2D`) in the
 * request path, Express must still route hyphenated API endpoints.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-proxy-path-"));
process.env.DB_PATH = path.join(tmpDir, "proxy.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.RESEND_API_KEY = "re_test_key_not_a_real_secret";
process.env.RESEND_FROM_EMAIL = "Nexora <no-reply@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";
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

function post(urlPath, body = {}) {
  return fetch(`${baseUrl}${urlPath}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

test("percent-encoded hyphen reaches /api/auth/verify-email", async () => {
  const res = await post("/api/auth/verify%2Demail", { email: "nobody@example.test", code: "123456" });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.notEqual(body.error, "not_found");
});

test("percent-encoded hyphen reaches /api/admin/auth/change-password", async () => {
  const res = await post("/api/admin/auth/change%2Dpassword", {});
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.error, "unauthorized");
});

test("percent-encoded hyphen reaches /api/auth/email/send-code and keeps query string", async () => {
  const res = await post("/api/auth/email/send%2Dcode?x=1", {});
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.notEqual(body.error, "not_found");
});
