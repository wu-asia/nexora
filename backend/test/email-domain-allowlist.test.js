/**
 * Email domain allowlist — admin management + registration enforcement.
 *
 * Integration tests against a throwaway SQLite database and the real Express
 * app. Outbound mail is intercepted at the configured Resend base URL; no
 * message leaves the process.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-allowlist-"));
process.env.DB_PATH = path.join(tmpDir, "allowlist.db");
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
// Keep IP ceilings out of the way; policy behavior is under test here.
process.env.USER_CODE_SEND_RATE_LIMIT_PER_IP = "1000";
process.env.USER_CODE_VERIFY_RATE_LIMIT_PER_IP = "1000";
process.env.USER_CODE_DAILY_LIMIT = "50";
process.env.USER_CODE_RESEND_COOLDOWN_SECONDS = "0";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_IP = "1000";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_EMAIL = "1000";
process.env.EMAIL_SEND_RATE_LIMIT_PER_IP = "1000";
process.env.EMAIL_VERIFY_RATE_LIMIT_PER_IP = "1000";
process.env.EMAIL_CODE_DAILY_LIMIT = "50";
process.env.EMAIL_CODE_RESEND_COOLDOWN_SECONDS = "0";
process.env.FEEDBACK_RATE_LIMIT_PER_IP = "1000";
process.env.FEEDBACK_RATE_LIMIT_GLOBAL = "10000";
process.env.LOOKUP_RATE_LIMIT_PER_IP = "1000";
process.env.RATE_LIMIT_PER_IP = "1000";
process.env.RATE_LIMIT_GLOBAL = "10000";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb, LATEST_VERSION, inspectSchema } = await import(
  "../src/database/index.js"
);
const adminRepo = await import("../src/repositories/admins.js");
const { issueFormToken } = await import("../src/utils/token.js");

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
const PASSWORD = "CorrectHorse42!";

function makeAdminSession(email, role) {
  let admin = adminRepo.findAdminByEmail(email);
  if (!admin) {
    const id = adminRepo.insertAdminByEmail({
      email,
      role,
      displayName: role,
      passwordHash: `random$${"a".repeat(64)}`,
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
  return { cookie: `nexora_admin=${token}`, csrf };
}

let owner;
let agent;
let ownerHeaders;
let agentHeaders;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  owner = makeAdminSession("owner@example.test", "owner");
  agent = makeAdminSession("agent@example.test", "admin");
  ownerHeaders = { Cookie: owner.cookie, "X-CSRF-Token": owner.csrf, "Content-Type": "application/json" };
  agentHeaders = { Cookie: agent.cookie, "X-CSRF-Token": agent.csrf, "Content-Type": "application/json" };
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function request(method, pathname, { body, headers = {} } = {}) {
  const finalHeaders = { ...headers };
  if (body !== undefined && !finalHeaders["Content-Type"]) {
    finalHeaders["Content-Type"] = "application/json";
  }
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers: finalHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const adminSend = (method, pathname, body, headers) =>
  request(method, pathname, { body, headers });

function lastCodeFor(email) {
  for (let i = sent.length - 1; i >= 0; i -= 1) {
    const entry = sent[i];
    const recipients = Array.isArray(entry.to) ? entry.to : [entry.to];
    if (recipients.includes(email)) {
      const match = /code is: (\d{6})/.exec(entry.text || "");
      if (match) return match[1];
    }
  }
  return null;
}

function sentCountTo(email) {
  return sent.filter((entry) => {
    const recipients = Array.isArray(entry.to) ? entry.to : [entry.to];
    return recipients.includes(email);
  }).length;
}

function cookieFrom(res) {
  const raw = res.headers.get("set-cookie");
  if (!raw) return "";
  const pair = raw.split(";")[0];
  return pair.startsWith("nexora_user=") ? pair : "";
}

function register(email, password = PASSWORD) {
  return request("POST", "/api/auth/register", {
    body: { email, password, displayName: "Test Person" },
  });
}

async function verifyAndLogin(email, password = PASSWORD) {
  const code = lastCodeFor(email);
  assert.ok(code, `registration code should have been sent to ${email}`);
  const verify = await request("POST", "/api/auth/verify-email", {
    body: { email, code },
  });
  assert.equal(verify.status, 200);
  const login = await request("POST", "/api/auth/login", {
    body: { email, password },
  });
  assert.equal(login.status, 200);
  const body = await login.json();
  return { cookie: cookieFrom(login), csrf: body.csrfToken, user: body.user };
}

// ---------------------------------------------------------------------------
// Schema + access control
// ---------------------------------------------------------------------------

test("migration 007 creates the allowlist and seeds the legacy 31 domains", () => {
  const db = getDb();
  assert.equal(LATEST_VERSION, 11);
  assert.equal(db.pragma("user_version", { simple: true }), 11);
  assert.deepEqual(inspectSchema().missing, []);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM email_domain_allowlist").get().n, 31);
  assert.ok(
    db.prepare("SELECT 1 AS ok FROM email_domain_allowlist WHERE domain = 'gmail.com'").get()
  );
});

test("domain management requires an administrator session", async () => {
  let res = await request("GET", "/api/admin/console/email-domains");
  assert.equal(res.status, 401);

  res = await request("POST", "/api/admin/console/email-domains", {
    body: { domain: "anonymous.test" },
  });
  assert.equal(res.status, 401);

  res = await request("DELETE", "/api/admin/console/email-domains/gmail.com");
  assert.equal(res.status, 401);

  // An ordinary-user cookie name is never accepted as an admin session.
  res = await request("GET", "/api/admin/console/email-domains", {
    headers: { Cookie: "nexora_user=some-user-token" },
  });
  assert.equal(res.status, 401);

  // Both console roles may read the allowlist.
  res = await request("GET", "/api/admin/console/email-domains", {
    headers: { Cookie: agent.cookie },
  });
  assert.equal(res.status, 200);
});

test("an administrator can list the allowlist without sensitive admin fields", async () => {
  const res = await request("GET", "/api/admin/console/email-domains", {
    headers: { Cookie: owner.cookie },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.domains.length, 31);
  assert.ok(body.domains.some((item) => item.domain === "gmail.com"));

  for (const item of body.domains) {
    assert.deepEqual(Object.keys(item).sort(), ["createdAt", "domain", "updatedAt"]);
    assert.equal(typeof item.domain, "string");
    assert.equal(typeof item.createdAt, "string");
    assert.equal(typeof item.updatedAt, "string");
  }
  const serialized = JSON.stringify(body);
  assert.ok(!serialized.includes("owner@"));
  assert.ok(!serialized.includes("agent@"));
  assert.ok(!serialized.includes("created_by"));
  assert.ok(!serialized.includes("password"));
});

// ---------------------------------------------------------------------------
// CSRF / Origin + input validation
// ---------------------------------------------------------------------------

test("adding and deleting domains enforce CSRF and Origin protections", async () => {
  // Missing CSRF token.
  let res = await adminSend(
    "POST",
    "/api/admin/console/email-domains",
    { domain: "csrf-missing.test" },
    { Cookie: owner.cookie, "Content-Type": "application/json" }
  );
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "csrf_failed");

  // Disallowed Origin, even with a valid CSRF token.
  res = await adminSend(
    "POST",
    "/api/admin/console/email-domains",
    { domain: "bad-origin.test" },
    {
      Cookie: owner.cookie,
      "X-CSRF-Token": owner.csrf,
      "Content-Type": "application/json",
      Origin: "https://evil.example",
    }
  );
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "csrf_failed");

  // Delete without CSRF must not remove anything.
  res = await adminSend("DELETE", "/api/admin/console/email-domains/gmail.com", undefined, {
    Cookie: owner.cookie,
  });
  assert.equal(res.status, 403);

  const list = await (
    await request("GET", "/api/admin/console/email-domains", { headers: { Cookie: owner.cookie } })
  ).json();
  assert.equal(list.domains.length, 31);
  assert.ok(!list.domains.some((item) => item.domain === "csrf-missing.test"));
  assert.ok(!list.domains.some((item) => item.domain === "bad-origin.test"));
});

test("malformed, empty and unsafe domain input is rejected", async () => {
  const badInputs = [
    {},
    { domain: "" },
    { domain: "   " },
    { domain: null },
    { domain: 42 },
    { domain: ["gmail.com"] },
    { domain: "bad domain.com" },
    { domain: "@gmail.com" },
    { domain: "user@gmail.com" },
    { domain: "https://gmail.com" },
    { domain: "gmail.com/path" },
    { domain: "gmail.com:25" },
    { domain: "a..b.com" },
    { domain: ".example.com" },
    { domain: "example.com." },
    { domain: "-bad.com" },
    { domain: "example.123" },
    { domain: "localhost" },
    { domain: `${"a".repeat(64)}.com` },
  ];
  for (const body of badInputs) {
    const res = await adminSend("POST", "/api/admin/console/email-domains", body, ownerHeaders);
    assert.equal(res.status, 400, `expected 400 for ${JSON.stringify(body)}`);
    const parsed = await res.json();
    assert.equal(parsed.error, "validation_failed");
    assert.ok(parsed.fields?.domain, `expected fields.domain for ${JSON.stringify(body)}`);
  }

  const list = await (
    await request("GET", "/api/admin/console/email-domains", { headers: { Cookie: owner.cookie } })
  ).json();
  assert.equal(list.domains.length, 31);
});

// ---------------------------------------------------------------------------
// Add / duplicate / case-insensitive uniqueness / delete
// ---------------------------------------------------------------------------

test("a valid domain is normalised, added once and rejected as a case-insensitive duplicate", async () => {
  let res = await adminSend(
    "POST",
    "/api/admin/console/email-domains",
    { domain: "  Example.ORG  " },
    ownerHeaders
  );
  assert.equal(res.status, 201);
  let body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.domain.domain, "example.org");
  assert.equal(typeof body.domain.createdAt, "string");

  // Same domain in different casing is a duplicate.
  res = await adminSend(
    "POST",
    "/api/admin/console/email-domains",
    { domain: "EXAMPLE.org" },
    ownerHeaders
  );
  assert.equal(res.status, 409);
  body = await res.json();
  assert.equal(body.error, "domain_exists");
  assert.ok(body.fields?.domain);

  // A seeded domain is also a duplicate regardless of case.
  res = await adminSend(
    "POST",
    "/api/admin/console/email-domains",
    { domain: "GMAIL.COM" },
    ownerHeaders
  );
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "domain_exists");

  const list = await (
    await request("GET", "/api/admin/console/email-domains", { headers: { Cookie: owner.cookie } })
  ).json();
  assert.equal(list.domains.length, 32);
  assert.ok(list.domains.some((item) => item.domain === "example.org"));
});

test("an ordinary administrator cannot add or delete allowlist domains", async () => {
  const before = await (
    await request("GET", "/api/admin/console/email-domains", {
      headers: { Cookie: agent.cookie },
    })
  ).json();
  const beforeCount = before.domains.length;

  let res = await adminSend(
    "POST",
    "/api/admin/console/email-domains",
    { domain: "Agent-Domain.test" },
    agentHeaders
  );
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "forbidden");

  res = await adminSend(
    "DELETE",
    `/api/admin/console/email-domains/${encodeURIComponent("gmail.com")}`,
    undefined,
    agentHeaders
  );
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "forbidden");

  // Reads remain allowed, and the allowlist is unchanged.
  res = await request("GET", "/api/admin/console/email-domains", {
    headers: { Cookie: agent.cookie },
  });
  assert.equal(res.status, 200);
  const list = await res.json();
  assert.equal(list.domains.length, beforeCount);
  assert.ok(list.domains.some((item) => item.domain === "gmail.com"));
  assert.ok(!list.domains.some((item) => item.domain === "agent-domain.test"));

  const audit = await request(
    "GET",
    "/api/admin/console/audit?action=email_domain_added",
    { headers: { Cookie: owner.cookie } }
  );
  const auditBody = await audit.json();
  assert.ok(!auditBody.entries.some((entry) => entry.targetId === "agent-domain.test"));
});

test("an owner can add and delete allowlist domains", async () => {
  let res = await adminSend(
    "POST",
    "/api/admin/console/email-domains",
    { domain: "Owner-Domain.test" },
    ownerHeaders
  );
  assert.equal(res.status, 201);
  assert.equal((await res.json()).domain.domain, "owner-domain.test");

  res = await adminSend(
    "DELETE",
    `/api/admin/console/email-domains/${encodeURIComponent("owner-domain.test")}`,
    undefined,
    ownerHeaders
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).removed, true);
});

test("deleting a domain removes it case-insensitively and reports missing ones", async () => {
  // Scenario-level: admin/CSRF behavior on delete.
  let res = await adminSend(
    "DELETE",
    "/api/admin/console/email-domains/" + encodeURIComponent("missing-domain.test"),
    undefined,
    ownerHeaders
  );
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, "not_found");

  res = await adminSend("DELETE", "/api/admin/console/email-domains/not-a-domain", undefined, ownerHeaders);
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "validation_failed");

  res = await adminSend(
    "DELETE",
    "/api/admin/console/email-domains/" + encodeURIComponent("EXAMPLE.ORG"),
    undefined,
    ownerHeaders
  );
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, removed: true, domain: "example.org" });

  res = await adminSend(
    "DELETE",
    "/api/admin/console/email-domains/example.org",
    undefined,
    ownerHeaders
  );
  assert.equal(res.status, 404);

  const list = await (
    await request("GET", "/api/admin/console/email-domains", { headers: { Cookie: owner.cookie } })
  ).json();
  assert.equal(list.domains.length, 31);
  assert.ok(!list.domains.some((item) => item.domain === "example.org"));
});

test("domain additions and removals are recorded in the audit log", async () => {
  const added = await request(
    "GET",
    "/api/admin/console/audit?action=email_domain_added",
    { headers: { Cookie: owner.cookie } }
  );
  assert.equal(added.status, 200);
  const addedBody = await added.json();
  const addEntry = addedBody.entries.find((entry) => entry.targetId === "example.org");
  assert.ok(addEntry, "expected an audit entry for adding example.org");
  assert.equal(addEntry.targetType, "email_domain");
  assert.equal(addEntry.action, "email_domain_added");

  const removed = await request(
    "GET",
    "/api/admin/console/audit?action=email_domain_removed",
    { headers: { Cookie: owner.cookie } }
  );
  const removedBody = await removed.json();
  assert.ok(removedBody.entries.some((entry) => entry.targetId === "example.org"));
  // The actor is identified by username/email, never by a secret.
  assert.ok(!JSON.stringify(removedBody).includes(owner.csrf));
});

// ---------------------------------------------------------------------------
// Registration enforcement
// ---------------------------------------------------------------------------

test("registration is allowed for an allowlisted domain (case-insensitive) and rejected otherwise", async () => {
  // Allowed, mixed-case domain spelling.
  let res = await register("CaseUser@GMAIL.COM");
  assert.equal(res.status, 201);
  const allowed = await verifyAndLogin("caseuser@gmail.com");
  assert.equal(allowed.user.email, "caseuser@gmail.com");
  assert.equal(allowed.user.emailVerified, true);
  const me = await request("GET", "/api/auth/me", { headers: { Cookie: allowed.cookie } });
  assert.equal(me.status, 200);
  assert.ok(sentCountTo("caseuser@gmail.com") >= 1);

  // Disallowed domain: exact English message, no account row, no email sent.
  const before = sentCountTo("blocked@blocked-domain.test");
  res = await register("blocked@blocked-domain.test");
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "EMAIL_DOMAIN_NOT_SUPPORTED");
  assert.equal(body.message, "This email domain is not currently supported.");
  assert.equal(sentCountTo("blocked@blocked-domain.test"), before);
  const row = getDb()
    .prepare("SELECT id FROM users WHERE email = ?")
    .get("blocked@blocked-domain.test");
  assert.equal(row, undefined);

  // A user session cookie cannot reach admin domain management.
  res = await request("GET", "/api/admin/console/email-domains", {
    headers: { Cookie: allowed.cookie },
  });
  assert.equal(res.status, 401);
});

test("registration picks up an added domain immediately", async () => {
  let res = await adminSend(
    "POST",
    "/api/admin/console/email-domains",
    { domain: "NewMail.test" },
    ownerHeaders
  );
  assert.equal(res.status, 201);

  res = await register("first@newmail.test");
  assert.equal(res.status, 201);
  const user = await verifyAndLogin("first@newmail.test");
  assert.equal(user.user.email, "first@newmail.test");
  assert.ok(sentCountTo("first@newmail.test") >= 1);
});

test("existing registered users remain unaffected after their domain is deleted", async () => {
  // Delete the domain that was just added.
  let res = await adminSend(
    "DELETE",
    "/api/admin/console/email-domains/newmail.test",
    undefined,
    ownerHeaders
  );
  assert.equal(res.status, 200);

  // New registration on the removed domain is rejected with the exact message.
  res = await register("second@newmail.test");
  assert.equal(res.status, 400);
  let body = await res.json();
  assert.equal(body.error, "EMAIL_DOMAIN_NOT_SUPPORTED");
  assert.equal(body.message, "This email domain is not currently supported.");

  // Existing account: password login still works.
  res = await request("POST", "/api/auth/login", {
    body: { email: "first@newmail.test", password: PASSWORD },
  });
  assert.equal(res.status, 200);
  const loginBody = await res.json();
  const freshCookie = cookieFrom(res);
  assert.ok(freshCookie);
  assert.ok(loginBody.csrfToken);

  // Existing account row and verified state are intact.
  const row = getDb()
    .prepare("SELECT email, email_verified_at FROM users WHERE email = ?")
    .get("first@newmail.test");
  assert.ok(row);
  assert.ok(row.email_verified_at);

  // Existing account can still read its profile.
  const profile = await request("GET", "/api/user/profile", {
    headers: { Cookie: freshCookie },
  });
  assert.equal(profile.status, 200);

  // Password recovery for the existing account still works after the domain
  // was removed from the registration allowlist.
  res = await request("POST", "/api/auth/forgot-password", {
    body: { email: "first@newmail.test" },
  });
  assert.equal(res.status, 200);
  const resetCode = lastCodeFor("first@newmail.test");
  assert.ok(resetCode, "password reset email should be sent to the existing account");
  res = await request("POST", "/api/auth/reset-password", {
    body: { email: "first@newmail.test", code: resetCode, newPassword: "NewCorrectHorse43!" },
  });
  assert.equal(res.status, 200);

  // Old password no longer works; the new one does.
  res = await request("POST", "/api/auth/login", {
    body: { email: "first@newmail.test", password: PASSWORD },
  });
  assert.equal(res.status, 401);
  res = await request("POST", "/api/auth/login", {
    body: { email: "first@newmail.test", password: "NewCorrectHorse43!" },
  });
  assert.equal(res.status, 200);
});

test("administrator email-code login is not governed by the domain allowlist", async () => {
  // owner@example.test uses a domain that is NOT on the allowlist.
  const list = await (
    await request("GET", "/api/admin/console/email-domains", { headers: { Cookie: owner.cookie } })
  ).json();
  assert.ok(!list.domains.some((item) => item.domain === "example.test"));

  const res = await request("POST", "/api/admin/auth/send-code", {
    body: { email: "owner@example.test" },
  });
  assert.equal(res.status, 200);
  assert.ok(sentCountTo("owner@example.test") >= 1);
});

test("guest ticket submission and lookup remain unaffected", async () => {
  // Visitor email verification still works for an allowlisted domain.
  let res = await request("POST", "/api/auth/email/send-code", {
    body: { email: "guestuser@gmail.com" },
  });
  assert.equal(res.status, 200);
  const code = lastCodeFor("guestuser@gmail.com");
  assert.ok(code, "visitor verification code should be sent");

  res = await request("POST", "/api/auth/email/verify-code", {
    body: { email: "guestuser@gmail.com", code },
  });
  assert.equal(res.status, 200);
  const verified = await res.json();
  assert.ok(verified.emailProofToken);

  // Guest ticket creation with the proof token.
  res = await request("POST", "/api/feedback", {
    body: {
      type: "bug",
      title: "Guest ticket still works",
      description:
        "Submitting a ticket as a guest must continue to work while the allowlist is managed by administrators.",
      name: "Guest User",
      email: "guestuser@gmail.com",
      emailProofToken: verified.emailProofToken,
      formToken: issueFormToken(Date.now() - 5_000, "feedback"),
    },
  });
  assert.equal(res.status, 201);
  const ticket = await res.json();
  assert.ok(ticket.reference);
  assert.ok(ticket.accessToken);

  // Guest credential lookup still returns the ticket.
  res = await request("POST", "/api/feedback/lookup", {
    body: { reference: ticket.reference, accessToken: ticket.accessToken },
  });
  assert.equal(res.status, 200);
  const lookup = await res.json();
  assert.equal(lookup.ticket.reference, ticket.reference);
});
