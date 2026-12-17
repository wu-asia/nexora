/**
 * G8 — unified guest Contact + registered-user Tickets.
 *
 * Boots the real Express app against a throwaway SQLite database. Guest
 * Contact submissions use the existing ticket API (/api/feedback) and the
 * registered-user flow uses the cookie-backed account session. The admin
 * console must see both in the same list while preserving the guest vs
 * registered distinction.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unified-"));
process.env.DB_PATH = path.join(tmpDir, "unified.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ADMIN_OWNER_EMAIL = "owner@example.test";
process.env.RESEND_API_KEY = "re_test_key_not_a_real_secret";
process.env.RESEND_FROM_EMAIL = "Nexora <no-reply@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";
process.env.LOG_LEVEL = "error";
process.env.MIN_SUBMIT_SECONDS = "0";
process.env.MAX_FORM_AGE_SECONDS = "3600";
process.env.FEEDBACK_RATE_LIMIT_PER_IP = "1000";
process.env.FEEDBACK_RATE_LIMIT_GLOBAL = "10000";
process.env.USER_CODE_SEND_RATE_LIMIT_PER_IP = "1000";
process.env.USER_CODE_VERIFY_RATE_LIMIT_PER_IP = "1000";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_IP = "1000";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_EMAIL = "1000";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const { issueFormToken, issueEmailProofToken } = await import("../src/utils/token.js");

const app = createApp();
let server;
let baseUrl;
const sent = [];

const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith("https://resend.test/")) {
    return originalFetch(url, options);
  }
  let body = {};
  try {
    body = JSON.parse(options.body);
  } catch {
    body = {};
  }
  sent.push(body);
  return new Response(JSON.stringify({ id: "test-message-id" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function makeAdminSession(email, role) {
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

let adminSession;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  adminSession = makeAdminSession("agent@example.test", "admin");
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function request(method, pathname, { body, cookie, csrf, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined) finalHeaders["Content-Type"] = "application/json";
  if (cookie) finalHeaders.Cookie = cookie;
  if (csrf) finalHeaders["X-CSRF-Token"] = csrf;
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const post = (p, body, opts = {}) => request("POST", p, { ...opts, body });
const get = (p, opts = {}) => request("GET", p, opts);

function cookieFrom(res) {
  const raw = res.headers.get("set-cookie");
  if (!raw) return "";
  const pair = raw.split(";")[0];
  return pair.startsWith("nexora_user=") ? pair : "";
}

function lastCodeFor(email) {
  for (let i = sent.length - 1; i >= 0; i -= 1) {
    const entry = sent[i];
    if (Array.isArray(entry.to) && entry.to.includes(email)) {
      const match = /code is: (\d{6})/.exec(entry.text || "");
      if (match) return match[1];
    }
  }
  return null;
}

const PASSWORD = "CorrectHorse42!";

async function createVerifiedUser(label) {
  const email = `nexora.${label}@gmail.com`;
  let res = await post("/api/auth/register", {
    email,
    password: PASSWORD,
    displayName: "Test Person",
  });
  assert.equal(res.status, 201);
  const code = lastCodeFor(email);
  assert.ok(code, "registration email should contain a code");

  res = await post("/api/auth/verify-email", { email, code });
  assert.equal(res.status, 200);

  res = await post("/api/auth/login", { email, password: PASSWORD });
  assert.equal(res.status, 200);
  const body = await res.json();
  return { email, id: body.user.id, cookie: cookieFrom(res), csrf: body.csrfToken, user: body.user };
}

const GUEST_EMAIL = "guest.contact@gmail.com";
const GUEST_TITLE = "Guest contact ticket";
const GUEST_DESCRIPTION = "I need help understanding how the contact ticket flow works.";
let guestReference;
let guestAccessToken;
let registeredReference;
let registeredId;
let registeredEmail;
let registeredCookie;
let registeredCsrf;

test("guest contact submission creates a unified ticket with reference and lookup", async () => {
  const submission = {
    type: "question",
    title: GUEST_TITLE,
    description: GUEST_DESCRIPTION,
    name: "Guest Visitor",
    email: GUEST_EMAIL,
    website: "",
    emailProofToken: issueEmailProofToken(GUEST_EMAIL),
    formToken: issueFormToken(Date.now() - 10_000, "feedback"),
  };

  const res = await post("/api/feedback", submission);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.match(body.reference, /^NX-[A-Z0-9]{8}$/);
  assert.equal(typeof body.accessToken, "string");
  assert.ok(body.accessToken.length >= 20);
  guestReference = body.reference;
  guestAccessToken = body.accessToken;

  const row = getDb()
    .prepare("SELECT * FROM feedback WHERE reference = ?")
    .get(guestReference);
  assert.ok(row, "guest submission must be stored as a feedback ticket");
  assert.equal(row.user_id, null);
  assert.equal(row.contact_email, GUEST_EMAIL);
  assert.equal(row.submitter_name, "Guest Visitor");
  assert.equal(row.title, GUEST_TITLE);
  assert.equal(row.description, GUEST_DESCRIPTION);

  // Existing guest lookup keeps working with the reference + access code.
  const lookup = await post("/api/feedback/lookup", {
    reference: guestReference,
    accessToken: guestAccessToken,
  });
  assert.equal(lookup.status, 200);
  const ticket = (await lookup.json()).ticket;
  assert.equal(ticket.reference, guestReference);
  assert.equal(ticket.title, GUEST_TITLE);
  assert.equal(ticket.description, GUEST_DESCRIPTION);

  // Guest contact goes to the unified ticket table, not contact_messages.
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM contact_messages").get().n, 0);
});

test("a guest email submission without a proof token is rejected", async () => {
  const res = await post("/api/feedback", {
    type: "question",
    title: "No proof ticket",
    description: "This submission is missing its email proof and must fail.",
    name: "Guest",
    email: "no-proof@gmail.com",
    formToken: issueFormToken(Date.now() - 10_000, "feedback"),
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "email_verification_required");
});

test("a signed-in user creates a ticket owned by the session identity", async () => {
  const ada = await createVerifiedUser("ada");
  registeredId = ada.id;
  registeredEmail = ada.email;
  registeredCookie = ada.cookie;
  registeredCsrf = ada.csrf;

  const res = await post(
    "/api/user/tickets",
    {
      type: "bug",
      title: "Signed-in ticket",
      description: "The account ticket is created from the verified session identity.",
      name: "Ada",
      // Client-supplied identity fields must never win over the session.
      email: "attacker@evil.test",
      userId: 999999,
    },
    { cookie: ada.cookie, csrf: ada.csrf }
  );
  assert.equal(res.status, 201);
  const body = await res.json();
  registeredReference = body.reference;
  assert.match(registeredReference, /^NX-[A-Z0-9]{8}$/);

  const row = getDb()
    .prepare("SELECT * FROM feedback WHERE reference = ?")
    .get(registeredReference);
  assert.equal(row.user_id, ada.id);
  assert.equal(row.contact_email, ada.email);
  assert.notEqual(row.contact_email, "attacker@evil.test");
  assert.ok(row.claimed_at);
});

test("unauthenticated and ordinary users cannot use account ticket routes", async () => {
  const anonymous = await post("/api/user/tickets", {
    type: "bug",
    title: "No session ticket",
    description: "This request has no session cookie and must be rejected.",
  });
  assert.equal(anonymous.status, 401);

  const ada = await createVerifiedUser("bob-target");
  // A different user with a valid session still cannot read the first user's ticket.
  const read = await get(`/api/user/tickets/${registeredReference}`, {
    cookie: ada.cookie,
  });
  assert.equal(read.status, 404);

  // Nor does another user's ticket list include it.
  const list = await get("/api/user/tickets", { cookie: ada.cookie });
  assert.equal(list.status, 200);
  const listed = (await list.json()).tickets;
  assert.equal(listed.some((ticket) => ticket.reference === registeredReference), false);

  // Ordinary user cookies cannot reach the administrator console.
  const admin = await get("/api/admin/console/tickets", { cookie: ada.cookie });
  assert.equal(admin.status, 401);
});

test("admin console lists guest and registered tickets in one system with full details", async () => {
  const res = await get("/api/admin/console/tickets?limit=20", {
    cookie: adminSession.cookie,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  // The admin web client requires `ok: true` on every console response.
  assert.equal(body.ok, true);

  const guestRow = body.tickets.find((ticket) => ticket.reference === guestReference);
  const userRow = body.tickets.find((ticket) => ticket.reference === registeredReference);
  assert.ok(guestRow, "guest ticket must appear in the admin ticket list");
  assert.ok(userRow, "registered-user ticket must appear in the admin ticket list");

  assert.equal(guestRow.isRegisteredUser, false);
  assert.equal(guestRow.userId, null);
  assert.equal(guestRow.isAnonymous, false);
  assert.equal(guestRow.contact_email, GUEST_EMAIL);
  assert.equal(guestRow.userDisplayName, null);

  assert.equal(userRow.isRegisteredUser, true);
  assert.equal(userRow.userId, registeredId);
  assert.equal(userRow.contact_email, registeredEmail);
  assert.equal(userRow.userDisplayName, "Test Person");

  const guestDetail = await get(`/api/admin/console/tickets/${guestReference}`, {
    cookie: adminSession.cookie,
  });
  assert.equal(guestDetail.status, 200);
  const guestTicket = (await guestDetail.json()).ticket;
  assert.equal(guestTicket.title, GUEST_TITLE);
  assert.equal(guestTicket.description, GUEST_DESCRIPTION);
  assert.equal(guestTicket.contactEmail, GUEST_EMAIL);
  assert.equal(guestTicket.submitterName, "Guest Visitor");
  assert.equal(guestTicket.isRegisteredUser, false);
  assert.equal(guestTicket.userId, null);

  const userDetail = await get(`/api/admin/console/tickets/${registeredReference}`, {
    cookie: adminSession.cookie,
  });
  assert.equal(userDetail.status, 200);
  const userTicket = (await userDetail.json()).ticket;
  assert.equal(userTicket.contactEmail, registeredEmail);
  assert.equal(userTicket.isRegisteredUser, true);
  assert.equal(userTicket.userId, registeredId);
  assert.equal(userTicket.userDisplayName, "Test Person");
  assert.equal(userTicket.submitterName, "Ada");
  assert.ok(userTicket.createdAt);
  assert.ok(userTicket.updatedAt);
  assert.ok(!JSON.stringify(userTicket).includes("access_token_hash"));
  assert.ok(!JSON.stringify(userTicket).includes("password_hash"));

  // No duplicate ticket records were introduced by the unified flow.
  const count = getDb()
    .prepare("SELECT COUNT(*) AS n FROM feedback WHERE reference IN (?, ?)")
    .get(guestReference, registeredReference).n;
  assert.equal(count, 2);
});

test("admin ticket APIs reject unauthenticated callers", async () => {
  const list = await get("/api/admin/console/tickets");
  assert.equal(list.status, 401);

  const detail = await get(`/api/admin/console/tickets/${registeredReference}`);
  assert.equal(detail.status, 401);

  const reply = await post(`/api/admin/console/tickets/${registeredReference}/reply`, {
    body: "Unauthenticated reply attempt",
    visibility: "public",
  });
  assert.equal(reply.status, 401);
});

test("an admin can reply to a registered-user ticket and the customer sees it", async () => {
  const reply = await post(
    `/api/admin/console/tickets/${registeredReference}/reply`,
    { body: "We are checking this from the admin console.", visibility: "public" },
    { cookie: adminSession.cookie, csrf: adminSession.csrf }
  );
  assert.equal(reply.status, 200);
  const replyBody = await reply.json();
  assert.equal(replyBody.ok, true);
  assert.equal(replyBody.status, "waiting");

  const adminDetail = await get(`/api/admin/console/tickets/${registeredReference}`, {
    cookie: adminSession.cookie,
  });
  assert.equal(adminDetail.status, 200);
  const adminTicket = (await adminDetail.json()).ticket;
  assert.equal(adminTicket.isRegisteredUser, true);
  assert.equal(adminTicket.contactEmail, registeredEmail);
  assert.equal(adminTicket.userDisplayName, "Test Person");
  assert.ok(
    adminTicket.thread.some(
      (entry) =>
        entry.author === "admin" &&
        entry.visibility === "public" &&
        entry.body === "We are checking this from the admin console."
    )
  );

  // The owning customer sees the administrator reply in their own ticket.
  const customerView = await get(`/api/user/tickets/${registeredReference}`, {
    cookie: registeredCookie,
  });
  assert.equal(customerView.status, 200);
  const customerTicket = (await customerView.json()).ticket;
  assert.equal(customerTicket.status, "waiting");
  assert.ok(
    customerTicket.thread.some(
      (entry) =>
        entry.author === "admin" &&
        entry.body === "We are checking this from the admin console."
    )
  );

  // The session CSRF token is still enforced for the admin reply route.
  const noCsrf = await post(
    `/api/admin/console/tickets/${registeredReference}/reply`,
    { body: "Missing CSRF", visibility: "public" },
    { cookie: adminSession.cookie }
  );
  assert.equal(noCsrf.status, 403);
});

test("signing out ends access to the account Tickets routes", async () => {
  const ada = await createVerifiedUser("signout");
  const login = await post("/api/auth/login", {
    email: ada.email,
    password: PASSWORD,
  });
  assert.equal(login.status, 200);
  const loginBody = await login.json();
  const cookie = cookieFrom(login);

  const out = await post(
    "/api/auth/logout",
    {},
    { cookie, csrf: loginBody.csrfToken }
  );
  assert.equal(out.status, 200);

  const after = await get("/api/user/tickets", { cookie });
  assert.equal(after.status, 401);
});
