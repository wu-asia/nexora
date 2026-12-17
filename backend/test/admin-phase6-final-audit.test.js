/**
 * Phase 6 — final security audit regression suite.
 *
 * Independent temporary database, stubbed mail. Covers the permission matrix
 * across every console principal, the read-only impersonation end fix, stale
 * impersonation gating, failure-audit target accuracy and secret hygiene.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-phase6-"));
process.env.DB_PATH = path.join(tmpDir, "phase6.db");
process.env.IP_SALT = "phase6-ip-salt-long-enough";
process.env.FORM_SECRET = "phase6-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";
process.env.LOGIN_MAX_ATTEMPTS_PER_IP = "1000";
process.env.LOGIN_MAX_ATTEMPTS_PER_USER = "1000";
process.env.ADMIN_IMPERSONATION_TTL_SECONDS = "300";
process.env.RESEND_API_KEY = "re_test_key_not_a_real_secret";
process.env.RESEND_FROM_EMAIL = "Nexora <respond@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const impRepo = await import("../src/repositories/adminImpersonations.js");
const { hashPassword } = await import("../src/utils/password.js");

const app = createApp();
let server;
let baseUrl;

const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith("https://resend.test/")) {
    return originalFetch(url, options);
  }
  return new Response(JSON.stringify({ id: "test-message-id" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

const cookieValue = (res, name = "nexora_admin") => {
  const all = res.headers.getSetCookie?.() || [res.headers.get("set-cookie")].filter(Boolean);
  const hit = all.find((line) => line && line.startsWith(`${name}=`));
  return hit ? hit.split(";")[0] : "";
};

async function api(pathname, method = "GET", body, auth = {}) {
  const headers = { "Content-Type": "application/json" };
  if (auth.cookie) headers.Cookie = auth.cookie;
  if (auth.csrf) headers["X-CSRF-Token"] = auth.csrf;
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function login(email, password) {
  const res = await fetch(`${baseUrl}/api/admin/auth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  const body = await res.json();
  return { res, body, cookie: cookieValue(res), csrf: body?.csrfToken ?? "" };
}

async function seedAdmin(email, role = "admin", options = {}) {
  return adminRepo.insertAdminByEmail({
    email,
    role,
    displayName: email.split("@")[0],
    passwordHash: await hashPassword(options.password || "Test-Password-1"),
    mustChangePassword: Boolean(options.mustChangePassword),
  });
}

const sessionDigest = (auth) =>
  crypto.createHash("sha256").update(auth.cookie.split("=")[1]).digest("hex");

let ownerId;
let agentId;
let auditorId;
let viewerId;
let restrictedId;
let ownerAuth;
let agentAuth;
let auditorAuth;
let viewerAuth;
let restrictedAuth;

async function start(ownerAuthInput, targetId, overrides = {}) {
  const res = await api(
    `/api/admin/console/admins/${targetId}/impersonate`,
    "POST",
    {
      password: overrides.password ?? "Test-Password-1",
      reason: overrides.reason ?? "Phase 6 audit verification",
      readOnly: overrides.readOnly ?? false,
    },
    { cookie: ownerAuthInput.cookie, csrf: ownerAuthInput.csrf }
  );
  let body = null;
  try {
    body = await res.json();
  } catch {
    /* empty */
  }
  return { res, body, cookie: cookieValue(res, "nexora_impersonation") };
}

async function endAll() {
  const active = impRepo.findActiveByOwner(ownerId);
  if (active) {
    impRepo.endImpersonation({
      id: active.id,
      endReason: "manual",
      voluntary: true,
      endedByAdminId: ownerId,
    });
  }
}

const BASELINE = [
  "dashboard.view",
  "email_domains.view",
  "mail.view",
  "tickets.close",
  "tickets.note",
  "tickets.reply",
  "tickets.view",
  "users.view",
];

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  ownerId = await seedAdmin("owner6@example.test", "owner");
  agentId = await seedAdmin("agent6@example.test", "admin");
  auditorId = await seedAdmin("auditor6@example.test", "admin");
  viewerId = await seedAdmin("viewer6@example.test", "admin");
  restrictedId = await seedAdmin("restricted6@example.test", "admin");

  ownerAuth = await login("owner6@example.test", "Test-Password-1");
  agentAuth = await login("agent6@example.test", "Test-Password-1");
  auditorAuth = await login("auditor6@example.test", "Test-Password-1");
  viewerAuth = await login("viewer6@example.test", "Test-Password-1");
  restrictedAuth = await login("restricted6@example.test", "Test-Password-1");
  assert.equal(ownerAuth.res.status, 200);

  // Narrow grants for the matrix principals via the real Owner API.
  const grant = (id, permissions) =>
    api(
      `/api/admin/console/admins/${id}/permissions`,
      "PUT",
      { permissions },
      { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
    );

  const auditorRes = await grant(auditorId, [...BASELINE, "audit.view"]);
  assert.equal(auditorRes.status, 200);
  const viewerRes = await grant(viewerId, [...BASELINE, "admins.view"]);
  assert.equal(viewerRes.status, 200);
  const restrictedRes = await grant(restrictedId, []);
  assert.equal(restrictedRes.status, 200);
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("permission matrix: unauthenticated, baseline Admin, scoped grants, Owner and impersonation", async () => {
  const getPaths = [
    "/api/admin/console/me",
    "/api/admin/console/dashboard",
    "/api/admin/console/tickets",
    "/api/admin/console/users",
    "/api/admin/console/mail",
    "/api/admin/console/email-domains",
    "/api/admin/console/admins",
    "/api/admin/console/audit",
    "/api/admin/console/sessions",
    "/api/admin/console/login-history",
    "/api/admin/console/impersonations",
  ];

  // 1. Unauthenticated: every console read and write is 401.
  for (const pathname of getPaths) {
    const res = await api(pathname);
    assert.equal(res.status, 401, `unauth GET ${pathname}`);
  }
  for (const [pathname, body] of [
    ["/api/admin/console/admins", { email: "x@example.test" }],
    ["/api/admin/console/email-domains", { domain: "evil.test" }],
    ["/api/admin/console/mail/policy", { dailyLimit: 1 }],
  ]) {
    const res = await api(pathname, "POST", body);
    assert.equal(res.status, 401, `unauth write ${pathname}`);
  }

  // 2. Ordinary Admin (baseline grants).
  const agentGet = {
    "/api/admin/console/me": 200,
    "/api/admin/console/dashboard": 200,
    "/api/admin/console/tickets": 200,
    "/api/admin/console/users": 200,
    "/api/admin/console/mail": 200,
    "/api/admin/console/email-domains": 200,
    "/api/admin/console/admins": 403,
    "/api/admin/console/audit": 403,
    "/api/admin/console/sessions": 200,
    "/api/admin/console/login-history": 200,
    "/api/admin/console/impersonations": 403,
  };
  for (const [pathname, expected] of Object.entries(agentGet)) {
    const res = await api(pathname, "GET", undefined, { cookie: agentAuth.cookie });
    assert.equal(res.status, expected, `baseline admin GET ${pathname}`);
  }
  const agentWrites = [
    ["POST", "/api/admin/console/email-domains", { domain: "evil.test" }],
    ["DELETE", "/api/admin/console/email-domains/example.test", undefined],
    ["PATCH", "/api/admin/console/mail/policy", { dailyLimit: 5 }],
    ["POST", "/api/admin/console/admins", { email: "x@example.test" }],
    ["PATCH", `/api/admin/console/admins/${ownerId}/status`, { disabled: true }],
    ["PATCH", `/api/admin/console/admins/${agentId}/role`, { role: "owner" }],
    ["PUT", `/api/admin/console/admins/${agentId}/permissions`, { permissions: ["audit.view"] }],
    ["POST", `/api/admin/console/admins/${agentId}/sessions/revoke`, {}],
    ["POST", `/api/admin/console/admins/${agentId}/impersonate`, { password: "x", reason: "no" }],
  ];
  for (const [method, pathname, body] of agentWrites) {
    const res = await api(pathname, method, body, {
      cookie: agentAuth.cookie,
      csrf: agentAuth.csrf,
    });
    assert.equal(res.status, 403, `baseline admin ${method} ${pathname}`);
  }

  // 3. Admin with audit.view: own audit only, other-admin scopes rejected.
  const auditorAudit = await api("/api/admin/console/audit?limit=100", "GET", undefined, {
    cookie: auditorAuth.cookie,
  });
  assert.equal(auditorAudit.status, 200);
  const auditorEntries = (await auditorAudit.json()).entries;
  assert.ok(auditorEntries.every((entry) => entry.actorId === auditorId));
  for (const query of [
    `?adminId=${ownerId}`,
    `?adminId=${agentId}`,
    `?targetId=${ownerId}`,
  ]) {
    const res = await api(`/api/admin/console/audit${query}`, "GET", undefined, {
      cookie: auditorAuth.cookie,
    });
    assert.equal(res.status, 403, `auditor forged scope ${query}`);
  }
  assert.equal(
    (await api("/api/admin/console/admins", "GET", undefined, { cookie: auditorAuth.cookie })).status,
    403
  );

  // 4. Admin with admins.view can read account metadata but cannot manage.
  assert.equal(
    (await api("/api/admin/console/admins", "GET", undefined, { cookie: viewerAuth.cookie })).status,
    200
  );
  assert.equal(
    (
      await api(`/api/admin/console/admins/${ownerId}`, "GET", undefined, {
        cookie: viewerAuth.cookie,
      })
    ).status,
    200
  );
  for (const [method, pathname, body] of [
    ["GET", `/api/admin/console/admins/${ownerId}/permissions`, undefined],
    ["PUT", `/api/admin/console/admins/${viewerId}/permissions`, { permissions: ["audit.view"] }],
    ["POST", `/api/admin/console/admins/${viewerId}/sessions/revoke`, {}],
  ]) {
    const res = await api(pathname, method, body, {
      cookie: viewerAuth.cookie,
      csrf: viewerAuth.csrf,
    });
    assert.equal(res.status, 403, `admins.view admin ${method} ${pathname}`);
  }

  // 5. Restricted Admin with zero grants: every permission-gated read denied.
  const restrictedMe = await api("/api/admin/console/me", "GET", undefined, {
    cookie: restrictedAuth.cookie,
  });
  assert.equal(restrictedMe.status, 200);
  assert.deepEqual((await restrictedMe.json()).permissions, []);
  for (const pathname of [
    "/api/admin/console/dashboard",
    "/api/admin/console/tickets",
    "/api/admin/console/users",
    "/api/admin/console/mail",
    "/api/admin/console/email-domains",
  ]) {
    const res = await api(pathname, "GET", undefined, { cookie: restrictedAuth.cookie });
    assert.equal(res.status, 403, `zero-grant admin GET ${pathname}`);
  }

  // 6. Owner reads everything, including Owner-only surfaces.
  for (const pathname of [
    ...getPaths,
    `/api/admin/console/admins/${agentId}/permissions`,
  ]) {
    const res = await api(pathname, "GET", undefined, { cookie: ownerAuth.cookie });
    assert.equal(res.status, 200, `owner GET ${pathname}`);
  }

  // 7. Owner impersonating a baseline Admin: effective permissions are the
  // target's, the real actor stays the Owner and Owner-only APIs stay blocked.
  const started = await start(ownerAuth, agentId);
  assert.equal(started.res.status, 200, JSON.stringify(started.body));
  assert.equal(started.body.impersonation.ownerAdminId, ownerId);
  assert.equal(started.body.impersonation.targetAdminId, agentId);
  const both = { cookie: `${ownerAuth.cookie}; ${started.cookie}`, csrf: ownerAuth.csrf };

  const impMe = await api("/api/admin/console/me", "GET", undefined, both);
  assert.equal(impMe.status, 200);
  const meBody = await impMe.json();
  assert.equal(meBody.admin.id, agentId);
  assert.equal(meBody.actor.id, ownerId);
  assert.equal(meBody.impersonation.id, started.body.impersonation.id);
  assert.deepEqual(meBody.permissions, [...BASELINE].sort());

  for (const pathname of [
    "/api/admin/console/admins",
    "/api/admin/console/audit",
    "/api/admin/console/impersonations",
  ]) {
    const res = await api(pathname, "GET", undefined, both);
    assert.equal(res.status, 403, `impersonated Owner-only GET ${pathname}`);
  }
  for (const [method, pathname, body] of [
    ["PATCH", "/api/admin/console/mail/policy", { dailyLimit: 5 }],
    ["POST", "/api/admin/console/admins", { email: "x@example.test" }],
    ["DELETE", "/api/admin/console/email-domains/example.test", undefined],
    ["POST", `/api/admin/console/admins/${agentId}/impersonate`, { password: "x", reason: "nested" }],
    ["POST", `/api/admin/console/admins/${agentId}/sessions/revoke`, {}],
    ["PUT", `/api/admin/console/admins/${agentId}/permissions`, { permissions: ["audit.view"] }],
  ]) {
    const res = await api(pathname, method, body, both);
    assert.equal(res.status, 403, `impersonated Owner-only ${method} ${pathname}`);
  }
  // Target-scoped security data stays scoped to the target.
  for (const res of [
    await api(`/api/admin/console/sessions?adminId=${ownerId}`, "GET", undefined, both),
    await api(`/api/admin/console/login-history?adminId=${ownerId}`, "GET", undefined, both),
    await api(
      `/api/admin/console/sessions/${sessionDigest(ownerAuth)}/revoke`,
      "POST",
      {},
      both
    ),
  ]) {
    assert.equal(res.status, 403, "impersonated target cannot cross the self scope");
  }
  await endAll();

  // 8. Impersonating an Admin with audit.view still reads only that Admin's rows.
  const startedAuditor = await start(ownerAuth, auditorId);
  assert.equal(startedAuditor.res.status, 200);
  const bothAuditor = {
    cookie: `${ownerAuth.cookie}; ${startedAuditor.cookie}`,
    csrf: ownerAuth.csrf,
  };
  const impAudit = await api("/api/admin/console/audit?limit=100", "GET", undefined, bothAuditor);
  assert.equal(impAudit.status, 200);
  assert.ok((await impAudit.json()).entries.every((entry) => entry.actorId === auditorId));
  assert.equal(
    (
      await api(`/api/admin/console/audit?adminId=${ownerId}`, "GET", undefined, bothAuditor)
    ).status,
    403
  );
  await endAll();
});

test("read-only impersonation can be ended immediately and its token cannot be replayed", async () => {
  const started = await start(ownerAuth, agentId, {
    reason: "Read-only audit check",
    readOnly: true,
  });
  assert.equal(started.res.status, 200);
  const both = { cookie: `${ownerAuth.cookie}; ${started.cookie}`, csrf: ownerAuth.csrf };

  const blockedWrite = await api(
    "/api/admin/console/tickets/ANY/status",
    "PATCH",
    { status: "closed" },
    both
  );
  assert.equal(blockedWrite.status, 403);
  assert.equal((await blockedWrite.json()).error, "impersonation_read_only");

  const ended = await api("/api/admin/console/impersonation/end", "POST", {}, both);
  const endedText = await ended.text();
  assert.equal(ended.status, 200, endedText);
  const endedBody = JSON.parse(endedText);
  assert.equal(endedBody.ended, true);
  assert.equal(endedBody.impersonation.endReason, "manual");
  assert.equal(endedBody.impersonation.voluntaryEnd, true);
  assert.equal(impRepo.findActiveByOwner(ownerId), null);

  // Old credential replay is refused and cleared; the Owner session survives.
  const replay = await api("/api/admin/console/me", "GET", undefined, both);
  assert.equal(replay.status, 401);
  assert.equal((await replay.json()).error, "impersonation_expired");
  const cleared = cookieValue(replay, "nexora_impersonation");
  assert.ok(cleared.startsWith("nexora_impersonation="));
  const ownerStill = await api("/api/admin/console/me", "GET", undefined, {
    cookie: ownerAuth.cookie,
  });
  assert.equal(ownerStill.status, 200);
  assert.equal((await ownerStill.json()).admin.role, "owner");
});

test("an expired impersonation record does not block the Owner's password change", async () => {
  const started = await start(ownerAuth, agentId);
  assert.equal(started.res.status, 200);
  const id = started.body.impersonation.id;

  // While genuinely live, Owner security settings remain locked.
  const blocked = await api(
    "/api/admin/auth/change-password",
    "POST",
    { currentPassword: "Test-Password-1", newPassword: "Another-Password-2" },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error, "impersonation_active");

  // Simulate expiry without a lazy cleanup request having run yet.
  getDb()
    .prepare("UPDATE admin_impersonations SET expires_at = ? WHERE id = ?")
    .run("2000-01-01 00:00:00", id);

  // The gate is gone: a wrong current password now reaches credential check
  // (400 invalid_current_password) instead of the stale 409 lock.
  const afterExpiry = await api(
    "/api/admin/auth/change-password",
    "POST",
    { currentPassword: "Wrong-Password-6", newPassword: "Another-Password-2" },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(afterExpiry.status, 400);
  assert.equal((await afterExpiry.json()).error, "invalid_current_password");
  await endAll();
});

test("failed writes record the correct target type and identifier", async () => {
  const ticketFail = await api(
    "/api/admin/console/tickets/NOPE6/status",
    "PATCH",
    { status: "closed" },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(ticketFail.status, 404);

  const sessionFail = await api(
    "/api/admin/console/sessions/not-a-session/revoke",
    "POST",
    {},
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(sessionFail.status, 404);

  const ticketAudit = await api(
    "/api/admin/console/audit?action=ticket_change_failed&limit=100",
    "GET",
    undefined,
    { cookie: ownerAuth.cookie }
  );
  assert.equal(ticketAudit.status, 200);
  const ticketEntries = (await ticketAudit.json()).entries;
  const ticketEntry = ticketEntries.find((entry) => entry.targetId === "NOPE6");
  assert.ok(ticketEntry, "ticket failure audit row exists");
  assert.equal(ticketEntry.targetType, "ticket");
  assert.equal(ticketEntry.outcome, "failure");

  const sessionAudit = await api(
    "/api/admin/console/audit?action=admin_session_revoked_failed&limit=100",
    "GET",
    undefined,
    { cookie: ownerAuth.cookie }
  );
  const sessionEntry = (await sessionAudit.json()).entries.find(
    (entry) => entry.targetId === "not-a-session"
  );
  assert.ok(sessionEntry);
  assert.equal(sessionEntry.targetType, "session");
  assert.equal(sessionEntry.outcome, "failure");
});

test("audit, login history, impersonation and session tables store no raw secrets", async () => {
  const wrong = await login("agent6@example.test", "Wrong-Password-6");
  assert.equal(wrong.res.status, 401);

  const started = await start(ownerAuth, agentId, { reason: "Secret hygiene sweep" });
  assert.equal(started.res.status, 200);
  const impToken = started.cookie.split("=")[1];
  await endAll();

  const dump = JSON.stringify({
    audit: getDb().prepare("SELECT * FROM admin_audit_log").all(),
    history: getDb().prepare("SELECT * FROM admin_login_history").all(),
    impersonations: getDb().prepare("SELECT * FROM admin_impersonations").all(),
    sessions: getDb().prepare("SELECT * FROM admin_sessions").all(),
  });
  for (const needle of [
    "Test-Password-1",
    "Wrong-Password-6",
    "scrypt$",
    "random$",
    ownerAuth.cookie.split("=")[1],
    ownerAuth.csrf,
    agentAuth.cookie.split("=")[1],
    agentAuth.csrf,
    impToken,
  ]) {
    assert.equal(dump.includes(needle), false, `secret leaked into storage: ${needle.slice(0, 8)}…`);
  }

  const responses = [];
  for (const pathname of [
    "/api/admin/console/audit?limit=100",
    "/api/admin/console/login-history?limit=100",
    "/api/admin/console/sessions?limit=100&status=all",
    "/api/admin/console/impersonations?limit=100",
    "/api/admin/console/admins?includeDeleted=1",
  ]) {
    const res = await api(pathname, "GET", undefined, { cookie: ownerAuth.cookie });
    assert.equal(res.status, 200, pathname);
    responses.push(await res.text());
  }
  const joined = responses.join("\n");
  for (const needle of [
    "Test-Password-1",
    "scrypt$",
    "password_hash",
    "token_hash",
    "csrf_hash",
    ownerAuth.cookie.split("=")[1],
    ownerAuth.csrf,
    impToken,
  ]) {
    assert.equal(joined.includes(needle), false, `secret leaked into API response: ${needle.slice(0, 8)}…`);
  }
});

test("malformed percent-encoded cookies are rejected as unauthenticated, not a server error", async () => {
  for (const pathname of ["/api/admin/console/me", "/api/admin/auth/me"]) {
    const res = await fetch(`${baseUrl}${pathname}`, {
      headers: { Cookie: "nexora_admin=%E0%A4%A" },
    });
    assert.equal(res.status, 401, `${pathname} malformed cookie`);
  }
});

test("a soft-deleted Owner cannot be revived through the recovery bootstrap", async () => {
  const { bootstrapOwner, OWNER_RECOVERY_CONFIRMATION } = await import(
    "../src/services/ownerBootstrap.js"
  );
  const deletedOwnerId = await seedAdmin("deleted-owner6@example.test", "owner");
  adminRepo.softDeleteAdmin(deletedOwnerId);
  await assert.rejects(
    bootstrapOwner({
      email: "deleted-owner6@example.test",
      password: "Recovered-Password-6",
      recovery: true,
      recoveryConfirmation: OWNER_RECOVERY_CONFIRMATION,
    }),
    (error) => error?.code === "owner_deleted" && error?.status === 409
  );
});
