/**
 * Phase 3 — admin ticket management and visibility isolation.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-admintickets-"));
process.env.DB_PATH = path.join(tmpDir, "tickets.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ADMIN_OWNER_EMAIL = "owner@example.test";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const { createFeedback, lookupFeedback } = await import("../src/services/support.js");
const { issueEmailProofToken } = await import("../src/utils/token.js");

const app = createApp();
let server;
let baseUrl;
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function makeSession(email, role) {
  let admin = adminRepo.findAdminByEmail(email);
  if (!admin) {
    const id = adminRepo.insertAdminByEmail({
      email,
      role,
      passwordHash: `random$${'b'.repeat(64)}`,
    });
    admin = adminRepo.findAdminById(id);
  }
  const token = crypto.randomBytes(24).toString("base64url");
  const csrf = crypto.randomBytes(24).toString("base64url");
  const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
  adminRepo.insertSession({
    id: sha256(token),
    adminId: admin.id,
    expiresAt: future,
    maxExpiresAt: future,
    csrfHash: sha256(csrf),
  });
  return { cookie: `nexora_admin=${token}`, csrf, admin };
}

let session;
let reference;
let accessToken;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  session = makeSession("agent@example.test", "admin");

  const created = createFeedback({
    type: "bug",
    title: "Admin console smoke test",
    description: "A detailed description that is long enough for validation.",
    email: "visitor@example.test",
    emailProofToken: issueEmailProofToken("visitor@example.test"),
  });
  reference = created.reference;
  accessToken = created.accessToken;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function request(pathname, { method = "GET", body, csrf = true } = {}) {
  const headers = { Cookie: session.cookie };
  if (body) headers["Content-Type"] = "application/json";
  if (csrf && method !== "GET") headers["X-CSRF-Token"] = session.csrf;
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
}

test("an admin can list and filter tickets", async () => {
  const res = await request("/api/admin/console/tickets?status=new&type=bug&search=console");
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.total, 1);
  assert.equal(body.tickets[0].reference, reference);
  assert.equal(body.tickets[0].isAnonymous, false);
});

test("date filters and unknown values are handled safely", async () => {
  const future = await request("/api/admin/console/tickets?from=2099-01-01");
  assert.equal((await future.json()).total, 0);
  const invalid = await request("/api/admin/console/tickets?status=drop%20table");
  assert.equal((await invalid.json()).total, 1);
});

test("detail includes internal notes and marks the ticket read", async () => {
  const ticketRow = getDb().prepare("SELECT id FROM feedback WHERE reference = ?").get(reference);
  getDb()
    .prepare(
      `INSERT INTO feedback_replies (feedback_id, author_kind, admin_id, visibility, body)
       VALUES (?, 'admin', ?, 'internal', 'Internal only note')`
    )
    .run(ticketRow.id, session.admin.id);

  const res = await request(`/api/admin/console/tickets/${reference}`);
  assert.equal(res.status, 200);
  const detail = (await res.json()).ticket;
  assert.ok(detail.thread.some((entry) => entry.body === "Internal only note"));
  assert.equal(getDb().prepare("SELECT admin_unread FROM feedback WHERE id = ?").get(ticketRow.id).admin_unread, 0);
});

test("a public reply moves the ticket to waiting and is visible to the visitor", async () => {
  const res = await request(`/api/admin/console/tickets/${reference}/reply`, {
    method: "POST",
    body: { body: "We are looking into this now.", visibility: "public" },
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).status, "waiting");

  const visitor = lookupFeedback({ reference, accessToken });
  assert.ok(visitor.thread.some((entry) => entry.body === "We are looking into this now."));
  assert.ok(!visitor.thread.some((entry) => entry.body === "Internal only note"));
});

test("an internal note is stored but never reaches the visitor", async () => {
  const res = await request(`/api/admin/console/tickets/${reference}/reply`, {
    method: "POST",
    body: { body: "Suspected duplicate account.", visibility: "internal" },
  });
  assert.equal(res.status, 200);
  const visitor = lookupFeedback({ reference, accessToken });
  assert.ok(!visitor.thread.some((entry) => entry.body === "Suspected duplicate account."));
});

test("writes require a CSRF token", async () => {
  const res = await request(`/api/admin/console/tickets/${reference}/reply`, {
    method: "POST",
    body: { body: "No CSRF token here", visibility: "public" },
    csrf: false,
  });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "csrf_failed");
});

test("status transitions are enforced", async () => {
  const bad = await request(`/api/admin/console/tickets/${reference}/status`, {
    method: "PATCH",
    body: { status: "new" },
  });
  assert.equal(bad.status, 409);
  assert.equal((await bad.json()).error, "invalid_transition");

  const good = await request(`/api/admin/console/tickets/${reference}/status`, {
    method: "PATCH",
    body: { status: "closed", note: "Fixed" },
  });
  assert.equal(good.status, 200);
  assert.equal((await good.json()).status, "closed");
});

test("a closed ticket cannot receive a public reply until reopened", async () => {
  const blocked = await request(`/api/admin/console/tickets/${reference}/reply`, {
    method: "POST",
    body: { body: "Any update?", visibility: "public" },
  });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error, "ticket_closed");

  const internal = await request(`/api/admin/console/tickets/${reference}/reply`, {
    method: "POST",
    body: { body: "Closed after fix verification", visibility: "internal" },
  });
  assert.equal(internal.status, 200);

  const reopened = await request(`/api/admin/console/tickets/${reference}/reopen`, {
    method: "POST",
    body: {},
  });
  assert.equal(reopened.status, 200);
  assert.equal((await reopened.json()).status, "open");
});

test("privileged actions are recorded in the audit log", async () => {
  const rows = getDb()
    .prepare("SELECT action FROM admin_audit_log WHERE action IN ('ticket_reply','ticket_status','ticket_note','ticket_reopen') ORDER BY id")
    .all();
  const actions = rows.map((row) => row.action);
  assert.ok(actions.includes("ticket_reply"));
  assert.ok(actions.includes("ticket_status"));
  assert.ok(actions.includes("ticket_note"));
  assert.ok(actions.includes("ticket_reopen"));
  const text = JSON.stringify(getDb().prepare("SELECT detail FROM admin_audit_log").all());
  assert.ok(!text.includes("Internal only note"));
});
