/**
 * Registered user accounts — integration tests.
 *
 * Boots the real Express app against a throwaway SQLite database. All mail is
 * stubbed by intercepting the configured Resend base URL; nothing leaves the
 * process and no real address is contacted.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-users-"));
process.env.DB_PATH = path.join(tmpDir, "users.db");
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
// Keep IP ceilings out of the way; the per-address cooldown/quota below is
// exercised directly by moving the ledger rows' timestamps.
process.env.USER_CODE_SEND_RATE_LIMIT_PER_IP = "1000";
process.env.USER_CODE_VERIFY_RATE_LIMIT_PER_IP = "1000";
process.env.USER_CODE_DAILY_LIMIT = "2";
process.env.USER_CODE_RESEND_COOLDOWN_SECONDS = "30";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_IP = "1000";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_EMAIL = "1000";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb, LATEST_VERSION } = await import("../src/database/index.js");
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

test.before(async () => {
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

// --- helpers ---------------------------------------------------------------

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
const patch = (p, body, opts = {}) => request("PATCH", p, { ...opts, body });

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

function sentCountTo(email) {
  return sent.filter((entry) => Array.isArray(entry.to) && entry.to.includes(email)).length;
}

let emailCounter = 0;
function freshEmail(label = "user") {
  emailCounter += 1;
  return `nexora.${label}.${emailCounter}@gmail.com`;
}

const PASSWORD = "CorrectHorse42!";

/** Registers, verifies, signs in; returns { email, cookie, csrf, user }. */
async function createVerifiedUser(label = "user") {
  const email = freshEmail(label);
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
  return {
    email,
    id: body.user.id,
    cookie: cookieFrom(res),
    csrf: body.csrfToken,
    user: body.user,
  };
}

// --- tests -----------------------------------------------------------------

test("migrations 006 and 007 add the user tables, ownership columns and allowlist", () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 11);
  assert.equal(db.pragma("user_version", { simple: true }), 11);

  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => row.name);
  for (const name of [
    "users",
    "user_sessions",
    "user_email_codes",
    "user_email_send_log",
    "user_events",
    "email_domain_allowlist",
  ]) {
    assert.ok(tables.includes(name), `missing table ${name}`);
  }

  const feedbackColumns = db
    .pragma("table_info(feedback)")
    .map((col) => col.name);
  assert.ok(feedbackColumns.includes("user_id"));
  assert.ok(feedbackColumns.includes("claimed_at"));
});

test("registration validates email, provider whitelist and password", async () => {
  let res = await post("/api/auth/register", {
    email: "not-an-email",
    password: PASSWORD,
  });
  assert.equal(res.status, 400);
  let body = await res.json();
  assert.equal(body.error, "validation_failed");
  assert.ok(body.fields.email);

  res = await post("/api/auth/register", {
    email: "someone@not-on-the-list.example",
    password: PASSWORD,
  });
  assert.equal(res.status, 400);
  body = await res.json();
  assert.equal(body.error, "EMAIL_DOMAIN_NOT_SUPPORTED");

  res = await post("/api/auth/register", {
    email: freshEmail("weak"),
    password: "short",
  });
  assert.equal(res.status, 400);
  body = await res.json();
  assert.equal(body.error, "validation_failed");
  assert.ok(body.fields.password);
});

test("register, verify, login, persist session, logout and duplicate rejection", async () => {
  const email = freshEmail("flow");
  let res = await post("/api/auth/register", {
    email,
    password: PASSWORD,
    displayName: "Flow Tester",
  });
  assert.equal(res.status, 201);
  let body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.email, email);
  assert.ok(body.expiresInSeconds > 0);

  // Stored unverified, with a scrypt hash and no plaintext password.
  const row = getDb()
    .prepare("SELECT id, email, password_hash, email_verified_at FROM users WHERE email = ?")
    .get(email);
  assert.ok(row);
  assert.equal(row.email_verified_at, null);
  assert.match(row.password_hash, /^scrypt\$/);
  assert.ok(!row.password_hash.includes(PASSWORD));

  // Unverified login is rejected with the same generic error as wrong credentials.
  res = await post("/api/auth/login", { email, password: PASSWORD });
  assert.equal(res.status, 401);
  const unverifiedLogin = await res.json();
  assert.equal(unverifiedLogin.error, "invalid_credentials");

  const code = lastCodeFor(email);
  assert.ok(code);

  // Wrong code is rejected and counted.
  res = await post("/api/auth/verify-email", { email, code: "000000" === code ? "111111" : "000000" });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "invalid_code");

  // Correct code verifies the account.
  res = await post("/api/auth/verify-email", { email, code });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.verified, true);

  // Re-submitting the consumed code is refused.
  res = await post("/api/auth/verify-email", { email, code });
  assert.equal(res.status, 400);

  // Duplicate registration of a verified address is rejected with 409.
  res = await post("/api/auth/register", { email, password: PASSWORD });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "email_taken");

  // Login succeeds, sets an HttpOnly cookie and returns a CSRF token.
  res = await post("/api/auth/login", { email, password: PASSWORD });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie") || "";
  assert.match(setCookie, /nexora_user=/);
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Path=\/api/);
  body = await res.json();
  assert.equal(body.user.email, email);
  assert.equal(body.user.displayName, "Flow Tester");
  assert.ok(body.csrfToken);
  const loginCsrf = body.csrfToken;
  const cookie = cookieFrom(res);

  // The session survives a refresh (new request with the same cookie).
  res = await get("/api/auth/me", { cookie });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.user.email, email);
  assert.equal(body.user.emailVerified, true);

  // Unauthorized access without the cookie is rejected.
  res = await get("/api/user/profile");
  assert.equal(res.status, 401);

  // Logout requires CSRF; a missing token is refused and keeps the session.
  res = await post("/api/auth/logout", {}, { cookie });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "csrf_failed");
  assert.equal((await get("/api/auth/me", { cookie })).status, 200);

  // With the CSRF token the session is revoked (full assertions in next test).
  res = await post("/api/auth/logout", {}, { cookie, csrf: loginCsrf });
  assert.equal(res.status, 200);
  assert.equal((await get("/api/auth/me", { cookie })).status, 401);
});

test("logout revokes the session and clears the cookie", async () => {
  const email = freshEmail("logout");
  await post("/api/auth/register", { email, password: PASSWORD });
  const code = lastCodeFor(email);
  await post("/api/auth/verify-email", { email, code });
  let res = await post("/api/auth/login", { email, password: PASSWORD });
  const login = await res.json();
  const cookie = cookieFrom(res);

  res = await post("/api/auth/logout", {}, { cookie, csrf: login.csrfToken });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("set-cookie") || "", /Max-Age=0/);

  res = await get("/api/auth/me", { cookie });
  assert.equal(res.status, 401);
});

test("expired codes and the attempt budget are enforced", async () => {
  // --- expiry ---
  const expiryEmail = freshEmail("expiry");
  let res = await post("/api/auth/register", { email: expiryEmail, password: PASSWORD });
  assert.equal(res.status, 201);
  const expiryCode = lastCodeFor(expiryEmail);
  getDb()
    .prepare(
      "UPDATE user_email_codes SET expires_at = datetime('now', '-1 minute') WHERE email = ?"
    )
    .run(expiryEmail);
  res = await post("/api/auth/verify-email", { email: expiryEmail, code: expiryCode });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "code_expired");

  // --- attempts ---
  const attemptEmail = freshEmail("attempts");
  res = await post("/api/auth/register", { email: attemptEmail, password: PASSWORD });
  assert.equal(res.status, 201);
  const attemptCode = lastCodeFor(attemptEmail);
  const wrong = attemptCode === "000000" ? "111111" : "000000";
  for (let i = 0; i < 4; i += 1) {
    res = await post("/api/auth/verify-email", { email: attemptEmail, code: wrong });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "invalid_code");
  }
  res = await post("/api/auth/verify-email", { email: attemptEmail, code: wrong });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "code_invalidated");

  // The right code no longer works after the burn.
  res = await post("/api/auth/verify-email", { email: attemptEmail, code: attemptCode });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "code_invalidated");
});

test("resend cooldown and daily quota are enforced, unknown addresses look identical", async () => {
  const email = freshEmail("resend");
  let res = await post("/api/auth/register", { email, password: PASSWORD });
  assert.equal(res.status, 201);

  // Immediate resend is throttled by the cooldown.
  res = await post("/api/auth/resend-verification", { email });
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error, "rate_limited");

  // Move the ledger back so the cooldown has elapsed; resend succeeds.
  getDb()
    .prepare(
      "UPDATE user_email_send_log SET created_at = datetime('now', '-1 hour') WHERE email = ?"
    )
    .run(email);
  const before = sentCountTo(email);
  res = await post("/api/auth/resend-verification", { email });
  assert.equal(res.status, 200);
  assert.ok(sentCountTo(email) === before + 1);
  const newCode = lastCodeFor(email);
  assert.ok(newCode);

  // A fresh code invalidates the old one.
  const firstCode = getDb()
    .prepare(
      "SELECT COUNT(*) AS n FROM user_email_codes WHERE email = ? AND invalidated_at IS NOT NULL"
    )
    .get(email).n;
  assert.ok(firstCode >= 1);

  // Daily limit (2 in this test env) then blocks further sends.
  getDb()
    .prepare(
      "UPDATE user_email_send_log SET created_at = datetime('now', '-2 hours') WHERE email = ?"
    )
    .run(email);
  res = await post("/api/auth/resend-verification", { email });
  assert.equal(res.status, 429);
  const limited = await res.json();
  assert.equal(limited.error, "rate_limited");

  // Unknown but well-formed address: same generic success, no email sent.
  const unknown = freshEmail("unknown");
  const countBefore = sent.length;
  res = await post("/api/auth/resend-verification", { email: unknown });
  assert.equal(res.status, 200);
  const unknownBody = await res.json();
  assert.equal(unknownBody.ok, true);
  assert.equal(unknownBody.email, unknown);
  assert.equal(sent.length, countBefore);
});

test("login failures are uniform and suspended accounts are refused", async () => {
  const email = freshEmail("loginfail");
  await post("/api/auth/register", { email, password: PASSWORD });
  const code = lastCodeFor(email);
  await post("/api/auth/verify-email", { email, code });

  const unknown = await post("/api/auth/login", {
    email: freshEmail("ghost"),
    password: PASSWORD,
  });
  assert.equal(unknown.status, 401);
  const unknownBody = await unknown.json();

  const wrong = await post("/api/auth/login", { email, password: "WrongPassword1!" });
  assert.equal(wrong.status, 401);
  const wrongBody = await wrong.json();
  assert.equal(unknownBody.error, wrongBody.error);
  assert.equal(unknownBody.message, wrongBody.message);
  assert.equal(wrongBody.error, "invalid_credentials");

  // Suspend the account: even the correct password is refused.
  getDb().prepare("UPDATE users SET status = 'suspended' WHERE email = ?").run(email);
  const suspended = await post("/api/auth/login", { email, password: PASSWORD });
  assert.equal(suspended.status, 401);
  assert.equal((await suspended.json()).error, "invalid_credentials");
});

test("forgot-password is generic, reset is single-use and revokes sessions", async () => {
  // Unknown address: generic success, no mail.
  const unknown = freshEmail("forgot-unknown");
  let before = sent.length;
  let res = await post("/api/auth/forgot-password", { email: unknown });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
  assert.equal(sent.length, before);

  // Known verified address.
  const email = freshEmail("reset");
  await post("/api/auth/register", { email, password: PASSWORD });
  await post("/api/auth/verify-email", { email, code: lastCodeFor(email) });

  // Existing session that must be invalidated by the reset.
  res = await post("/api/auth/login", { email, password: PASSWORD });
  const oldSession = await res.json();
  const oldCookie = cookieFrom(res);
  assert.equal((await get("/api/auth/me", { cookie: oldCookie })).status, 200);

  res = await post("/api/auth/forgot-password", { email });
  assert.equal(res.status, 200);
  const resetCode = lastCodeFor(email);
  assert.ok(resetCode);

  // Wrong reset code rejected.
  res = await post("/api/auth/reset-password", {
    email,
    code: resetCode === "000000" ? "111111" : "000000",
    newPassword: "BrandNewPass99!",
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "invalid_code");

  // Correct code resets the password.
  res = await post("/api/auth/reset-password", {
    email,
    code: resetCode,
    newPassword: "BrandNewPass99!",
  });
  assert.equal(res.status, 200);

  // All prior sessions are revoked.
  res = await get("/api/auth/me", { cookie: oldCookie });
  assert.equal(res.status, 401);
  assert.equal((await get("/api/user/profile", { cookie: oldCookie })).status, 401);
  void oldSession;

  // The reset code cannot be reused.
  res = await post("/api/auth/reset-password", {
    email,
    code: resetCode,
    newPassword: "AnotherPass123!",
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "code_already_used");

  // Old password no longer works; the new one does.
  assert.equal(
    (await post("/api/auth/login", { email, password: PASSWORD })).status,
    401
  );
  res = await post("/api/auth/login", { email, password: "BrandNewPass99!" });
  assert.equal(res.status, 200);

  // Invalid new password is rejected before any change.
  res = await post("/api/auth/forgot-password", { email });
  const code2 = lastCodeFor(email);
  res = await post("/api/auth/reset-password", {
    email,
    code: code2,
    newPassword: "short",
  });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "validation_failed");
});

test("profile read/update enforces session, CSRF and validation", async () => {
  const user = await createVerifiedUser("profile");

  let res = await get("/api/user/profile", { cookie: user.cookie });
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.user.email, user.email);
  assert.equal(body.user.displayName, "Test Person");
  assert.equal(JSON.stringify(body).includes("password"), false);

  // Missing CSRF on PATCH.
  res = await patch("/api/user/profile", { displayName: "Updated Name" }, { cookie: user.cookie });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "csrf_failed");

  // Disallowed origin is rejected even with a valid CSRF token.
  res = await patch(
    "/api/user/profile",
    { displayName: "Updated Name" },
    { cookie: user.cookie, csrf: user.csrf, headers: { Origin: "https://evil.example" } }
  );
  assert.equal(res.status, 403);

  // Valid update.
  res = await patch(
    "/api/user/profile",
    { displayName: "Updated Name" },
    { cookie: user.cookie, csrf: user.csrf }
  );
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.user.displayName, "Updated Name");

  // Validation failure.
  res = await patch(
    "/api/user/profile",
    { displayName: "A" },
    { cookie: user.cookie, csrf: user.csrf }
  );
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "validation_failed");
});

test("personal tickets: create, list, read, reply and strict IDOR isolation", async () => {
  const alice = await createVerifiedUser("alice");
  const bob = await createVerifiedUser("bob");

  const ticketPayload = {
    type: "bug",
    title: "Cannot export my report",
    description:
      "When I click the export button on the reports page nothing is downloaded at all.",
  };

  // CSRF is required to create.
  let res = await post("/api/user/tickets", ticketPayload, { cookie: alice.cookie });
  assert.equal(res.status, 403);

  // Create: account email is authoritative even if the body tries another.
  res = await post(
    "/api/user/tickets",
    { ...ticketPayload, email: "victim@gmail.com", name: "" },
    { cookie: alice.cookie, csrf: alice.csrf }
  );
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.match(created.reference, /^NX-[A-Z0-9]{8}$/);
  assert.ok(created.accessToken);

  const stored = getDb()
    .prepare("SELECT id, user_id, contact_email, claimed_at FROM feedback WHERE reference = ?")
    .get(created.reference);
  assert.equal(stored.user_id, alice.id);
  assert.equal(stored.contact_email, alice.email);
  assert.ok(stored.claimed_at);

  // Alice's list contains it.
  res = await get("/api/user/tickets", { cookie: alice.cookie });
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.total, 1);
  assert.equal(body.tickets[0].reference, created.reference);

  // Alice can read by reference and by numeric id.
  res = await get(`/api/user/tickets/${created.reference}`, { cookie: alice.cookie });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.ticket.title, ticketPayload.title);
  assert.equal(body.ticket.thread.length, 1);

  res = await get(`/api/user/tickets/${stored.id}`, { cookie: alice.cookie });
  assert.equal(res.status, 200);

  // Alice replies; ticket stays readable.
  res = await post(
    `/api/user/tickets/${created.reference}/replies`,
    { body: "Adding that it happens in the latest Chrome as well." },
    { cookie: alice.cookie, csrf: alice.csrf }
  );
  assert.equal(res.status, 201);
  body = await res.json();
  assert.equal(body.reply.author, "visitor");

  // Bob sees nothing in his list and gets 404 on every alice route.
  res = await get("/api/user/tickets", { cookie: bob.cookie });
  assert.equal((await res.json()).total, 0);

  for (const path of [
    `/api/user/tickets/${created.reference}`,
    `/api/user/tickets/${stored.id}`,
  ]) {
    res = await get(path, { cookie: bob.cookie });
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error, "not_found");
  }

  res = await post(
    `/api/user/tickets/${created.reference}/replies`,
    { body: "Trying to inject a reply into someone else's ticket." },
    { cookie: bob.cookie, csrf: bob.csrf }
  );
  assert.equal(res.status, 404);

  // Bob's own ticket stores Bob's account email, not a spoofed one.
  res = await post(
    "/api/user/tickets",
    { ...ticketPayload, email: alice.email },
    { cookie: bob.cookie, csrf: bob.csrf }
  );
  assert.equal(res.status, 201);
  const bobTicket = await res.json();
  const bobStored = getDb()
    .prepare("SELECT user_id, contact_email FROM feedback WHERE reference = ?")
    .get(bobTicket.reference);
  assert.equal(bobStored.user_id, bob.id);
  assert.equal(bobStored.contact_email, bob.email);

  // Guest credential lookup still works for a user-owned ticket.
  res = await post("/api/feedback/lookup", {
    reference: created.reference,
    accessToken: created.accessToken,
  });
  assert.equal(res.status, 200);
  body = await res.json();
  assert.equal(body.ticket.reference, created.reference);
  assert.equal(body.ticket.userId, undefined, "internal ownership is not exposed to guests");
});

test("guest ticket flow and administrator identity remain unaffected", async () => {
  const formToken = issueFormToken(Date.now(), "feedback");
  const guestEmail = freshEmail("guest");
  const proof = issueEmailProofToken(guestEmail);

  let res = await post("/api/feedback", {
    type: "question",
    title: "Guest question about billing",
    description: "I would like to ask a question about an invoice I received today.",
    email: guestEmail,
    formToken,
    emailProofToken: proof,
  });
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.ok(created.reference);
  assert.ok(created.accessToken);

  // Guest lookup with the credential pair works.
  res = await post("/api/feedback/lookup", {
    reference: created.reference,
    accessToken: created.accessToken,
  });
  assert.equal(res.status, 200);

  // The guest ticket is not owned by any user account.
  const row = getDb()
    .prepare("SELECT user_id FROM feedback WHERE reference = ?")
    .get(created.reference);
  assert.equal(row.user_id, null);

  // Administrator login endpoints still reject unauthenticated access.
  res = await get("/api/admin/console/me");
  assert.equal(res.status, 401);

  // A user session cookie is not accepted as an administrator session.
  const user = await createVerifiedUser("notadmin");
  res = await get("/api/admin/console/me", { cookie: user.cookie });
  assert.equal(res.status, 401);
});

test("suspending an account invalidates its existing session immediately", async () => {
  const user = await createVerifiedUser("suspend");
  assert.equal((await get("/api/auth/me", { cookie: user.cookie })).status, 200);

  getDb().prepare("UPDATE users SET status = 'suspended' WHERE id = ?").run(user.id);

  const res = await get("/api/auth/me", { cookie: user.cookie });
  assert.equal(res.status, 401);
});
