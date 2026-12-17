/**
 * API integration tests — boots the real Express app against a temp SQLite file.
 * Run with: npm test (inside backend/)
 */

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Configure a throwaway database before any module reads config.
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-test-"));
process.env.PORT = "3199";
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "test-admin-token";
// The legacy contact-message channel is disabled by default; this suite
// explicitly opts in to cover that backwards-compatible bearer-only surface.
process.env.ADMIN_TOKEN_ENABLED = "true";
process.env.ALLOWED_ORIGINS = "http://localhost:5173";
process.env.MIN_SUBMIT_SECONDS = "0";
process.env.MAX_FORM_AGE_SECONDS = "3600";
process.env.LOG_LEVEL = "error";
// Keep per-IP limiting out of the way for the functional tests;
// rate limiting is verified separately by rebuilding the app with a low limit.
process.env.RATE_LIMIT_PER_IP = "1000";
process.env.RATE_LIMIT_GLOBAL = "10000";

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

test.after(() => {
  server?.close();
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function validBody(overrides = {}) {
  return {
    name: "Jane Doe",
    email: "jane@example.com",
    service: "IT Consulting",
    subject: "Website rebuild",
    message: "We need help rebuilding our corporate website this quarter.",
    website: "",
    formToken: issueFormToken(Date.now() - 10_000),
    emailProofToken: issueEmailProofToken("jane@example.com"),
    ...overrides,
  };
}

function post(body, headers = {}) {
  return fetch(`${baseUrl}/api/contact`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function countRows() {
  return getDb().prepare("SELECT COUNT(*) AS n FROM contact_messages").get().n;
}

// --- health ---

test("GET /health reports ok and a coarse db flag", async () => {
  const res = await fetch(`${baseUrl}/health`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.db, "up");
  assert.equal(typeof body.uptimeSeconds, "number");
  // Must not leak internals.
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes(tmpDir));
  assert.ok(!raw.includes("password"));
  assert.ok(!raw.includes(tmpDir));
});

// --- token ---

test("GET /api/contact/token issues a usable token", async () => {
  const res = await fetch(`${baseUrl}/api/contact/token`);
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.equal(typeof body.token, "string");
  assert.ok(body.token.includes("."));
});

// --- happy path ---

test("POST /api/contact stores a valid submission", async () => {
  const before = countRows();
  const res = await post(validBody());
  const body = await res.json();

  assert.equal(res.status, 201);
  assert.equal(body.ok, true);
  assert.equal(typeof body.id, "number");
  assert.equal(countRows(), before + 1);

  const row = getDb()
    .prepare("SELECT * FROM contact_messages WHERE id = ?")
    .get(body.id);
  assert.equal(row.name, "Jane Doe");
  assert.equal(row.email, "jane@example.com");
  assert.equal(row.status, "new");
  assert.equal(row.subject, "Website rebuild");
  // IP must be stored hashed, never raw.
  assert.equal(row.ip_hash.length, 64);
});

// --- validation ---

test("POST /api/contact rejects invalid fields with per-field messages", async () => {
  const before = countRows();
  const res = await post(
    validBody({ name: "", email: "not-an-email", message: "short" })
  );
  const body = await res.json();

  assert.equal(res.status, 400);
  assert.equal(body.ok, false);
  assert.equal(body.error, "validation_failed");
  assert.ok(body.fields.name);
  assert.ok(body.fields.email);
  assert.ok(body.fields.message);
  assert.equal(countRows(), before);
});

test("POST /api/contact rejects an oversized message", async () => {
  const res = await post(validBody({ message: "a".repeat(5001) }));
  assert.equal(res.status, 400);
});

test("POST /api/contact rejects a service outside the allow-list", async () => {
  const res = await post(validBody({ service: "hacked" }));
  assert.equal(res.status, 400);
});

// --- anti-bot ---

test("honeypot submissions answer 201 but are not stored", async () => {
  const before = countRows();
  const res = await post(validBody({ website: "http://spam.example" }));
  assert.equal(res.status, 201);
  assert.equal(countRows(), before);
});

test("a missing form token is rejected", async () => {
  const res = await post(validBody({ formToken: "" }));
  const body = await res.json();
  assert.equal(res.status, 400);
  assert.equal(body.error, "invalid_submission");
});

test("a forged form token is rejected", async () => {
  const res = await post(validBody({ formToken: "123.forged-signature" }));
  assert.equal(res.status, 400);
});

// --- body limits ---

test("an oversized body answers 413 without leaking internals", async () => {
  const res = await post(validBody({ message: "x".repeat(70_000) }));
  const body = await res.json();
  assert.equal(res.status, 413);
  assert.equal(body.error, "payload_too_large");
  const raw = JSON.stringify(body);
  assert.ok(!raw.includes("node_modules"));
  assert.ok(!raw.includes(tmpDir));
});

test("malformed JSON answers 400", async () => {
  const res = await fetch(`${baseUrl}/api/contact`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{ not json",
  });
  assert.equal(res.status, 400);
});

// --- CORS ---

test("allowed origin is echoed in Access-Control-Allow-Origin", async () => {
  const res = await fetch(`${baseUrl}/api/contact/token`, {
    headers: { Origin: "http://localhost:5173" },
  });
  assert.equal(res.headers.get("access-control-allow-origin"), "http://localhost:5173");
});

test("unknown origin gets no CORS grant", async () => {
  const res = await fetch(`${baseUrl}/api/contact/token`, {
    headers: { Origin: "https://evil.example" },
  });
  assert.equal(res.headers.get("access-control-allow-origin"), null);
});

// --- admin ---

test("admin list requires a bearer token", async () => {
  const res = await fetch(`${baseUrl}/api/admin/messages`);
  assert.equal(res.status, 401);
});

test("admin list rejects a wrong token", async () => {
  const res = await fetch(`${baseUrl}/api/admin/messages`, {
    headers: { Authorization: "Bearer wrong-token" },
  });
  assert.equal(res.status, 401);
});

test("admin list returns messages with a valid token", async () => {
  await post(validBody({ subject: "admin-visible" }));

  const res = await fetch(`${baseUrl}/api/admin/messages?limit=5`, {
    headers: { Authorization: "Bearer test-admin-token" },
  });
  const body = await res.json();

  assert.equal(res.status, 200);
  assert.equal(body.ok, true);
  assert.ok(body.total >= 1);
  assert.ok(Array.isArray(body.messages));
  assert.ok(body.messages.length <= 5);
  // List view must not return the full body for every row.
  assert.ok("message_preview" in body.messages[0]);
});

test("admin list clamps an excessive limit", async () => {
  const res = await fetch(`${baseUrl}/api/admin/messages?limit=9999`, {
    headers: { Authorization: "Bearer test-admin-token" },
  });
  const body = await res.json();
  assert.equal(body.limit, 100);
});

test("admin detail returns the full message", async () => {
  const created = await (await post(validBody())).json();
  const res = await fetch(`${baseUrl}/api/admin/messages/${created.id}`, {
    headers: { Authorization: "Bearer test-admin-token" },
  });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.ok(body.message.message.length > 20);
});

test("admin detail 404s for an unknown id", async () => {
  const res = await fetch(`${baseUrl}/api/admin/messages/999999`, {
    headers: { Authorization: "Bearer test-admin-token" },
  });
  assert.equal(res.status, 404);
});

test("admin can update message status, and rejects an invalid one", async () => {
  const created = await (await post(validBody())).json();

  const ok = await fetch(`${baseUrl}/api/admin/messages/${created.id}`, {
    method: "PATCH",
    headers: {
      Authorization: "Bearer test-admin-token",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ status: "read" }),
  });
  assert.equal(ok.status, 200);

  const bad = await fetch(`${baseUrl}/api/admin/messages/${created.id}`, {
    method: "PATCH",
    headers: {
      Authorization: "Bearer test-admin-token",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ status: "deleted" }),
  });
  assert.equal(bad.status, 400);
});

// --- 404 ---

test("unknown route answers 404 without echoing the path", async () => {
  const res = await fetch(`${baseUrl}/api/nope/really-not-here`);
  const body = await res.json();
  assert.equal(res.status, 404);
  assert.equal(body.error, "not_found");
  assert.ok(!JSON.stringify(body).includes("really-not-here"));
});
