/**
 * Phase 4 — login history, operation audit and session management.
 *
 * Isolated temporary database; mail is stubbed. Tests verify that the privacy
 * boundary is enforced server-side even when query parameters or session ids
 * are forged, that revocation is immediate, and that no authentication secret
 * is persisted in the new trails.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-phase4-"));
process.env.DB_PATH = path.join(tmpDir, "phase4.db");
process.env.IP_SALT = "phase4-ip-salt-long-enough";
process.env.FORM_SECRET = "phase4-form-secret-long-enough";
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

const cookieFrom = (res) => {
  const raw = res.headers.get("set-cookie");
  return raw ? raw.split(";")[0] : "";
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
  return { res, body, cookie: cookieFrom(res), csrf: body?.csrfToken ?? "" };
}

async function seedAdmin(email, role = "admin") {
  return adminRepo.insertAdminByEmail({
    email,
    role,
    displayName: email.split("@")[0],
    passwordHash: await hashPassword("Test-Password-1"),
  });
}

const sessionDigest = (auth) =>
  crypto.createHash("sha256").update(auth.cookie.split("=")[1]).digest("hex");

const historyRows = (adminId) =>
  getDb()
    .prepare("SELECT * FROM admin_login_history WHERE admin_id = ? ORDER BY id")
    .all(adminId);

let ownerAuth;
let agentAuth;
let otherAuth;
let ownerId;
let agentId;
let otherId;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  ownerId = await seedAdmin("owner@example.test", "owner");
  agentId = await seedAdmin("agent@example.test", "admin");
  otherId = await seedAdmin("other@example.test", "admin");
  ownerAuth = await login("owner@example.test", "Test-Password-1");
  agentAuth = await login("agent@example.test", "Test-Password-1");
  otherAuth = await login("other@example.test", "Test-Password-1");
  assert.equal(ownerAuth.res.status, 200);
  assert.equal(agentAuth.res.status, 200);
  assert.equal(otherAuth.res.status, 200);
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("an ordinary Admin sees only their own login history and audit rows", async () => {
  // audit.view is deliberately granted; it must not widen the data scope.
  getDb()
    .prepare(
      `INSERT OR IGNORE INTO admin_permission_grants (admin_id, permission_key, granted_at)
       VALUES (?, 'audit.view', datetime('now'))`
    )
    .run(agentId);

  const history = await api("/api/admin/console/login-history", "GET", undefined, {
    cookie: agentAuth.cookie,
  });
  assert.equal(history.status, 200);
  const historyBody = await history.json();
  assert.equal(historyBody.scope, "self");
  assert.ok(historyBody.entries.length > 0);
  assert.ok(historyBody.entries.every((entry) => entry.adminId === agentId));

  const audit = await api("/api/admin/console/audit", "GET", undefined, {
    cookie: agentAuth.cookie,
  });
  assert.equal(audit.status, 200);
  const auditBody = await audit.json();
  assert.equal(auditBody.scope, "self");
  assert.ok(auditBody.entries.every((entry) => entry.actorId === agentId || entry.actorId === null));

  const forgedAudit = await api(
    `/api/admin/console/audit?adminId=${otherId}`,
    "GET",
    undefined,
    { cookie: agentAuth.cookie }
  );
  assert.equal(forgedAudit.status, 403);
  assert.equal((await forgedAudit.json()).error, "forbidden");
});

test("forged admin ids and pagination cannot widen a self-scoped query", async () => {
  for (const pathname of [
    `/api/admin/console/login-history?adminId=${otherId}&limit=100&offset=0`,
    `/api/admin/console/login-history?adminId=${ownerId}&result=success`,
    `/api/admin/console/sessions?adminId=${otherId}&status=all`,
    `/api/admin/console/audit?targetId=${otherId}`,
  ]) {
    const res = await api(pathname, "GET", undefined, { cookie: agentAuth.cookie });
    assert.equal(res.status, 403, pathname);
    assert.equal((await res.json()).error, "forbidden");
  }
  const own = await api(
    "/api/admin/console/login-history?adminId=" +
      `${agentId}&event=login_success&result=success&limit=1&offset=0`,
    "GET",
    undefined,
    { cookie: agentAuth.cookie }
  );
  assert.equal(own.status, 200);
  const body = await own.json();
  assert.equal(body.limit, 1);
  assert.ok(body.entries.length <= 1);
  assert.ok(body.entries.every((entry) => entry.adminId === agentId));
});

test("an ordinary Admin cannot revoke another Admin or an Owner session", async () => {
  for (const target of [sessionDigest(otherAuth), sessionDigest(ownerAuth)]) {
    const res = await api(
      `/api/admin/console/sessions/${target}/revoke`,
      "POST",
      {},
      { cookie: agentAuth.cookie, csrf: agentAuth.csrf }
    );
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error, "forbidden");
  }
  const stillAlive = await api("/api/admin/auth/me", "GET", undefined, {
    cookie: otherAuth.cookie,
  });
  assert.equal(stillAlive.status, 200);

  const failureAudit = await api(
    `/api/admin/console/audit?adminId=${agentId}&action=admin_session_revoked_failed`,
    "GET",
    undefined,
    { cookie: ownerAuth.cookie }
  );
  assert.equal(failureAudit.status, 200);
  const failures = await failureAudit.json();
  assert.ok(failures.entries.length > 0);
  assert.ok(failures.entries.every((entry) => entry.outcome === "failure"));
});

test("an ordinary Admin can revoke their own session and it dies immediately", async () => {
  const res = await api(
    `/api/admin/console/sessions/${sessionDigest(agentAuth)}/revoke`,
    "POST",
    {},
    { cookie: agentAuth.cookie, csrf: agentAuth.csrf }
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).revoked, true);

  const after = await api("/api/admin/auth/me", "GET", undefined, {
    cookie: agentAuth.cookie,
  });
  assert.equal(after.status, 401);
  const rows = historyRows(agentId);
  assert.ok(rows.some((row) => row.event === "session_revoked" && row.result === "revoked"));
});

test("failed password attempts are recorded without the submitted password", async () => {
  const wrong = await login("agent@example.test", "Wrong-Password-999");
  assert.equal(wrong.res.status, 401);

  const res = await api(
    `/api/admin/console/login-history?adminId=${agentId}&event=login_failure&result=failure`,
    "GET",
    undefined,
    { cookie: ownerAuth.cookie }
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.entries.some((entry) => entry.reason === "invalid_credentials"));
  const raw = JSON.stringify(historyRows(agentId));
  assert.ok(!raw.includes("Wrong-Password-999"));
  assert.ok(!raw.includes("Test-Password-1"));
});

test("Owner sees a target Admin's full history and can revoke a specific session", async () => {
  const full = await api(
    `/api/admin/console/login-history?adminId=${agentId}&status=all&limit=100&offset=0`,
    "GET",
    undefined,
    { cookie: ownerAuth.cookie }
  );
  assert.equal(full.status, 200);
  const body = await full.json();
  assert.equal(body.scope, "all");
  assert.ok(body.entries.length >= 3);
  assert.ok(body.entries.every((entry) => entry.adminId === agentId));

  const reauth = await login("agent@example.test", "Test-Password-1");
  assert.equal(reauth.res.status, 200);
  const res = await api(
    `/api/admin/console/sessions/${sessionDigest(reauth)}/revoke`,
    "POST",
    {},
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).revoked, true);

  const doomed = await api("/api/admin/auth/me", "GET", undefined, {
    cookie: reauth.cookie,
  });
  assert.equal(doomed.status, 401);

  const withStatus = await api(
    `/api/admin/console/sessions?adminId=${agentId}&status=revoked&limit=100`,
    "GET",
    undefined,
    { cookie: ownerAuth.cookie }
  );
  assert.equal(withStatus.status, 200);
  const sessions = await withStatus.json();
  assert.ok(sessions.sessions.length >= 2);
  assert.ok(sessions.sessions.every((session) => session.status === "revoked"));
});

test("Owner sessions cannot be revoked through session management", async () => {
  const res = await api(
    `/api/admin/console/sessions/${sessionDigest(ownerAuth)}/revoke`,
    "POST",
    {},
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(res.status, 409);
  assert.equal((await res.json()).error, "owner_protected");
  const alive = await api("/api/admin/auth/me", "GET", undefined, {
    cookie: ownerAuth.cookie,
  });
  assert.equal(alive.status, 200);
});

test("suspend, restore and forced password change stay enforced and are recorded", async () => {
  const created = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "lifecycle@example.test", password: "Initial-Password-1" },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(created.status, 201);
  const id = (await created.json()).admin.id;
  const initial = await login("lifecycle@example.test", "Initial-Password-1");
  assert.equal(initial.res.status, 200);
  const gated = await api("/api/admin/console/me", "GET", undefined, {
    cookie: initial.cookie,
  });
  assert.equal(gated.status, 403);
  assert.equal((await gated.json()).error, "password_change_required");

  const changed = await api(
    "/api/admin/auth/change-password",
    "POST",
    { currentPassword: "Initial-Password-1", newPassword: "Changed-Password-1" },
    { cookie: initial.cookie, csrf: initial.csrf }
  );
  assert.equal(changed.status, 200);
  const ungated = await api("/api/admin/console/me", "GET", undefined, {
    cookie: initial.cookie,
  });
  assert.equal(ungated.status, 200);

  const suspended = await api(
    `/api/admin/console/admins/${id}/status`,
    "PATCH",
    { disabled: true },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(suspended.status, 200);
  assert.equal(
    (await api("/api/admin/auth/me", "GET", undefined, { cookie: initial.cookie })).status,
    401
  );
  assert.equal((await login("lifecycle@example.test", "Changed-Password-1")).res.status, 401);

  const restored = await api(
    `/api/admin/console/admins/${id}/status`,
    "PATCH",
    { disabled: false },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(restored.status, 200);
  assert.equal(
    (await api("/api/admin/auth/me", "GET", undefined, { cookie: initial.cookie })).status,
    401,
    "restoring an account must not revive revoked sessions"
  );
  assert.equal((await login("lifecycle@example.test", "Changed-Password-1")).res.status, 200);

  const events = historyRows(id).map((row) => row.event);
  assert.ok(events.includes("password_changed"));
  assert.ok(events.includes("account_suspended"));
  assert.ok(events.includes("account_restored"));
});

test("soft-deleted Admin keeps identifiable audit and login history", async () => {
  const created = await api(
    "/api/admin/console/admins",
    "POST",
    { email: "deleted@example.test", displayName: "History Admin", password: "Delete-Password-1" },
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(created.status, 201);
  const id = (await created.json()).admin.id;
  const session = await login("deleted@example.test", "Delete-Password-1");
  assert.equal(session.res.status, 200);

  const removed = await api(
    `/api/admin/console/admins/${id}`,
    "DELETE",
    undefined,
    { cookie: ownerAuth.cookie, csrf: ownerAuth.csrf }
  );
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).softDeleted, true);
  assert.equal(
    (await api("/api/admin/auth/me", "GET", undefined, { cookie: session.cookie })).status,
    401
  );

  const history = await api(
    `/api/admin/console/login-history?adminId=${id}&limit=100`,
    "GET",
    undefined,
    { cookie: ownerAuth.cookie }
  );
  assert.equal(history.status, 200);
  const historyBody = await history.json();
  assert.ok(historyBody.entries.length > 0);
  assert.ok(
    historyBody.entries.some(
      (entry) => entry.admin?.displayName === "History Admin" && entry.admin?.email === "deleted@example.test"
    )
  );

  const audit = await api(
    `/api/admin/console/audit?targetId=${id}&limit=100`,
    "GET",
    undefined,
    { cookie: ownerAuth.cookie }
  );
  assert.equal(audit.status, 200);
  const auditBody = await audit.json();
  const deletion = auditBody.entries.find((entry) => entry.action === "admin_deleted");
  assert.ok(deletion);
  assert.equal(deletion.outcome, "success");
  assert.equal(deletion.targetSnapshot.email, "deleted@example.test");
  assert.equal(deletion.targetSnapshot.displayName, "History Admin");
});

test("audit and login-history tables contain no authentication secrets", async () => {
  const raw = JSON.stringify({
    audit: getDb().prepare("SELECT * FROM admin_audit_log").all(),
    login: getDb().prepare("SELECT * FROM admin_login_history").all(),
  });
  for (const secret of [
    "Test-Password-1",
    "Wrong-Password-999",
    "Initial-Password-1",
    "Changed-Password-1",
    "Delete-Password-1",
    ownerAuth.csrf,
    otherAuth.csrf,
    ownerAuth.cookie,
    agentAuth.cookie,
  ]) {
    assert.ok(!raw.includes(secret), `secret leaked to history: ${secret}`);
  }
  for (const row of getDb().prepare("SELECT detail FROM admin_login_history WHERE detail IS NOT NULL").all()) {
    assert.ok(!/(password|csrf|token|code)/i.test(row.detail || ""), row.detail);
  }
});
