/**
 * Feedback API tests — the visitor-facing surface.
 *
 * Covers the happy path plus every security property the phase promises:
 *   - the client cannot choose status, reference or token
 *   - enumeration by id or by bare reference is impossible
 *   - a wrong token is indistinguishable from a wrong reference
 *   - internal notes never appear in a visitor response
 *   - rate limiting, payload limits and injection-shaped input
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-feedback-"));
process.env.DB_PATH = path.join(tmpDir, "feedback.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ALLOWED_ORIGINS = "http://localhost:5173";
process.env.MIN_SUBMIT_SECONDS = "0";
process.env.MAX_FORM_AGE_SECONDS = "3600";
process.env.LOG_LEVEL = "error";
// Wide limits so functional tests are not throttled; limits get their own file.
process.env.FEEDBACK_RATE_LIMIT_PER_IP = "1000";
process.env.FEEDBACK_RATE_LIMIT_GLOBAL = "10000";
process.env.LOOKUP_RATE_LIMIT_PER_IP = "1000";
process.env.RATE_LIMIT_PER_IP = "1000";
process.env.RATE_LIMIT_GLOBAL = "10000";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const { issueFormToken, issueEmailProofToken } = await import(
  "../src/utils/token.js"
);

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

// --- helpers --------------------------------------------------------------

function token() {
  return issueFormToken(Date.now() - 5_000, "feedback");
}

function post(pathname, body) {
  return fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const validSubmission = {
  type: "bug",
  title: "Export button does nothing",
  description:
    "Clicking the export button on the reports page does nothing at all. Tested in Chrome and Firefox.",
  name: "Alex Chen",
  email: "alex@example.com",
  emailProofToken: issueEmailProofToken("alex@example.com"),
};

async function createTicket(overrides = {}) {
  const res = await post("/api/feedback", {
    ...validSubmission,
    ...overrides,
    formToken: token(),
  });
  const body = await res.json();
  return { res, body };
}

function countTickets() {
  return getDb().prepare("SELECT COUNT(*) AS n FROM feedback").get().n;
}

// --- metadata -------------------------------------------------------------

test("GET /api/feedback/types describes the form without leaking config", async () => {
  const res = await fetch(`${baseUrl}/api/feedback/types`);
  assert.equal(res.status, 200);

  const body = await res.json();
  assert.equal(body.types.length, 4);
  assert.deepEqual(
    body.types.map((t) => t.value),
    ["bug", "feature", "question", "other"]
  );
  assert.equal(body.limits.description.max, 5000);
  assert.ok(!JSON.stringify(body).includes("test-salt"));
});

// --- submission -----------------------------------------------------------

test("a valid submission creates a ticket and returns credentials once", async () => {
  const { res, body } = await createTicket();

  assert.equal(res.status, 201);
  assert.equal(body.ok, true);
  assert.match(body.reference, /^NX-[0-9A-HJKMNP-TV-Z]{8}$/);
  assert.equal(typeof body.accessToken, "string");
  assert.ok(body.accessToken.length >= 40);
  assert.equal(body.ticket.status, "new");
  assert.equal(body.ticket.type, "bug");
  assert.equal(body.ticket.isAnonymous, false);

  // The token is not recoverable from the database.
  const row = getDb()
    .prepare("SELECT * FROM feedback WHERE reference = ?")
    .get(body.reference);
  assert.notEqual(row.access_token_hash, body.accessToken);
  assert.equal(row.access_token_hash.length, 64);
  assert.ok(!JSON.stringify(row).includes(body.accessToken));
});

test("the opening message is stored as the first thread entry", async () => {
  const { body } = await createTicket({ title: "Thread check" });
  const row = getDb()
    .prepare("SELECT id FROM feedback WHERE reference = ?")
    .get(body.reference);

  const replies = getDb()
    .prepare("SELECT * FROM feedback_replies WHERE feedback_id = ?")
    .all(row.id);

  assert.equal(replies.length, 1);
  assert.equal(replies[0].author_kind, "visitor");
  assert.equal(replies[0].visibility, "public");
  assert.equal(replies[0].body, validSubmission.description);

  const events = getDb()
    .prepare("SELECT * FROM feedback_events WHERE feedback_id = ?")
    .all(row.id);
  assert.equal(events.length, 1);
  assert.equal(events[0].from_status, null);
  assert.equal(events[0].to_status, "new");
});

test("the client cannot set status, reference or token", async () => {
  const { body } = await createTicket({
    status: "closed",
    reference: "NX-HACKED01",
    accessToken: "chosen-by-attacker",
  });

  assert.equal(body.ticket.status, "new");
  assert.notEqual(body.reference, "NX-HACKED01");
  assert.notEqual(body.accessToken, "chosen-by-attacker");
});

test("two tickets never share a reference", async () => {
  const seen = new Set();
  for (let i = 0; i < 25; i += 1) {
    const { body } = await createTicket({ title: `Collision probe ${i}` });
    assert.ok(!seen.has(body.reference), `duplicate reference ${body.reference}`);
    seen.add(body.reference);
  }
});

test("anonymous submission is accepted and flagged", async () => {
  const { res, body } = await createTicket({ name: "", email: "" });
  assert.equal(res.status, 201);
  assert.equal(body.ticket.isAnonymous, true);
});

test("missing form token is rejected", async () => {
  const res = await post("/api/feedback", validSubmission);
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "invalid_submission");
});

test("a ticket with an email requires a proof token", async () => {
  const before = countTickets();
  const { emailProofToken: _proof, ...withoutProof } = validSubmission;
  void _proof;

  const res = await post("/api/feedback", { ...withoutProof, formToken: token() });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "email_verification_required");
  assert.equal(countTickets(), before);
});

test("a proof bound to another address is rejected", async () => {
  const before = countTickets();
  const res = await post("/api/feedback", {
    ...validSubmission,
    emailProofToken: issueEmailProofToken("someone-else@example.com"),
    formToken: token(),
  });

  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "email_verification_invalid");
  assert.equal(countTickets(), before);
});

test("an expired proof is rejected", async () => {
  const before = countTickets();
  const res = await post("/api/feedback", {
    ...validSubmission,
    // 20 minutes exceeds the 15-minute proof TTL.
    emailProofToken: issueEmailProofToken("alex@example.com", Date.now() - 20 * 60_000),
    formToken: token(),
  });

  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "email_verification_expired");
  assert.equal(countTickets(), before);
});

test("an anonymous ticket still works without a proof token", async () => {
  const { res, body } = await createTicket({ name: "", email: "", emailProofToken: "" });
  assert.equal(res.status, 201);
  assert.equal(body.ticket.isAnonymous, true);
});

test("a contact-form token cannot be replayed on the feedback endpoint", async () => {
  const contactToken = issueFormToken(Date.now() - 5_000, "contact");
  const res = await post("/api/feedback", {
    ...validSubmission,
    formToken: contactToken,
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "invalid_submission");
});

test("validation fails collect every bad field at once", async () => {
  const res = await post("/api/feedback", {
    type: "exploit",
    title: "ab",
    description: "short",
    email: "not-an-email",
    formToken: token(),
  });

  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "validation_failed");
  assert.ok(body.fields.type);
  assert.ok(body.fields.title);
  assert.ok(body.fields.description);
  assert.ok(body.fields.email);
});

test("an empty body is rejected without throwing", async () => {
  const before = countTickets();
  const res = await post("/api/feedback", { formToken: token() });
  assert.equal(res.status, 400);
  assert.equal(countTickets(), before);
});

test("oversized descriptions are rejected, not truncated", async () => {
  const before = countTickets();
  const res = await post("/api/feedback", {
    ...validSubmission,
    description: "d".repeat(5001),
    formToken: token(),
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.match(body.fields.description, /5000/);
  assert.equal(countTickets(), before);
});

test("honeypot submissions look successful but store nothing", async () => {
  const before = countTickets();
  const { res, body } = await createTicket({ website: "http://spam.example" });

  assert.equal(res.status, 201);
  assert.equal(body.ok, true);
  assert.equal(body.reference, undefined);
  assert.equal(countTickets(), before);
});

test("SQL-injection-shaped input is stored as literal text", async () => {
  const payload = "'; DROP TABLE feedback; --";
  const { res, body } = await createTicket({ title: payload });

  assert.equal(res.status, 201);

  const row = getDb()
    .prepare("SELECT title FROM feedback WHERE reference = ?")
    .get(body.reference);
  assert.equal(row.title, payload);

  // Table still exists.
  assert.ok(countTickets() > 0);
});

test("html in the description is stored verbatim (escaping is the UI's job)", async () => {
  const payload = "<img src=x onerror=alert(1)> check <script>alert(2)</script>";
  const { body } = await createTicket({ description: `${payload} and more text here.` });

  const row = getDb()
    .prepare("SELECT description FROM feedback WHERE reference = ?")
    .get(body.reference);
  assert.equal(row.description, `${payload} and more text here.`);
});

// --- lookup ---------------------------------------------------------------

test("correct credentials return the ticket and its public thread", async () => {
  const created = await createTicket({ title: "Lookup me" });

  const res = await post("/api/feedback/lookup", {
    reference: created.body.reference,
    accessToken: created.body.accessToken,
  });

  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ticket.reference, created.body.reference);
  assert.equal(body.ticket.title, "Lookup me");
  assert.equal(body.ticket.status, "new");
  assert.ok(body.ticket.thread.length >= 1);
  assert.equal(body.ticket.thread[0].author, "visitor");
  // No internal affairs in a visitor payload.
  assert.ok(!JSON.stringify(body).includes("access_token_hash"));
  assert.ok(!JSON.stringify(body).includes("ip_hash"));
  assert.ok(!JSON.stringify(body).includes("contact_email"));
});

test("reference lookup tolerates case and spacing", async () => {
  const created = await createTicket({ title: "Normalise me" });
  const messy = created.body.reference.toLowerCase().replace("-", " ");

  const res = await post("/api/feedback/lookup", {
    reference: messy,
    accessToken: created.body.accessToken,
  });
  assert.equal(res.status, 200);
});

test("a wrong token answers the same 404 as an unknown reference", async () => {
  const created = await createTicket({ title: "Token probe" });

  const wrongToken = await post("/api/feedback/lookup", {
    reference: created.body.reference,
    accessToken: "A".repeat(43),
  });
  const wrongRef = await post("/api/feedback/lookup", {
    reference: "NX-ZZZZZZZZ",
    accessToken: created.body.accessToken,
  });

  assert.equal(wrongToken.status, 404);
  assert.equal(wrongRef.status, 404);
  assert.deepEqual(await wrongToken.json(), await wrongRef.json());
});

test("a ticket cannot be reached by its numeric id", async () => {
  const created = await createTicket({ title: "No id lookup" });
  const row = getDb()
    .prepare("SELECT id FROM feedback WHERE reference = ?")
    .get(created.body.reference);

  const res = await post("/api/feedback/lookup", {
    reference: String(row.id),
    accessToken: created.body.accessToken,
  });
  assert.equal(res.status, 404);
});

test("a bare reference without a token reveals nothing", async () => {
  const created = await createTicket({ title: "Ref only" });

  for (const accessToken of ["", null, undefined, "short"]) {
    const res = await post("/api/feedback/lookup", {
      reference: created.body.reference,
      accessToken,
    });
    assert.equal(res.status, 404, String(accessToken));
  }
});

test("internal notes are never returned to a visitor", async () => {
  const created = await createTicket({ title: "Note isolation" });
  const row = getDb()
    .prepare("SELECT id FROM feedback WHERE reference = ?")
    .get(created.body.reference);

  // Simulate an admin-created note directly in the database.
  const adminId = getDb()
    .prepare(
      `INSERT INTO administrators (username, password_hash) VALUES ('note-admin', 'x')`
    )
    .run().lastInsertRowid;

  getDb()
    .prepare(
      `INSERT INTO feedback_replies (feedback_id, author_kind, admin_id, visibility, body)
       VALUES (?, 'admin', ?, 'internal', 'INTERNAL ONLY: suspected spam, do not reply')`
    )
    .run(row.id, adminId);

  getDb()
    .prepare(
      `INSERT INTO feedback_replies (feedback_id, author_kind, admin_id, visibility, body)
       VALUES (?, 'admin', ?, 'public', 'Thanks for the report, we are looking into it.')`
    )
    .run(row.id, adminId);

  const res = await post("/api/feedback/lookup", {
    reference: created.body.reference,
    accessToken: created.body.accessToken,
  });

  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.ok(!raw.includes("INTERNAL ONLY"), "internal note leaked to the visitor");
  assert.ok(raw.includes("we are looking into it"));

  const body = JSON.parse(raw);
  const authors = body.ticket.thread.map((entry) => entry.body);
  assert.equal(authors.filter((b) => b.startsWith("INTERNAL")).length, 0);
});

// --- reply ----------------------------------------------------------------

test("a visitor reply is appended and reopens a resolved ticket", async () => {
  const created = await createTicket({ title: "Reply flow" });
  const row = getDb()
    .prepare("SELECT id FROM feedback WHERE reference = ?")
    .get(created.body.reference);

  getDb()
    .prepare("UPDATE feedback SET status = 'resolved' WHERE id = ?")
    .run(row.id);

  const res = await post("/api/feedback/reply", {
    reference: created.body.reference,
    accessToken: created.body.accessToken,
    body: "This is still happening after the update.",
  });

  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.status, "open");
  assert.equal(body.reply.author, "visitor");

  const after = getDb()
    .prepare("SELECT status, admin_unread FROM feedback WHERE id = ?")
    .get(row.id);
  assert.equal(after.status, "open");
  assert.equal(after.admin_unread, 1);

  const events = getDb()
    .prepare("SELECT * FROM feedback_events WHERE feedback_id = ? ORDER BY id")
    .all(row.id);
  assert.equal(events.at(-1).from_status, "resolved");
  assert.equal(events.at(-1).to_status, "open");
  assert.equal(events.at(-1).actor_kind, "visitor");
});

test("a reply with wrong credentials is rejected and writes nothing", async () => {
  const created = await createTicket({ title: "Reply guard" });
  const row = getDb()
    .prepare("SELECT id FROM feedback WHERE reference = ?")
    .get(created.body.reference);

  const before = getDb()
    .prepare("SELECT COUNT(*) AS n FROM feedback_replies WHERE feedback_id = ?")
    .get(row.id).n;

  const res = await post("/api/feedback/reply", {
    reference: created.body.reference,
    accessToken: "B".repeat(43),
    body: "sneaky",
  });

  assert.equal(res.status, 404);

  const after = getDb()
    .prepare("SELECT COUNT(*) AS n FROM feedback_replies WHERE feedback_id = ?")
    .get(row.id).n;
  assert.equal(after, before);
});

test("an empty reply body is rejected", async () => {
  const created = await createTicket({ title: "Empty reply" });

  const res = await post("/api/feedback/reply", {
    reference: created.body.reference,
    accessToken: created.body.accessToken,
    body: "   ",
  });

  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "validation_failed");
  assert.ok(body.fields.body);
});

test("a reply to a closed ticket reopens it", async () => {
  const created = await createTicket({ title: "Closed ticket" });
  const row = getDb()
    .prepare("SELECT id FROM feedback WHERE reference = ?")
    .get(created.body.reference);

  getDb()
    .prepare(
      "UPDATE feedback SET status = 'closed', closed_at = datetime('now') WHERE id = ?"
    )
    .run(row.id);

  const res = await post("/api/feedback/reply", {
    reference: created.body.reference,
    accessToken: created.body.accessToken,
    body: "One more thing about this.",
  });

  assert.equal(res.status, 201);
  const after = getDb()
    .prepare("SELECT status, closed_at FROM feedback WHERE id = ?")
    .get(row.id);
  assert.equal(after.status, "open");
  assert.equal(after.closed_at, null);
});

// --- audit hygiene --------------------------------------------------------

test("no raw IP address is stored anywhere for a ticket", async () => {
  const created = await createTicket({ title: "Privacy check" });
  const row = getDb()
    .prepare("SELECT * FROM feedback WHERE reference = ?")
    .get(created.body.reference);

  assert.equal(row.ip_hash.length, 64);
  assert.ok(!row.ip_hash.includes("127.0.0.1"));
});

test("responses carry no-store and security headers", async () => {
  const res = await post("/api/feedback/lookup", {
    reference: "NX-NOTFOUND",
    accessToken: "C".repeat(43),
  });
  assert.match(res.headers.get("cache-control") || "", /no-store/);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff");
});
