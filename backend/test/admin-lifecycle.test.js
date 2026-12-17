/**
 * Phase 2 — Owner/Admin account lifecycle.
 *
 * Isolated temporary database; every email send is intercepted at the
 * resend.test host and nothing leaves the process. Covers:
 *   - Owner-only account management (ordinary Admins and guests rejected)
 *   - creation of ordinary Admins only, with a one-time initial password
 *   - forced password change for both password and email-code login
 *   - Owner password reset (sessions revoked + forced change re-armed)
 *   - suspend / restore, session revocation, soft delete preserving history
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-adminlife-"));
process.env.DB_PATH = path.join(tmpDir, "lifecycle.db");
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
const { hashPassword } = await import("../src/utils/password.js");
const { createFeedback } = await import("../src/services/support.js");
const { issueEmailProofToken } = await import("../src/utils/token.js");

const app = createApp();
let server;
let baseUrl;

const OWNER_PASSWORD = "Owner-Password-1";
const AGENT_PASSWORD = "Agent-Password-1";

let ownerId;
let agentId;
let ownerAuth;
let agentAuth;
let firstAdminId;
let secondAdminId;
let thirdAdminId;

const sent = [];
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith("https://resend.test/")) {
    return originalFetch(url, options);
  }
  sent.push({ url, options });
  return new Response(JSON.stringify({ id: "test-message-id" }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
};

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function cookieFrom(res) {
  const raw = res.headers.get("set-cookie");
  return raw ? raw.split(";")[0] : "";
}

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
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { res, body, cookie: cookieFrom(res), csrf: body?.csrfToken ?? "" };
}

function lastCode() {
  const body = JSON.parse(sent[sent.length - 1].options.body);
  const match = /login code is: (\d{6})/.exec(body.text);
  return match ? match[1] : null;
}

function seedDirectAdmin({ email, role = "admin", displayName = "Seeded", password }) {
  return hashPassword(password).then((passwordHash) =>
    adminRepo.insertAdminByEmail({ email, role, displayName, passwordHash })
  );
}

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  ownerId = await seedDirectAdmin({
    email: "owner@example.test",
    role: "owner",
    displayName: "Owner",
    password: OWNER_PASSWORD,
  });
  agentId = await seedDirectAdmin({
    email: "agent@example.test",
    role: "admin",
    displayName: "Agent",
    password: AGENT_PASSWORD,
  });
  ownerAuth = await login("owner@example.test", OWNER_PASSWORD);
  assert.equal(ownerAuth.res.status, 200);
  agentAuth = await login("agent@example.test", AGENT_PASSWORD);
  assert.equal(agentAuth.res.status, 200);
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Authorization boundaries
// ---------------------------------------------------------------------------

test("account lifecycle endpoints reject unauthenticated and ordinary-Admin callers", async () => {
  const unauthenticated = [
    ["GET", "/api/admin/console/admins"],
    ["POST", "/api/admin/console/admins"],
    ["GET", `/api/admin/console/admins/${agentId}`],
    ["POST", `/api/admin/console/admins/${agentId}/password`],
    ["PATCH", `/api/admin/console/admins/${agentId}/status`],
    ["POST", `/api/admin/console/admins/${agentId}/sessions/revoke`],
    ["DELETE", `/api/admin/console/admins/${agentId}`],
  ];
  for (const [method, pathname] of unauthenticated) {
    const res = await api(pathname, method, method === "GET" ? undefined : {});
    assert.equal(res.status, 401, `${method} ${pathname} must require a session`);
  }

  for (const [method, pathname, body] of [
    ["GET", "/api/admin/console/admins"],
    ["POST", "/api/admin/console/admins", { email: "new@example.test", password: "Temp-Password-1" }],
    ["GET", `/api/admin/console/admins/${ownerId}`],
    ["POST", `/api/admin/console/admins/${ownerId}/password`, { password: "Temp-Password-1" }],
    ["PATCH", `/api/admin/console/admins/${ownerId}/status`, { disabled: true }],
    ["POST", `/api/admin/console/admins/${ownerId}/sessions/revoke`],
    ["DELETE", `/api/admin/console/admins/${ownerId}`],
    ["PATCH", `/api/admin/console/admins/${ownerId}/role`, { role: "admin" }],
  ]) {
    const res = await api(pathname, method, body, agentAuth);
    assert.equal(res.status, 403, `ordinary Admin ${method} ${pathname} must be forbidden`);
    assert.equal((await res.json()).error, "forbidden");
  }

  // Owner writes without a CSRF token are refused before touching accounts.
  const noCsrf = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "csrf@example.test", password: "Temp-Password-1" },
    { cookie: ownerAuth.cookie }
  );
  assert.equal(noCsrf.status, 403);
  assert.equal((await noCsrf.json()).error, "csrf_failed");
  assert.equal(adminRepo.findAdminByEmail("csrf@example.test"), undefined);
});

// ---------------------------------------------------------------------------
// Creation and forced initial password change
// ---------------------------------------------------------------------------

test("Owner creates an ordinary Admin and the initial password is shown once", async () => {
  const res = await api(
    "/api/admin/console/admins",
    "POST",
    {
      email: "First.Admin@Example.Test",
      username: "First_Admin",
      displayName: "First Admin",
      password: "Initial-Temp-Pass-1",
    },
    ownerAuth
  );
  assert.equal(res.status, 201);
  assert.match(res.headers.get("cache-control") || "", /no-store/i);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.admin.role, "admin");
  assert.equal(body.admin.email, "first.admin@example.test");
  assert.equal(body.admin.mustChangePassword, true);
  assert.equal(body.admin.deleted, false);
  assert.equal(body.initialPassword, "Initial-Temp-Pass-1");
  firstAdminId = body.admin.id;

  const row = adminRepo.findAdminById(firstAdminId);
  assert.equal(row.role, "admin");
  assert.equal(row.must_change_password, 1);
  assert.match(row.password_hash, /^scrypt\$/);
  assert.ok(!row.password_hash.includes("Initial-Temp-Pass-1"));

  // Detail and list never expose password material, nor the initial password.
  const detail = await api(`/api/admin/console/admins/${firstAdminId}`, "GET", undefined, ownerAuth);
  assert.equal(detail.status, 200);
  const detailBody = await detail.json();
  assert.equal(detailBody.admin.mustChangePassword, true);
  assert.equal(typeof detailBody.admin.activeSessions, "number");
  const detailText = JSON.stringify(detailBody);
  assert.ok(!detailText.includes("password_hash"));
  assert.ok(!detailText.includes("Initial-Temp-Pass-1"));

  const list = await api("/api/admin/console/admins", "GET", undefined, ownerAuth);
  assert.equal(list.status, 200);
  const listBody = await list.json();
  assert.ok(listBody.admins.some((admin) => admin.id === firstAdminId));
  assert.ok(!JSON.stringify(listBody).includes("password_hash"));

  // Audit records creation without any password material.
  const auditRows = getDb()
    .prepare("SELECT detail FROM admin_audit_log WHERE action = 'admin_created'")
    .all();
  assert.ok(auditRows.length >= 1);
  for (const auditRow of auditRows) {
    assert.ok(!auditRow.detail.includes("Initial-Temp-Pass-1"));
    assert.ok(!auditRow.detail.includes("scrypt$"));
  }
});

test("creation rejects Owner roles, duplicates and missing passwords", async () => {
  const roleOwner = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "sneaky@example.test", password: "Temp-Password-1", role: "owner" },
    ownerAuth
  );
  assert.equal(roleOwner.status, 403);
  assert.equal((await roleOwner.json()).error, "forbidden");
  assert.equal(adminRepo.findAdminByEmail("sneaky@example.test"), undefined);

  const roleOther = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "sneaky2@example.test", password: "Temp-Password-1", role: "superowner" },
    ownerAuth
  );
  assert.equal(roleOther.status, 403);
  assert.equal(adminRepo.findAdminByEmail("sneaky2@example.test"), undefined);

  const duplicate = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "first.admin@example.test", password: "Temp-Password-2" },
    ownerAuth
  );
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error, "admin_exists");

  const noPassword = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "nopass-lifecycle@example.test" },
    ownerAuth
  );
  assert.equal(noPassword.status, 400);
  assert.equal((await noPassword.json()).error, "validation_failed");
  assert.equal(adminRepo.findAdminByEmail("nopass-lifecycle@example.test"), undefined);
});

test("a new Admin with password login is confined to password change until it succeeds", async () => {
  const auth = await login("first.admin@example.test", "Initial-Temp-Pass-1");
  assert.equal(auth.res.status, 200);
  assert.equal(auth.body.admin.mustChangePassword, true);
  assert.equal(auth.body.admin.role, "admin");

  const me = await api("/api/admin/auth/me", "GET", undefined, auth);
  assert.equal(me.status, 200);
  assert.equal((await me.json()).admin.mustChangePassword, true);

  for (const [pathname, method] of [
    ["/api/admin/console/me", "GET"],
    ["/api/admin/console/tickets", "GET"],
    ["/api/admin/console/email-domains", "GET"],
  ]) {
    const blocked = await api(pathname, method, undefined, auth);
    assert.equal(blocked.status, 403, `${pathname} must be blocked before password change`);
    assert.equal((await blocked.json()).error, "password_change_required");
  }
  const blockedWrite = await api(
    "/api/admin/console/tickets/NX-ANY/status",
    "PATCH",
    { status: "open" },
    auth
  );
  assert.equal(blockedWrite.status, 403);
  assert.equal((await blockedWrite.json()).error, "password_change_required");

  const wrongCurrent = await api(
    "/api/admin/auth/change-password",
    "POST",
    { currentPassword: "not-the-current", newPassword: "Changed-Pass-2" },
    auth
  );
  assert.equal(wrongCurrent.status, 400);
  assert.equal((await wrongCurrent.json()).error, "invalid_current_password");

  const same = await api(
    "/api/admin/auth/change-password",
    "POST",
    { currentPassword: "Initial-Temp-Pass-1", newPassword: "Initial-Temp-Pass-1" },
    auth
  );
  assert.equal(same.status, 400);
  assert.equal((await same.json()).error, "password_reuse");

  const changed = await api(
    "/api/admin/auth/change-password",
    "POST",
    { currentPassword: "Initial-Temp-Pass-1", newPassword: "Changed-Pass-2" },
    auth
  );
  assert.equal(changed.status, 200);
  const changedBody = await changed.json();
  assert.equal(changedBody.admin.mustChangePassword, false);
  assert.equal(typeof changedBody.sessionsRevoked, "number");

  const row = adminRepo.findAdminById(firstAdminId);
  assert.equal(row.must_change_password, 0);
  assert.match(row.password_hash, /^scrypt\$/);
  assert.ok(!row.password_hash.includes("Changed-Pass-2"));

  // The current session is now unrestricted (flag is read live per request).
  const unlocked = await api("/api/admin/console/me", "GET", undefined, auth);
  assert.equal(unlocked.status, 200);
  assert.equal((await unlocked.json()).admin.mustChangePassword, false);

  // Old password no longer signs in; the new one does without a forced change.
  const oldLogin = await login("first.admin@example.test", "Initial-Temp-Pass-1");
  assert.equal(oldLogin.res.status, 401);
  const newLogin = await login("first.admin@example.test", "Changed-Pass-2");
  assert.equal(newLogin.res.status, 200);
  assert.equal(newLogin.body.admin.mustChangePassword, false);
});

test("email verification-code login cannot bypass forced password change", async () => {
  const created = await api(
    "/api/admin/console/admins",
    "POST",
    {
      email: "code.admin@example.test",
      displayName: "Code Admin",
      password: "Code-Temp-Pass-1",
    },
    ownerAuth
  );
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  secondAdminId = createdBody.admin.id;

  const send = await api("/api/admin/auth/send-code", "POST", { email: "code.admin@example.test" });
  assert.equal(send.status, 200);
  const code = lastCode();
  assert.match(code, /^\d{6}$/);

  const verify = await api(
    "/api/admin/auth/verify-code",
    "POST",
    { email: "code.admin@example.test", code }
  );
  assert.equal(verify.status, 200);
  const verifyBody = await verify.json();
  assert.equal(verifyBody.admin.mustChangePassword, true);
  const auth = { cookie: cookieFrom(verify), csrf: verifyBody.csrfToken };

  const me = await api("/api/admin/auth/me", "GET", undefined, auth);
  assert.equal(me.status, 200);
  assert.equal((await me.json()).admin.mustChangePassword, true);

  const blocked = await api("/api/admin/console/me", "GET", undefined, auth);
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error, "password_change_required");

  // The forced change can be completed from the code-proven session.
  const changed = await api(
    "/api/admin/auth/change-password",
    "POST",
    { currentPassword: "Code-Temp-Pass-1", newPassword: "Code-Changed-Pass-2" },
    auth
  );
  assert.equal(changed.status, 200);
  const allowed = await api("/api/admin/console/me", "GET", undefined, auth);
  assert.equal(allowed.status, 200);
  assert.equal((await allowed.json()).admin.mustChangePassword, false);
});

// ---------------------------------------------------------------------------
// Owner password reset, suspend/restore and session revocation
// ---------------------------------------------------------------------------

test("Owner password reset revokes sessions, re-arms forced change and shows the temporary password once", async () => {
  const live = await login("code.admin@example.test", "Code-Changed-Pass-2");
  assert.equal(live.res.status, 200);

  const reset = await api(
    `/api/admin/console/admins/${secondAdminId}/password`,
    "POST",
    { password: "Owner-Reset-Temp-9" },
    ownerAuth
  );
  assert.equal(reset.status, 200);
  assert.match(reset.headers.get("cache-control") || "", /no-store/i);
  const resetBody = await reset.json();
  assert.equal(resetBody.temporaryPassword, "Owner-Reset-Temp-9");
  assert.equal(resetBody.admin.mustChangePassword, true);
  assert.ok(resetBody.sessionsRevoked >= 1);

  const revokedSession = await api("/api/admin/auth/me", "GET", undefined, live);
  assert.equal(revokedSession.status, 401);

  const oldPassword = await login("code.admin@example.test", "Code-Changed-Pass-2");
  assert.equal(oldPassword.res.status, 401);

  const tempLogin = await login("code.admin@example.test", "Owner-Reset-Temp-9");
  assert.equal(tempLogin.res.status, 200);
  assert.equal(tempLogin.body.admin.mustChangePassword, true);
  const blocked = await api("/api/admin/console/me", "GET", undefined, tempLogin);
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error, "password_change_required");

  const stored = adminRepo.findAdminById(secondAdminId);
  assert.match(stored.password_hash, /^scrypt\$/);
  assert.equal(stored.must_change_password, 1);

  const resetAudit = getDb()
    .prepare("SELECT detail FROM admin_audit_log WHERE action = 'admin_password_reset'")
    .all();
  assert.ok(resetAudit.length >= 1);
  for (const row of resetAudit) {
    assert.ok(!row.detail.includes("Owner-Reset-Temp-9"));
    assert.ok(!row.detail.includes("Code-Changed-Pass-2"));
    assert.ok(!row.detail.includes("scrypt$"));
  }
});

test("Owner accounts cannot be reset, suspended, deleted or session-revoked through these endpoints", async () => {
  const secondOwnerId = await seedDirectAdmin({
    email: "owner2@example.test",
    role: "owner",
    displayName: "Owner Two",
    password: "Owner-Two-Pass-1",
  });

  for (const targetId of [ownerId, secondOwnerId]) {
    const reset = await api(
      `/api/admin/console/admins/${targetId}/password`,
      "POST",
      { password: "Try-Reset-Owner-1" },
      ownerAuth
    );
    assert.equal(reset.status, 409);
    assert.equal((await reset.json()).error, "owner_protected");

    const suspend = await api(
      `/api/admin/console/admins/${targetId}/status`,
      "PATCH",
      { disabled: true },
      ownerAuth
    );
    assert.equal(suspend.status, 409);
    assert.equal((await suspend.json()).error, "owner_protected");

    const revoke = await api(
      `/api/admin/console/admins/${targetId}/sessions/revoke`,
      "POST",
      {},
      ownerAuth
    );
    assert.equal(revoke.status, 409);
    assert.equal((await revoke.json()).error, "owner_protected");
  }

  // A second Owner is protected from deletion by the lifecycle operation.
  const deleteOtherOwner = await api(
    `/api/admin/console/admins/${secondOwnerId}`,
    "DELETE",
    undefined,
    ownerAuth
  );
  assert.equal(deleteOtherOwner.status, 409);
  assert.equal((await deleteOtherOwner.json()).error, "owner_protected");

  // Both owners remain active with their original passwords.
  assert.equal(adminRepo.findAdminById(ownerId).disabled, 0);
  assert.equal(adminRepo.findAdminById(secondOwnerId).disabled, 0);
  assert.equal(adminRepo.findAdminById(secondOwnerId).deleted_at, null);
  const stillWorks = await login("owner2@example.test", "Owner-Two-Pass-1");
  assert.equal(stillWorks.res.status, 200);

  // Cleanup the extra owner so later last-owner checks stay unambiguous.
  getDb().prepare("DELETE FROM admin_sessions WHERE admin_id = ?").run(secondOwnerId);
  getDb().prepare("DELETE FROM admin_audit_log WHERE admin_id = ?").run(secondOwnerId);
  adminRepo.deleteAdmin(secondOwnerId);
});

test("suspending an Admin revokes sessions and blocks login; restoring never revives them", async () => {
  const created = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "suspend.admin@example.test", displayName: "Suspend Admin", password: "Suspend-Temp-1" },
    ownerAuth
  );
  assert.equal(created.status, 201);
  thirdAdminId = (await created.json()).admin.id;

  const session = await login("suspend.admin@example.test", "Suspend-Temp-1");
  assert.equal(session.res.status, 200);
  const before = await api("/api/admin/auth/me", "GET", undefined, session);
  assert.equal(before.status, 200);

  const suspended = await api(
    `/api/admin/console/admins/${thirdAdminId}/status`,
    "PATCH",
    { disabled: true },
    ownerAuth
  );
  assert.equal(suspended.status, 200);
  assert.equal((await suspended.json()).admin.disabled, true);

  const stale = await api("/api/admin/auth/me", "GET", undefined, session);
  assert.equal(stale.status, 401);
  const staleLogin = await login("suspend.admin@example.test", "Suspend-Temp-1");
  assert.equal(staleLogin.res.status, 401);
  const send = await api("/api/admin/auth/send-code", "POST", { email: "suspend.admin@example.test" });
  assert.equal(send.status, 404);
  assert.equal((await send.json()).error, "invalid_admin");

  const row = getDb()
    .prepare("SELECT revoked_at FROM admin_sessions WHERE admin_id = ?")
    .all(thirdAdminId);
  assert.ok(row.length >= 1);
  assert.ok(row.every((entry) => entry.revoked_at));

  const restored = await api(
    `/api/admin/console/admins/${thirdAdminId}/status`,
    "PATCH",
    { disabled: false },
    ownerAuth
  );
  assert.equal(restored.status, 200);
  assert.equal((await restored.json()).admin.disabled, false);

  // The pre-suspension session stays revoked after restore.
  const stillStale = await api("/api/admin/auth/me", "GET", undefined, session);
  assert.equal(stillStale.status, 401);
  const revoked = getDb()
    .prepare("SELECT revoked_at FROM admin_sessions WHERE admin_id = ?")
    .all(thirdAdminId);
  assert.ok(revoked.every((entry) => entry.revoked_at));

  // A fresh sign-in works again after restore (still requires password change).
  const fresh = await login("suspend.admin@example.test", "Suspend-Temp-1");
  assert.equal(fresh.res.status, 200);
  assert.equal(fresh.body.admin.mustChangePassword, true);

  const auditActions = getDb()
    .prepare("SELECT action FROM admin_audit_log WHERE target_id = ?")
    .all(String(thirdAdminId))
    .map((entry) => entry.action);
  assert.ok(auditActions.includes("admin_suspended"));
  assert.ok(auditActions.includes("admin_restored"));
});

test("Owner revokes every live session of a target Admin", async () => {
  const created = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "sessions.admin@example.test", displayName: "Sessions Admin", password: "Sessions-Temp-1" },
    ownerAuth
  );
  assert.equal(created.status, 201);
  const id = (await created.json()).admin.id;

  const one = await login("sessions.admin@example.test", "Sessions-Temp-1");
  const two = await login("sessions.admin@example.test", "Sessions-Temp-1");
  assert.equal(one.res.status, 200);
  assert.equal(two.res.status, 200);

  const denied = await api(`/api/admin/console/admins/${id}/sessions/revoke`, "POST", {}, agentAuth);
  assert.equal(denied.status, 403);

  const res = await api(`/api/admin/console/admins/${id}/sessions/revoke`, "POST", {}, ownerAuth);
  assert.equal(res.status, 200);
  assert.ok((await res.json()).sessionsRevoked >= 2);

  for (const session of [one, two]) {
    const after = await api("/api/admin/auth/me", "GET", undefined, session);
    assert.equal(after.status, 401);
  }
  const fresh = await login("sessions.admin@example.test", "Sessions-Temp-1");
  assert.equal(fresh.res.status, 200);
});

test("forced password change still requires CSRF and an allowed Origin", async () => {
  const created = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "csrf.admin@example.test", displayName: "CSRF Admin", password: "Csrf-Temp-Pass-1" },
    ownerAuth
  );
  assert.equal(created.status, 201);
  const id = (await created.json()).admin.id;
  const auth = await login("csrf.admin@example.test", "Csrf-Temp-Pass-1");
  assert.equal(auth.res.status, 200);
  assert.equal(auth.body.admin.mustChangePassword, true);

  const body = { currentPassword: "Csrf-Temp-Pass-1", newPassword: "Csrf-Changed-Pass-2" };

  const noCsrf = await fetch(`${baseUrl}/api/admin/auth/change-password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Cookie: auth.cookie },
    body: JSON.stringify(body),
  });
  assert.equal(noCsrf.status, 403);
  assert.equal((await noCsrf.json()).error, "csrf_failed");

  const badOrigin = await fetch(`${baseUrl}/api/admin/auth/change-password`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: auth.cookie,
      "X-CSRF-Token": auth.csrf,
      Origin: "https://evil.example",
    },
    body: JSON.stringify(body),
  });
  assert.equal(badOrigin.status, 403);
  assert.equal((await badOrigin.json()).error, "csrf_failed");

  // Nothing changed: the account still requires the password change.
  assert.equal(adminRepo.findAdminById(id).must_change_password, 1);

  const allowed = await api("/api/admin/auth/change-password", "POST", body, auth);
  assert.equal(allowed.status, 200);
});

// ---------------------------------------------------------------------------
// Soft delete and historical record preservation
// ---------------------------------------------------------------------------

test("soft-deleting an Admin preserves ticket replies, audit identity and cannot log in", async () => {
  const created = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "history.admin@example.test", displayName: "History Admin", password: "History-Temp-1" },
    ownerAuth
  );
  assert.equal(created.status, 201);
  const historyAdminId = (await created.json()).admin.id;

  // Complete the forced change, then reply to a guest ticket so historical
  // rows reference this administrator.
  const auth = await login("history.admin@example.test", "History-Temp-1");
  assert.equal(auth.res.status, 200);
  const changed = await api(
    "/api/admin/auth/change-password",
    "POST",
    { currentPassword: "History-Temp-1", newPassword: "History-Pass-2" },
    auth
  );
  assert.equal(changed.status, 200);

  const ticket = createFeedback({
    type: "bug",
    title: "History ticket",
    description: "A sufficiently long description for a support ticket.",
    email: "customer@example.test",
    name: "Customer",
    emailProofToken: issueEmailProofToken("customer@example.test"),
  });
  assert.ok(ticket.reference);

  const reply = await api(
    `/api/admin/console/tickets/${encodeURIComponent(ticket.reference)}/reply`,
    "POST",
    { body: "History admin looked into this ticket.", visibility: "public" },
    auth
  );
  assert.equal(reply.status, 200);

  const removed = await api(
    `/api/admin/console/admins/${historyAdminId}`,
    "DELETE",
    undefined,
    ownerAuth
  );
  assert.equal(removed.status, 200);
  const removedBody = await removed.json();
  assert.equal(removedBody.removed, true);
  assert.equal(removedBody.softDeleted, true);
  assert.ok(removedBody.sessionsRevoked >= 1);

  // Row is retained as a soft-deleted tombstone, sessions are revoked.
  const row = adminRepo.findAdminById(historyAdminId);
  assert.ok(row);
  assert.ok(row.deleted_at);
  assert.equal(row.disabled, 1);
  const sessionRows = getDb()
    .prepare("SELECT revoked_at FROM admin_sessions WHERE admin_id = ?")
    .all(historyAdminId);
  assert.ok(sessionRows.length >= 1);
  assert.ok(sessionRows.every((entry) => entry.revoked_at));

  // Deleted Admin cannot authenticate by session, password or email code.
  const stale = await api("/api/admin/auth/me", "GET", undefined, auth);
  assert.equal(stale.status, 401);
  const pw = await login("history.admin@example.test", "History-Pass-2");
  assert.equal(pw.res.status, 401);
  const send = await api("/api/admin/auth/send-code", "POST", { email: "history.admin@example.test" });
  assert.equal(send.status, 404);

  // Default list hides the deleted account; includeDeleted and detail show it.
  const list = await api("/api/admin/console/admins", "GET", undefined, ownerAuth);
  const listBody = await list.json();
  assert.ok(!listBody.admins.some((admin) => admin.id === historyAdminId));
  const withDeleted = await api(
    "/api/admin/console/admins?includeDeleted=1",
    "GET",
    undefined,
    ownerAuth
  );
  const allBody = await withDeleted.json();
  const tombstone = allBody.admins.find((admin) => admin.id === historyAdminId);
  assert.ok(tombstone);
  assert.equal(tombstone.deleted, true);
  assert.ok(tombstone.deletedAt);

  const detail = await api(`/api/admin/console/admins/${historyAdminId}`, "GET", undefined, ownerAuth);
  assert.equal(detail.status, 200);
  const detailBody = await detail.json();
  assert.equal(detailBody.admin.deleted, true);
  assert.equal(detailBody.admin.activeSessions, 0);

  // Ticket reply row keeps its admin_id and the thread still resolves the name.
  const replyRows = getDb()
    .prepare(
      `SELECT r.admin_id, r.body
         FROM feedback_replies r
         JOIN feedback f ON f.id = r.feedback_id
        WHERE f.reference = ? AND r.author_kind = 'admin'`
    )
    .all(ticket.reference);
  assert.ok(replyRows.some((entry) => entry.admin_id === historyAdminId));

  const ticketDetail = await api(
    `/api/admin/console/tickets/${encodeURIComponent(ticket.reference)}`,
    "GET",
    undefined,
    ownerAuth
  );
  assert.equal(ticketDetail.status, 200);
  const ticketBody = await ticketDetail.json();
  const threadEntry = ticketBody.ticket.thread.find(
    (entry) => entry.body === "History admin looked into this ticket."
  );
  assert.ok(threadEntry);
  assert.equal(threadEntry.authorName, "History Admin");

  // Audit log rows from the deleted Admin still resolve an actor name.
  const audit = await api("/api/admin/console/audit?limit=100", "GET", undefined, ownerAuth);
  assert.equal(audit.status, 200);
  const entries = (await audit.json()).entries;
  const changedEntry = entries.find((entry) => entry.action === "admin_password_changed");
  assert.ok(changedEntry);
  assert.notEqual(changedEntry.actor, "Unknown");
  const deletedEntry = entries.find((entry) => entry.action === "admin_deleted");
  assert.ok(deletedEntry);
  assert.equal(deletedEntry.detail.softDeleted, true);
  assert.ok(!JSON.stringify(entries).includes("History-Pass-2"));

  // Creating the same address again is refused (tombstone still owns it).
  const recreate = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "history.admin@example.test", password: "Recreate-Pass-1" },
    ownerAuth
  );
  assert.equal(recreate.status, 409);
  assert.equal((await recreate.json()).error, "admin_exists");
});

test("an ordinary Admin session for an existing account keeps working unchanged", async () => {
  const me = await api("/api/admin/console/me", "GET", undefined, agentAuth);
  assert.equal(me.status, 200);
  const body = await me.json();
  assert.equal(body.admin.role, "admin");
  assert.equal(body.admin.mustChangePassword, false);
  const tickets = await api("/api/admin/console/tickets", "GET", undefined, agentAuth);
  assert.equal(tickets.status, 200);
});
