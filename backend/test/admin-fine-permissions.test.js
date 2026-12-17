/**
 * Phase 3 — fine-grained administrator permissions.
 *
 * Isolated temporary database; mail is intercepted at https://resend.test/.
 * Every request below uses a real database-backed session cookie, and every
 * write carries CSRF. Permission state is read live from the database, so the
 * same cookie is deliberately reused before and after grants/revocations.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-permissions-"));
process.env.DB_PATH = path.join(tmpDir, "permissions.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";
process.env.LOGIN_MAX_ATTEMPTS_PER_IP = "500";
process.env.LOGIN_MAX_ATTEMPTS_PER_USER = "500";
process.env.RESEND_API_KEY = "re_test_key_not_a_real_secret";
process.env.RESEND_FROM_EMAIL = "Nexora <respond@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const { hasPermission, effectivePermissionsForAdmin } = await import(
  "../src/services/adminPermissions.js"
);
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

const BASELINE = Object.freeze([
  "dashboard.view", "tickets.view", "tickets.reply", "tickets.note",
  "tickets.close", "users.view", "mail.view", "email_domains.view",
]);

const cookieFrom = (res) => {
  const raw = res.headers.get("set-cookie");
  return raw ? raw.split(";")[0] : "";
};

function api(pathname, method = "GET", body, auth = {}) {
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
  return { res, body, cookie: cookieFrom(res), csrf: body?.csrfToken ?? "" };
}

async function seedAdmin(email, role = "admin") {
  const id = adminRepo.insertAdminByEmail({
    email,
    role,
    displayName: email.split("@")[0],
    passwordHash: await hashPassword("Test-Password-1"),
  });
  return id;
}

let ownerAuth;
let agentAuth;
let agentId;
let otherId;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  await seedAdmin("owner@example.test", "owner");
  agentId = await seedAdmin("agent@example.test", "admin");
  otherId = await seedAdmin("other@example.test", "admin");
  ownerAuth = await login("owner@example.test", "Test-Password-1");
  agentAuth = await login("agent@example.test", "Test-Password-1");
  assert.equal(ownerAuth.res.status, 200);
  assert.equal(agentAuth.res.status, 200);
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const grantsOf = (id) =>
  getDb()
    .prepare("SELECT permission_key FROM admin_permission_grants WHERE admin_id = ? ORDER BY permission_key")
    .all(id)
    .map((row) => row.permission_key);

test("Owner holds every catalogue permission without a grant row", async () => {
  const res = await api("/api/admin/console/me", "GET", undefined, { cookie: ownerAuth.cookie });
  assert.equal(res.status, 200);
  const body = await res.json();
  const definitions = getDb().prepare("SELECT key FROM admin_permissions").all().map((row) => row.key);
  assert.deepEqual(body.permissions, definitions.sort());
  assert.equal(
    getDb().prepare("SELECT COUNT(*) AS n FROM admin_permission_grants WHERE admin_id = ?").get(1).n,
    0
  );
  for (const key of definitions) {
    assert.equal(hasPermission(1, key), true, `owner missing ${key}`);
  }
});

test("ordinary Admin receives the narrow baseline, not management or audit rights", async () => {
  const res = await api("/api/admin/console/me", "GET", undefined, { cookie: agentAuth.cookie });
  const body = await res.json();
  assert.equal(res.status, 200);
  assert.ok(body.permissions.includes("tickets.view"));
  assert.ok(body.permissions.includes("email_domains.view"));
  for (const key of [
    "tickets.manage", "admins.view", "admins.manage", "audit.view",
    "email_domains.manage", "mail.manage", "admins.sessions.revoke",
  ]) {
    assert.ok(!body.permissions.includes(key), `unexpected grant: ${key}`);
    assert.equal(hasPermission(agentId, key), false, `unexpected capability: ${key}`);
  }

  for (const pathname of ["/api/admin/console/admins", "/api/admin/console/audit"]) {
    const denied = await api(pathname, "GET", undefined, { cookie: agentAuth.cookie });
    assert.equal(denied.status, 403, `${pathname} was not denied`);
    assert.equal((await denied.json()).error, "forbidden");
  }
});

test("Owner can grant a permission and it takes effect on the existing session", async () => {
  const before = await api("/api/admin/console/audit", "GET", undefined, { cookie: agentAuth.cookie });
  assert.equal(before.status, 403);

  const res = await api(
    `/api/admin/console/admins/${agentId}/permissions`,
    "PUT",
    { permissions: [...BASELINE, "audit.view"] },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.granted, ["audit.view"]);
  assert.deepEqual(grantsOf(agentId), [...BASELINE, "audit.view"].sort());

  const after = await api("/api/admin/console/audit", "GET", undefined, { cookie: agentAuth.cookie });
  assert.equal(after.status, 200, "same cookie must immediately gain the granted capability");
  assert.ok(effectivePermissionsForAdmin(agentId).includes("audit.view"));
  const audit = getDb()
    .prepare("SELECT detail FROM admin_audit_log WHERE action = 'admin_permissions_changed' ORDER BY id DESC LIMIT 1")
    .get();
  assert.deepEqual(JSON.parse(audit.detail), { granted: ["audit.view"], revoked: [] });
});

test("Owner can revoke a permission and it takes effect without re-login", async () => {
  const res = await api(
    `/api/admin/console/admins/${agentId}/permissions`,
    "PUT",
    { permissions: [...BASELINE] },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).revoked, ["audit.view"]);
  const after = await api("/api/admin/console/audit", "GET", undefined, { cookie: agentAuth.cookie });
  assert.equal(after.status, 403);
  assert.equal(hasPermission(agentId, "audit.view"), false);
});

test("tickets.manage implies every ticket capability", async () => {
  await api(
    `/api/admin/console/admins/${agentId}/permissions`,
    "PUT",
    { permissions: ["tickets.manage"] },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  for (const key of ["tickets.view", "tickets.reply", "tickets.note", "tickets.close"]) {
    assert.equal(hasPermission(agentId, key), true, `${key} not implied`);
  }
  const list = await api("/api/admin/console/tickets", "GET", undefined, { cookie: agentAuth.cookie });
  assert.equal(list.status, 200);
  await api(
    `/api/admin/console/admins/${agentId}/permissions`,
    "PUT",
    { permissions: [...BASELINE] },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
});

test("ordinary Admin cannot grant permissions to self or another Admin", async () => {
  for (const id of [agentId, otherId, 1]) {
    const res = await api(
      `/api/admin/console/admins/${id}/permissions`,
      "PUT",
      { permissions: ["admins.manage", "audit.view"] },
      { cookie: agentAuth.cookie, csrf: agentAuth.csrf }
    );
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, "forbidden");
  }
  assert.deepEqual(grantsOf(agentId).includes("admins.manage"), false);
  assert.deepEqual(grantsOf(otherId).includes("admins.manage"), false);
});

test("Owner account permissions cannot be edited through the grant API", async () => {
  const read = await api("/api/admin/console/admins/1/permissions", "GET", undefined, {
    cookie: ownerAuth.cookie,
  });
  assert.equal(read.status, 409);
  assert.equal((await read.json()).error, "owner_protected");

  const write = await api(
    "/api/admin/console/admins/1/permissions",
    "PUT",
    { permissions: ["tickets.view"] },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(write.status, 409);
  assert.equal((await write.json()).error, "owner_protected");
  assert.equal(effectivePermissionsForAdmin(1).length, 17);
});

test("unknown and owner-only keys cannot be granted", async () => {
  let res = await api(
    `/api/admin/console/admins/${agentId}/permissions`,
    "PUT",
    { permissions: ["not.a.real.key"] },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "permission_unknown");

  res = await api(
    `/api/admin/console/admins/${agentId}/permissions`,
    "PUT",
    { permissions: ["admins.manage"] },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "permission_not_grantable");

  // Even a hand-inserted grant row must not create authority.
  getDb()
    .prepare("INSERT OR IGNORE INTO admin_permission_grants (admin_id, permission_key) VALUES (?, ?)")
    .run(agentId, "admins.manage");
  assert.equal(hasPermission(agentId, "admins.manage"), false);
  const denied = await api("/api/admin/console/admins", "GET", undefined, { cookie: agentAuth.cookie });
  assert.equal(denied.status, 403);
  getDb()
    .prepare("DELETE FROM admin_permission_grants WHERE admin_id = ? AND permission_key = 'admins.manage'")
    .run(agentId);
});

test("request-supplied permission fields never override the database", async () => {
  const res = await api(
    "/api/admin/console/me?permissions=admins.manage&permissions=audit.view",
    "GET",
    undefined,
    { cookie: agentAuth.cookie }
  );
  const body = await res.json();
  assert.ok(!body.permissions.includes("admins.manage"));
  assert.ok(!body.permissions.includes("audit.view"));

  const create = await api(
    "/api/admin/console/admins",
    "POST",
    {
      email: "forged@example.test",
      password: "Forged-Password-1",
      role: "owner",
      permissions: ["admins.manage", "audit.view"],
    },
    { cookie: agentAuth.cookie, csrf: agentAuth.csrf }
  );
  assert.equal(create.status, 403);
});

test("a newly created Admin has no unauthorised capability even with forged fields", async () => {
  const res = await api(
    "/api/admin/console/admins",
    "POST",
    {
      email: "fresh@example.test",
      password: "Fresh-Password-1",
      permissions: ["admins.manage", "audit.view"],
    },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal(created.admin.role, "admin");
  assert.deepEqual(grantsOf(created.admin.id).sort(), [
    "dashboard.view", "email_domains.view", "mail.view",
    "tickets.close", "tickets.note", "tickets.reply", "tickets.view", "users.view",
  ]);
});

test("forced password change closes every protected permission endpoint", async () => {
  const newAdmin = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "forced@example.test", password: "Forced-Password-1" },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(newAdmin.status, 201);
  const session = await login("forced@example.test", "Forced-Password-1");
  assert.equal(session.res.status, 200);
  const tickets = await api("/api/admin/console/tickets", "GET", undefined, { cookie: session.cookie });
  assert.equal(tickets.status, 403);
  assert.equal((await tickets.json()).error, "password_change_required");

  const changed = await api(
    "/api/admin/auth/change-password",
    "POST",
    { currentPassword: "Forced-Password-1", newPassword: "Changed-Password-1" },
    { cookie: session.cookie, csrf: session.csrf }
  );
  assert.equal(changed.status, 200);
  const after = await api("/api/admin/console/tickets", "GET", undefined, { cookie: session.cookie });
  assert.equal(after.status, 200);
});

test("disabled and soft-deleted Admins cannot use previously granted permissions", async () => {
  const targetId = await seedAdmin("disabled-perms@example.test");
  await api(
    `/api/admin/console/admins/${targetId}/permissions`,
    "PUT",
    { permissions: ["audit.view"] },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  const session = await login("disabled-perms@example.test", "Test-Password-1");
  assert.equal((await api("/api/admin/console/audit", "GET", undefined, { cookie: session.cookie })).status, 200);

  let res = await api(
    `/api/admin/console/admins/${targetId}/status`,
    "PATCH",
    { disabled: true },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(res.status, 200);
  assert.equal((await api("/api/admin/console/audit", "GET", undefined, { cookie: session.cookie })).status, 401);

  res = await api(
    `/api/admin/console/admins/${targetId}/status`,
    "PATCH",
    { disabled: false },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(res.status, 200);
  const fresh = await login("disabled-perms@example.test", "Test-Password-1");
  assert.equal((await api("/api/admin/console/audit", "GET", undefined, { cookie: fresh.cookie })).status, 200);

  res = await api(
    `/api/admin/console/admins/${targetId}`,
    "DELETE",
    undefined,
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(res.status, 200);
  assert.equal((await api("/api/admin/console/audit", "GET", undefined, { cookie: fresh.cookie })).status, 401);
  assert.ok(adminRepo.findAdminById(targetId).deleted_at, "soft delete must retain the row");
});

test("session revocation removes the ability to use permissions", async () => {
  const session = await login("disabled-perms@example.test", "Test-Password-1");
  assert.equal(session.res.status, 401, "soft-deleted account cannot sign in");
  const live = await login("other@example.test", "Test-Password-1");
  const res = await api(
    `/api/admin/console/admins/${otherId}/sessions/revoke`,
    "POST",
    undefined,
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(res.status, 200);
  const after = await api("/api/admin/console/tickets", "GET", undefined, { cookie: live.cookie });
  assert.equal(after.status, 401);
});

test("every console read route has an explicit permission policy", async () => {
  const zeroId = await seedAdmin("zero@example.test");
  getDb().prepare("DELETE FROM admin_permission_grants WHERE admin_id = ?").run(zeroId);
  const zero = await login("zero@example.test", "Test-Password-1");
  const protectedPaths = [
    "/api/admin/console/dashboard",
    "/api/admin/console/tickets",
    "/api/admin/console/users",
    "/api/admin/console/mail",
    "/api/admin/console/email-domains",
    "/api/admin/console/admins",
    "/api/admin/console/audit",
  ];
  for (const pathname of protectedPaths) {
    const res = await api(pathname, "GET", undefined, { cookie: zero.cookie });
    assert.equal(res.status, 403, `${pathname} is not protected`);
    assert.equal((await res.json()).error, "forbidden");
  }
  const me = await api("/api/admin/console/me", "GET", undefined, { cookie: zero.cookie });
  assert.equal(me.status, 200);
  assert.deepEqual((await me.json()).permissions, []);
});
