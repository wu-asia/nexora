/**
 * Infrastructure tests: health endpoint, CORS policy, uniform error handling,
 * request body guard and the validation primitives.
 *
 * The app is mounted on an ephemeral port, exactly like api.test.js.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-infra-"));
process.env.DB_PATH = path.join(tmpDir, "infra.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ALLOWED_ORIGINS = "http://localhost:5173";
process.env.LOG_LEVEL = "error";
process.env.BODY_LIMIT = "8kb";

const { createApp } = await import("../src/app.js");
const { closeDb } = await import("../src/database/index.js");
const { LATEST_VERSION } = await import("../src/database/index.js");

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

// ---------------------------------------------------------------------------
// Health
// ---------------------------------------------------------------------------

test("GET /health returns 200 with schema and db flags", async () => {
  const res = await fetch(`${baseUrl}/health`);
  assert.equal(res.status, 200);

  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.status, "ok");
  assert.equal(body.db, "up");
  assert.equal(body.schema, "ok");
  assert.equal(body.version, LATEST_VERSION);
  assert.equal(typeof body.uptimeSeconds, "number");
});

test("GET /health leaks no path, counts or env values", async () => {
  const res = await fetch(`${baseUrl}/health`);
  const text = await res.text();

  assert.ok(!text.includes(tmpDir), "health response must not contain the db path");
  assert.ok(!text.includes("test-salt"), "health response must not contain secrets");
  assert.ok(!/"path"/.test(text));
  assert.ok(!/"tables"/.test(text));
});

test("HEAD /health answers with a status code and no body", async () => {
  const res = await fetch(`${baseUrl}/health`, { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "");
});

test("API responses are marked no-store", async () => {
  const res = await fetch(`${baseUrl}/api/admin/messages`);
  assert.match(res.headers.get("cache-control") || "", /no-store/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});

// ---------------------------------------------------------------------------
// CORS
// ---------------------------------------------------------------------------

test("CORS allows the configured frontend origin", async () => {
  const res = await fetch(`${baseUrl}/health`, {
    headers: { Origin: "http://localhost:5173" },
  });
  assert.equal(res.headers.get("access-control-allow-origin"), "http://localhost:5173");
  // The admin console uses an HttpOnly cookie, so credentials are allowed for
  // this explicit allow-list origin only.
  assert.equal(res.headers.get("access-control-allow-credentials"), "true");
});

test("CORS allows the production domains without env configuration", async () => {
  for (const origin of [
    "https://nexora.christina.dpdns.org",
    "https://nexora-lfb.pages.dev",
  ]) {
    const res = await fetch(`${baseUrl}/health`, { headers: { Origin: origin } });
    assert.equal(res.headers.get("access-control-allow-origin"), origin);
  }
});

test("CORS rejects an unknown origin", async () => {
  const res = await fetch(`${baseUrl}/health`, {
    headers: { Origin: "https://evil.example.com" },
  });
  assert.equal(res.headers.get("access-control-allow-origin"), null);
});

test("CORS preflight for a POST with Authorization header succeeds", async () => {
  const res = await fetch(`${baseUrl}/api/contact`, {
    method: "OPTIONS",
    headers: {
      Origin: "https://nexora.christina.dpdns.org",
      "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "content-type,authorization",
    },
  });
  assert.equal(res.status, 204);
  assert.equal(
    res.headers.get("access-control-allow-origin"),
    "https://nexora.christina.dpdns.org"
  );
  const allowed = (res.headers.get("access-control-allow-headers") || "").toLowerCase();
  assert.ok(allowed.includes("authorization"));
  assert.ok(allowed.includes("content-type"));
});

// ---------------------------------------------------------------------------
// Error handling
// ---------------------------------------------------------------------------

test("unknown routes answer a uniform 404 without echoing the path", async () => {
  const res = await fetch(`${baseUrl}/api/does-not-exist?secret=abc`);
  assert.equal(res.status, 404);

  const body = await res.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, "not_found");
  assert.ok(!JSON.stringify(body).includes("does-not-exist"));
});

test("malformed JSON answers 400 invalid_json", async () => {
  const res = await fetch(`${baseUrl}/api/contact`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{ this is not json",
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid_json");
});

test("oversized bodies answer 413 without a stack trace", async () => {
  const res = await fetch(`${baseUrl}/api/contact`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "x".repeat(20 * 1024) }),
  });
  assert.equal(res.status, 413);

  const body = await res.json();
  assert.equal(body.error, "payload_too_large");
  assert.ok(!JSON.stringify(body).includes("at "));
});

test("writes with a non-JSON content type are rejected", async () => {
  const res = await fetch(`${baseUrl}/api/contact`, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: "message=hello",
  });
  assert.equal(res.status, 415);
  const body = await res.json();
  assert.equal(body.error, "unsupported_media_type");
});

// ---------------------------------------------------------------------------
// Validation primitives
// ---------------------------------------------------------------------------

const { cleanText, isValidEmail, escapeLike, countLinks, checkText } = await import(
  "../src/utils/validation.js"
);

test("cleanText normalises unicode, strips control and invisible characters", () => {
  assert.equal(cleanText("  hello\u0000 world  "), "hello world");
  assert.equal(cleanText("a\u200Bb"), "ab");
  assert.equal(cleanText("x\r\ny"), "x\ny");
  assert.equal(cleanText("ﬀ"), "ff"); // NFKC folds the ligature
  assert.equal(cleanText(null), "");
  assert.equal(cleanText(123), "");
});

test("isValidEmail accepts normal addresses and rejects malformed ones", () => {
  for (const valid of [
    "a@b.co",
    "first.last+tag@sub.example.org",
    "UPPER@EXAMPLE.COM",
  ]) {
    assert.equal(isValidEmail(valid), true, valid);
  }
  for (const invalid of [
    "",
    "no-at-sign",
    "a@b",
    "a@b.c",
    "a b@c.de",
    "a@b..de",
    `${"x".repeat(250)}@example.com`,
  ]) {
    assert.equal(isValidEmail(invalid), false, invalid);
  }
});

test("escapeLike neutralises LIKE wildcards", () => {
  assert.equal(escapeLike("100%_done"), "100\\%\\_done");
  assert.equal(escapeLike("back\\slash"), "back\\\\slash");
});

test("countLinks counts http and https URLs", () => {
  assert.equal(countLinks("see https://a.com and http://b.com"), 2);
  assert.equal(countLinks("no links here"), 0);
});

test("checkText reports required, min and max violations", () => {
  const fields = {};
  checkText(fields, "title", "   ", { label: "Title", min: 4, max: 10 });
  assert.match(fields.title, /required/);

  const short = {};
  checkText(short, "title", "abc", { label: "Title", min: 4, max: 10 });
  assert.match(short.title, /at least 4/);

  const long = {};
  checkText(long, "title", "abcdefghijkl", { label: "Title", min: 4, max: 10 });
  assert.match(long.title, /10 characters or fewer/);

  const ok = {};
  const value = checkText(ok, "title", "  valid title ", { label: "Title", min: 4, max: 20 });
  assert.deepEqual(ok, {});
  assert.equal(value, "valid title");
});
