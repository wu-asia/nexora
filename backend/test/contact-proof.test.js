/**
 * Server-side enforcement of the email proof on POST /api/contact.
 *
 * Every case here exercises the real Express route against a throwaway
 * SQLite database. Frontend state is deliberately ignored: these tests only
 * pass when the backend itself accepts or rejects the proof.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-proof-"));
process.env.DB_PATH = path.join(tmpDir, "test.db");
process.env.IP_SALT = "proof-test-salt-long-enough";
process.env.FORM_SECRET = "proof-test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ALLOWED_ORIGINS = "http://localhost:5173";
process.env.MIN_SUBMIT_SECONDS = "0";
process.env.MAX_FORM_AGE_SECONDS = "3600";
process.env.RATE_LIMIT_PER_IP = "1000";
process.env.RATE_LIMIT_GLOBAL = "10000";
process.env.EMAIL_PROOF_TTL_SECONDS = "900";
process.env.LOG_LEVEL = "error";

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

function post(body) {
  return fetch(`${baseUrl}/api/contact`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function countRows() {
  return getDb().prepare("SELECT COUNT(*) AS n FROM contact_messages").get().n;
}

function tamper(token) {
  const last = token.slice(-1);
  return `${token.slice(0, -1)}${last === "a" ? "b" : "a"}`;
}

// --- missing / malformed --------------------------------------------------

test("a missing proof token is rejected and nothing is stored", async () => {
  const before = countRows();
  const body = validBody();
  delete body.emailProofToken;

  const res = await post(body);
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.equal(json.error, "email_verification_required");
  assert.equal(countRows(), before);
});

test("an empty proof token is rejected", async () => {
  const res = await post(validBody({ emailProofToken: "" }));
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.equal(json.error, "email_verification_required");
});

test("a malformed proof token is rejected", async () => {
  const before = countRows();
  const res = await post(validBody({ emailProofToken: "not-a-token" }));
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.equal(json.error, "email_verification_invalid");
  assert.equal(countRows(), before);
});

test("a proof token with a bad signature is rejected", async () => {
  const token = tamper(issueEmailProofToken("jane@example.com"));
  const res = await post(validBody({ emailProofToken: token, emailVerified: true }));
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.equal(json.error, "email_verification_invalid");
  assert.ok(!JSON.stringify(json).includes(token), "token must not be echoed");
});

// --- binding / lifetime ---------------------------------------------------

test("a proof issued for another address is rejected", async () => {
  const before = countRows();
  const token = issueEmailProofToken("someone@gmail.com");
  const res = await post(validBody({ emailProofToken: token }));
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.equal(json.error, "email_verification_invalid");
  assert.equal(countRows(), before);
});

test("an expired proof is rejected with its own error code", async () => {
  const token = issueEmailProofToken("jane@example.com", Date.now() - 1_000_000);
  const res = await post(validBody({ emailProofToken: token }));
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.equal(json.error, "email_verification_expired");
});

test("an upper-case address matches the normalised proof", async () => {
  const before = countRows();
  const res = await post(validBody({ email: "JANE@EXAMPLE.COM" }));
  assert.equal(res.status, 201);
  assert.equal(countRows(), before + 1);
  const row = getDb()
    .prepare("SELECT email FROM contact_messages ORDER BY id DESC LIMIT 1")
    .get();
  assert.equal(row.email, "jane@example.com");
});

test("changing the address after verification forces a new proof", async () => {
  const before = countRows();
  const token = issueEmailProofToken("old@example.com");
  const res = await post(
    validBody({ email: "new@example.com", emailProofToken: token })
  );
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.equal(json.error, "email_verification_invalid");
  assert.equal(countRows(), before);
});

// --- client claims are worthless ------------------------------------------

test("emailVerified=true from the client never replaces a proof", async () => {
  const before = countRows();
  const body = validBody({ emailVerified: true });
  delete body.emailProofToken;

  const res = await post(body);
  const json = await res.json();
  assert.equal(res.status, 400);
  assert.equal(json.error, "email_verification_required");
  assert.equal(countRows(), before);
});

// --- current one-time-use status ------------------------------------------

test(
  "documented limitation: the stateless proof is currently replayable within its TTL",
  async () => {
    // The verification CODE is single-use, but the issued proof is a stateless
    // HMAC token with no stored consumption record. Rejecting a replay would
    // require a new table and a compatibility decision, so this test records
    // the present server behaviour instead of pretending one-time use exists.
    const before = countRows();
    const body = validBody();

    const first = await post(body);
    const second = await post(body);

    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    assert.equal(countRows(), before + 2);
  }
);

// --- happy path -----------------------------------------------------------

test("a valid proof allows a normal contact submission", async () => {
  const before = countRows();
  const res = await post(validBody());
  const json = await res.json();
  assert.equal(res.status, 201);
  assert.equal(json.ok, true);
  assert.equal(typeof json.id, "number");
  assert.equal(countRows(), before + 1);

  const row = getDb()
    .prepare("SELECT * FROM contact_messages WHERE id = ?")
    .get(json.id);
  assert.equal(row.email, "jane@example.com");
  assert.equal(row.message.length > 10, true);
});

test("the proof is never echoed or written to logs", async () => {
  const token = issueEmailProofToken("jane@example.com");
  const original = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args.map(String).join(" "));
  try {
    const res = await post(validBody({ emailProofToken: tamper(token) }));
    const json = await res.json();
    assert.equal(res.status, 400);
    assert.ok(!JSON.stringify(json).includes(token));
  } finally {
    console.error = original;
  }
  assert.ok(!logs.join("\n").includes(token));
});
