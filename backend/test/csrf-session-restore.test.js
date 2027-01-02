/**
 * CSRF session-restore regression tests.
 *
 * Root cause regression: the CSRF token used to be issued exactly once at
 * login and kept in per-tab sessionStorage. A cookie-restored session (new
 * tab, restarted browser, cleared storage) was fully authenticated but could
 * not perform ANY write — every attempt failed with
 * "The security token is missing or invalid. Please refresh and retry.",
 * and refreshing did not help because the server could not re-issue a token
 * it only stores hashed.
 *
 * Fix under test: writes accept a deterministic session-bound token
 * HMAC(FORM_SECRET, session id) in addition to the legacy login-issued
 * random token, and the /me boot endpoints re-issue the derived token.
 *
 * Required regressions:
 *   - a legitimate Owner can modify the AI token allowance
 *   - a missing CSRF token is rejected
 *   - an invalid CSRF token is rejected
 *   - an expired/revoked session cannot modify the allowance (401)
 *   - an ordinary Admin cannot perform Owner-only operations (403)
 *   - the user-side /me restores a usable CSRF token the same way
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-csrf-restore-"));

process.env.DB_PATH = path.join(tmpDir, "csrf.db");
process.env.IP_SALT = "csrf-test-ip-salt-long-enough-value";
process.env.FORM_SECRET = "csrf-test-form-secret-long-enough-value";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_IP = "100000";
process.env.USER_LOGIN_MAX_ATTEMPTS_PER_EMAIL = "100000";
process.env.USER_CODE_SEND_RATE_LIMIT_PER_IP = "100000";

const { createApp } = await import("../src/app.js");
const { closeDb } = await import("../src/database/index.js");
const { bootstrapOwner } = await import("../src/services/ownerBootstrap.js");
const adminAuth = await import("../src/services/adminAuth.js");
const adminManagement = await import("../src/services/adminManagement.js");
const userAuth = await import("../src/services/userAuth.js");
const emailDomains = await import("../src/repositories/emailDomains.js");
const { parseCookies, sessionCookie } = await import(
  "../src/middleware/adminSession.js"
);
const { userSessionCookie } = await import("../src/middleware/userSession.js");

const app = createApp();
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;

test.after(() => {
  server.close();
  closeDb();
});

async function request(method, pathName, { body, headers, cookie } = {}) {
  const res = await fetch(`${base}${pathName}`, {
    method,
    headers: {
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(10000),
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  const setCookie = res.headers.get("set-cookie") ?? "";
  return { status: res.status, body: json, setCookie };
}

function cookieFrom(setCookie, name) {
  const raw = setCookie
    .split(/,(?=[^;]+=)/)
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  return raw ? raw.split(";")[0] : null;
}

async function adminLogin(email, password) {
  const res = await request("POST", "/api/admin/auth/password", {
    body: { email, password },
  });
  assert.equal(res.status, 200, `admin login failed: ${JSON.stringify(res.body)}`);
  const cookie = cookieFrom(res.setCookie, "nexora_admin");
  assert.ok(cookie);
  return { cookie, csrfToken: res.body.csrfToken, admin: res.body.admin };
}

const OWNER_EMAIL = "csrf-owner@test.local";
const OWNER_PASSWORD = "Csrf0wner!Pass1";

test.after(async () => {});

test("setup: owner, ordinary admin and a verified user exist", async () => {
  await bootstrapOwner({ email: OWNER_EMAIL, password: OWNER_PASSWORD });
  const owner = await adminLogin(OWNER_EMAIL, OWNER_PASSWORD);
  await adminManagement.addAdmin({
    email: "csrf-admin@test.local",
    username: "csrfadmin",
    displayName: "CSRF Admin",
    password: "CsrfAdmin!Pass1",
    actorId: owner.admin.id,
  });
  emailDomains.insertAllowedDomain({ domain: "test.local" });
  await userAuth.registerUser({
    email: "csrf-user@test.local",
    password: "CsrfUser!Pass1",
    displayName: "CSRF User",
  });
});

test("admin: login-issued legacy token still authorises a write", async () => {
  const { cookie, csrfToken } = await adminLogin(OWNER_EMAIL, OWNER_PASSWORD);
  assert.ok(csrfToken, "login response carries the CSRF token");
  const res = await request("PUT", "/api/admin/console/ai/quota/global", {
    cookie,
    headers: { "X-CSRF-Token": csrfToken },
    body: { daily_tokens_per_user: 20000 },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.quota.daily_tokens_per_user, 20000);
});

test("admin: GET /console/me re-issues a session-bound token usable on writes", async () => {
  // Simulates a cookie-restored tab: session cookie present, no login
  // response, no sessionStorage — exactly the reported failure scenario.
  const { cookie } = await adminLogin(OWNER_EMAIL, OWNER_PASSWORD);
  const me = await request("GET", "/api/admin/console/me", { cookie });
  assert.equal(me.status, 200);
  assert.ok(typeof me.body.csrfToken === "string" && me.body.csrfToken.length >= 32);

  const res = await request("PUT", "/api/admin/console/ai/quota/global", {
    cookie,
    headers: { "X-CSRF-Token": me.body.csrfToken },
    body: { daily_tokens_per_user: 20000 },
  });
  assert.equal(res.status, 200, JSON.stringify(res.body));
});

test("admin: auth /me also re-issues the token for the forced-change flow", async () => {
  const { cookie } = await adminLogin(OWNER_EMAIL, OWNER_PASSWORD);
  const me = await request("GET", "/api/admin/auth/me", { cookie });
  assert.equal(me.status, 200);
  assert.ok(me.body.csrfToken);
  const derived = adminAuth.deriveSessionCsrfToken(
    adminAuth.sessionIdFromToken(parseCookies(cookie)["nexora_admin"])
  );
  assert.equal(me.body.csrfToken, derived);
});

test("admin: missing CSRF token is rejected with 403", async () => {
  const { cookie } = await adminLogin(OWNER_EMAIL, OWNER_PASSWORD);
  const res = await request("PUT", "/api/admin/console/ai/quota/global", {
    cookie,
    body: { daily_tokens_per_user: 20000 },
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, "csrf_failed");
  assert.match(res.body.message, /security token is missing or invalid/i);
});

test("admin: invalid CSRF token is rejected with 403", async () => {
  const { cookie } = await adminLogin(OWNER_EMAIL, OWNER_PASSWORD);
  const res = await request("PUT", "/api/admin/console/ai/quota/global", {
    cookie,
    headers: { "X-CSRF-Token": "forged-token-value-not-bound-to-any-session" },
    body: { daily_tokens_per_user: 20000 },
  });
  assert.equal(res.status, 403);
  assert.equal(res.body.error, "csrf_failed");
});

test("admin: a revoked (expired) session cannot modify the allowance", async () => {
  const { cookie, admin } = await adminLogin(OWNER_EMAIL, OWNER_PASSWORD);
  const sessionId = adminAuth.sessionIdFromToken(parseCookies(cookie)["nexora_admin"]);
  adminAuth.revokeSessionById(sessionId);
  const res = await request("PUT", "/api/admin/console/ai/quota/global", {
    cookie,
    headers: { "X-CSRF-Token": "whatever-token-cannot-save-a-dead-session" },
    body: { daily_tokens_per_user: 20000 },
  });
  assert.equal(res.status, 401);
  assert.equal(res.body.error, "unauthorized");
  assert.ok(admin.id > 0);
});

test("admin: ordinary Admin passes CSRF but is denied Owner-only quota writes", async () => {
  let { cookie, csrfToken } = await adminLogin("csrf-admin@test.local", "CsrfAdmin!Pass1");
  // A freshly created admin must change the initial password before the
  // console unlocks — complete that flow, then retry the Owner-only write.
  const change = await request("POST", "/api/admin/auth/change-password", {
    cookie,
    headers: { "X-CSRF-Token": csrfToken },
    body: { currentPassword: "CsrfAdmin!Pass1", newPassword: "CsrfAdmin!Pass2" },
  });
  assert.equal(change.status, 200, JSON.stringify(change.body));
  ({ cookie, csrfToken } = await adminLogin("csrf-admin@test.local", "CsrfAdmin!Pass2"));
  const res = await request("PUT", "/api/admin/console/ai/quota/global", {
    cookie,
    headers: { "X-CSRF-Token": csrfToken },
    body: { daily_tokens_per_user: 999 },
  });
  assert.equal(res.status, 403);
  assert.notEqual(res.body.error, "csrf_failed");
  assert.equal(res.body.error, "forbidden");
});

test("user: GET /api/auth/me restores a CSRF token that authorises ticket writes", async () => {
  const user = await import("../src/repositories/users.js");
  const row = user.findUserByEmail("csrf-user@test.local");
  assert.ok(row);
  const session = userAuth.createUserSession(row);
  const cookiePair = userSessionCookie(session.token, 3600);

  const me = await request("GET", "/api/auth/me", { cookie: cookiePair });
  assert.equal(me.status, 200);
  assert.ok(me.body.csrfToken);
  const userSessionId = crypto.createHash("sha256").update(session.token).digest("hex");
  assert.equal(me.body.csrfToken, userAuth.deriveSessionCsrfToken(userSessionId));

  const ticket = await request("POST", "/api/user/tickets", {
    cookie: cookiePair,
    headers: { "X-CSRF-Token": me.body.csrfToken },
    body: { type: "bug", title: "CSRF restore regression check", description: "Ticket created after a cookie-only session restore." },
  });
  assert.equal(ticket.status, 201, JSON.stringify(ticket.body));

  const noToken = await request("POST", "/api/user/tickets", {
    cookie: cookiePair,
    body: { type: "bug", title: "Should be rejected", description: "No CSRF token." },
  });
  assert.equal(noToken.status, 403);
  assert.equal(noToken.body.error, "csrf_failed");
});
