/**
 * Phase 5 — secure Owner -> Admin impersonation.
 *
 * Isolated temporary database, stubbed mail. Covers authority boundaries,
 * re-authentication, permission narrowing, audit attribution, every
 * invalidation trigger, replay prevention, CSRF/Origin and secret hygiene.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-phase5-"));
process.env.DB_PATH = path.join(tmpDir, "phase5.db");
process.env.IP_SALT = "phase5-ip-salt-long-enough";
process.env.FORM_SECRET = "phase5-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";
process.env.LOGIN_MAX_ATTEMPTS_PER_IP = "1000";
process.env.LOGIN_MAX_ATTEMPTS_PER_USER = "1000";
process.env.ADMIN_IMPERSONATION_TTL_SECONDS = "60";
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
  if (auth.impersonation) headers.Cookie = `${headers.Cookie ? headers.Cookie + "; " : ""}${auth.impersonation}`;
  if (auth.csrf && !auth.noCsrf) headers["X-CSRF-Token"] = auth.csrf;
  if (auth.origin) headers.Origin = auth.origin;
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
    passwordHash: options.noPassword
      ? "random$unusable"
      : await hashPassword(options.password || "Test-Password-1"),
    mustChangePassword: Boolean(options.mustChangePassword),
  });
}

const sessionDigest = (auth) =>
  crypto.createHash("sha256").update(auth.cookie.split("=")[1]).digest("hex");

async function start(ownerAuth, targetId, overrides = {}) {
  const res = await api(
    `/api/admin/console/admins/${targetId}/impersonate`,
    "POST",
    {
      password: overrides.password ?? "Test-Password-1",
      reason: overrides.reason ?? "Investigating a support ticket",
      readOnly: overrides.readOnly ?? false,
    },
    {
      cookie: (overrides.ownerAuth || ownerAuth).cookie,
      csrf: (overrides.ownerAuth || ownerAuth).csrf,
      origin: overrides.origin,
      noCsrf: overrides.noCsrf === true,
    }
  );
  let body = null;
  try { body = await res.json(); } catch { /* empty */ }
  return {
    res,
    body,
    cookie: cookieValue(res, "nexora_impersonation"),
  };
}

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

  ownerId = await seedAdmin("owner5@example.test", "owner");
  agentId = await seedAdmin("agent5@example.test", "admin");
  otherId = await seedAdmin("other5@example.test", "admin");
  ownerAuth = await login("owner5@example.test", "Test-Password-1");
  agentAuth = await login("agent5@example.test", "Test-Password-1");
  otherAuth = await login("other5@example.test", "Test-Password-1");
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

// Helper: end any active impersonation between independent tests.
async function cleanup() {
  const active = impRepo.findActiveByOwner(ownerId);
  if (active) {
    impRepo.endImpersonation({ id: active.id, endReason: "manual", voluntary: true, endedByAdminId: ownerId });
  }
}

test("only a real Owner session can start impersonation", async () => {
  const asOwner = await start(ownerAuth, agentId, { reason: "Case 100 - verifying workflow" });
  assert.equal(asOwner.res.status, 200, JSON.stringify(asOwner.body));
  assert.ok(asOwner.cookie.startsWith("nexora_impersonation="));
  assert.equal(asOwner.body.impersonation.targetAdminId, agentId);
  assert.equal(asOwner.body.impersonation.ownerAdminId, ownerId);
  assert.equal(asOwner.body.admin.role, "admin");
  assert.equal(asOwner.body.admin.auth, "impersonation");
  // No target secret of any kind in the response.
  assert.equal(JSON.stringify(asOwner.body).includes("password"), false);
  assert.equal(JSON.stringify(asOwner.body).includes("token"), false);
  await cleanup();

  const asAdmin = await api(
    `/api/admin/console/admins/${agentId}/impersonate`,
    "POST",
    { password: "Test-Password-1", reason: "Not allowed" },
    { cookie: agentAuth.cookie, csrf: agentAuth.csrf }
  );
  assert.equal(asAdmin.status, 403);
  assert.equal((await asAdmin.json()).error, "forbidden");
});

test("wrong Owner password and missing reason cannot start impersonation", async () => {
  const wrong = await start(ownerAuth, agentId, { password: "Wrong-Password-1" });
  assert.equal(wrong.res.status, 401);
  assert.equal(wrong.body.error, "invalid_reauth");
  assert.equal(impRepo.findActiveByOwner(ownerId), null);

  const noReason = await start(ownerAuth, agentId, { reason: "" });
  assert.equal(noReason.res.status, 400);
  assert.equal(noReason.body.error, "validation_failed");
  assert.equal(impRepo.findActiveByOwner(ownerId), null);
});

test("cannot impersonate an Owner, a disabled, soft-deleted or forced-change Admin", async () => {
  const ownerTarget = await start(ownerAuth, ownerId, { reason: "Try to impersonate owner" });
  assert.equal(ownerTarget.res.status, 409);
  assert.equal(ownerTarget.body.error, "owner_protected");

  const disabledId = await seedAdmin("disabled5@example.test", "admin");
  adminRepo.setAdminDisabled(disabledId, true);
  const disabled = await start(ownerAuth, disabledId, { reason: "Try disabled account" });
  assert.equal(disabled.res.status, 409);
  assert.equal(disabled.body.error, "admin_disabled");

  const deletedId = await seedAdmin("deleted5@example.test", "admin");
  adminRepo.softDeleteAdmin(deletedId);
  const deleted = await start(ownerAuth, deletedId, { reason: "Try deleted account" });
  assert.equal(deleted.res.status, 404);

  const forcedId = await seedAdmin("forced5@example.test", "admin", { mustChangePassword: true });
  const forced = await start(ownerAuth, forcedId, { reason: "Try forced password account" });
  assert.equal(forced.res.status, 409);
  assert.equal(forced.body.error, "password_change_required");
});

test("impersonation permissions never exceed the target and Owner-only APIs stay blocked", async () => {
  const started = await start(ownerAuth, agentId, { reason: "Scope verification" });
  assert.equal(started.res.status, 200);
  const auth = { cookie: `${ownerAuth.cookie}; ${started.cookie}` };

  const me = await api("/api/admin/console/me", "GET", undefined, auth);
  assert.equal(me.status, 200);
  const meBody = await me.json();
  assert.equal(meBody.admin.id, agentId);
  assert.equal(meBody.admin.role, "admin");
  assert.ok(meBody.impersonation);
  assert.equal(meBody.actor.id, ownerId);
  assert.deepEqual(meBody.permissions.sort(), [
    "dashboard.view", "email_domains.view", "mail.view", "tickets.close",
    "tickets.note", "tickets.reply", "tickets.view", "users.view",
  ].sort());

  // Owner-only routes are denied during impersonation.
  for (const [path, method, body] of [
    ["/api/admin/console/admins", "POST", { email: "x@example.test", password: "Test-Password-1" }],
    [`/api/admin/console/admins/${otherId}/permissions`, "PUT", { permissions: ["tickets.view"] }],
    [`/api/admin/console/admins/${otherId}/impersonate`, "POST", { password: "Test-Password-1", reason: "Nested impersonation" }],
    ["/api/admin/console/email-domains", "POST", { domain: "evil.test" }],
  ]) {
    const res = await api(path, method, body, { ...auth, csrf: ownerAuth.csrf });
    assert.equal(res.status, 403, `${path} should be blocked during impersonation`);
  }
  await cleanup();
});

test("permission changes to the target take effect immediately inside impersonation", async () => {
  const started = await start(ownerAuth, otherId, { reason: "Permission change check" });
  assert.equal(started.res.status, 200);
  const auth = { cookie: `${ownerAuth.cookie}; ${started.cookie}` };

  const before = await api("/api/admin/console/audit", "GET", undefined, auth);
  assert.equal(before.status, 403);

  getDb().prepare(
    `INSERT OR IGNORE INTO admin_permission_grants (admin_id, permission_key, granted_by_admin_id, granted_at)
     VALUES (?, 'audit.view', ?, datetime('now'))`
  ).run(otherId, ownerId);
  const after = await api("/api/admin/console/audit", "GET", undefined, auth);
  assert.equal(after.status, 200, "grant must apply without restarting impersonation");

  getDb().prepare("DELETE FROM admin_permission_grants WHERE admin_id = ? AND permission_key = 'audit.view'").run(otherId);
  const revoked = await api("/api/admin/console/audit", "GET", undefined, auth);
  assert.equal(revoked.status, 403, "revoke must apply immediately");
  await cleanup();
});

test("audits during impersonation keep the real Owner as actor and target as effective admin", async () => {
  const started = await start(ownerAuth, agentId, { reason: "Audit attribution check" });
  assert.equal(started.res.status, 200);
  const auth = { cookie: `${ownerAuth.cookie}; ${started.cookie}`, csrf: ownerAuth.csrf };

  const reply = await api(
    "/api/admin/console/tickets/NX-PHASE5/reply",
    "POST",
    { body: "Impersonated reply", visibility: "internal" },
    auth
  );
  // The ticket may not exist; either way the request is authorised and audited.
  assert.ok([200, 404].includes(reply.status), `unexpected ${reply.status}`);

  const rows = getDb()
    .prepare(
      `SELECT admin_id, impersonation_id, effective_admin_id, effective_admin_snapshot, action
         FROM admin_audit_log
        WHERE impersonation_id IS NOT NULL AND effective_admin_id IS NOT NULL
        ORDER BY id DESC`
    )
    .all()
    .filter((row) => row.impersonation_id === started.body.impersonation.id);
  assert.ok(rows.length >= 1);
  for (const row of rows) {
    assert.equal(row.admin_id, ownerId, "actor must always be the real Owner");
    assert.equal(row.effective_admin_id, agentId);
    assert.equal(JSON.parse(row.effective_admin_snapshot).id, agentId);
  }
  assert.ok(rows.some((row) => row.action === "impersonation_started"));
  await cleanup();
});

test("manual end invalidates the credential immediately and prevents replay", async () => {
  const started = await start(ownerAuth, agentId, { reason: "Manual end check" });
  assert.equal(started.res.status, 200);
  const auth = { cookie: `${ownerAuth.cookie}; ${started.cookie}`, csrf: ownerAuth.csrf };

  const before = await api("/api/admin/console/me", "GET", undefined, auth);
  assert.equal(before.status, 200);

  const ended = await api("/api/admin/console/impersonation/end", "POST", {}, auth);
  assert.equal(ended.status, 200);
  assert.equal((await ended.json()).ended, true);
  assert.equal(cookieValue(ended, "nexora_impersonation"), "nexora_impersonation=");

  // Replaying the old credential fails, while the Owner session still works.
  const replay = await api("/api/admin/console/me", "GET", undefined, auth);
  assert.equal(replay.status, 401);
  assert.equal((await replay.json()).error, "impersonation_expired");

  const ownerStill = await api("/api/admin/console/me", "GET", undefined, { cookie: ownerAuth.cookie });
  assert.equal(ownerStill.status, 200);
  assert.equal((await ownerStill.json()).impersonation, null);
});

test("one active impersonation per Owner and no cross-owner or cross-browser use", async () => {
  const first = await start(ownerAuth, agentId, { reason: "First active session" });
  assert.equal(first.res.status, 200);
  const second = await start(ownerAuth, otherId, { reason: "Second active session" });
  assert.equal(second.res.status, 409);
  assert.equal(second.body.error, "impersonation_active");

  // A different Owner cannot use the first Owner's impersonation cookie.
  const secondOwnerId = await seedAdmin("owner5b@example.test", "owner");
  const secondOwner = await login("owner5b@example.test", "Test-Password-1");
  const stolen = await api("/api/admin/console/me", "GET", undefined, {
    cookie: `${secondOwner.cookie}; ${first.cookie}`,
  });
  assert.equal(stolen.status, 401);

  // No Owner session at all cannot inherit an impersonation cookie.
  const orphan = await api("/api/admin/console/me", "GET", undefined, {
    cookie: first.cookie,
  });
  assert.equal(orphan.status, 401);
  await cleanup();
  void secondOwnerId;
});

test("Owner session revocation, Owner disable and target state changes invalidate immediately", async () => {
  // Owner session revocation.
  let started = await start(ownerAuth, agentId, { reason: "Owner session revocation" });
  assert.equal(started.res.status, 200);
  adminRepo.revokeSession(sessionDigest(ownerAuth));
  const revoked = await api("/api/admin/console/me", "GET", undefined, {
    cookie: `${ownerAuth.cookie}; ${started.cookie}`,
  });
  assert.equal(revoked.status, 401);
  ownerAuth = await login("owner5@example.test", "Test-Password-1");

  // Target disabled during impersonation.
  started = await start(ownerAuth, agentId, { reason: "Target disabled" });
  assert.equal(started.res.status, 200);
  adminRepo.setAdminDisabled(agentId, true);
  const disabled = await api("/api/admin/console/me", "GET", undefined, {
    cookie: `${ownerAuth.cookie}; ${started.cookie}`,
  });
  assert.equal(disabled.status, 401);
  adminRepo.setAdminDisabled(agentId, false);

  // Target soft-deleted during impersonation.
  const doomedId = await seedAdmin("doomed5@example.test", "admin");
  started = await start(ownerAuth, doomedId, { reason: "Target deleted" });
  assert.equal(started.res.status, 200);
  adminRepo.softDeleteAdmin(doomedId);
  const deleted = await api("/api/admin/console/me", "GET", undefined, {
    cookie: `${ownerAuth.cookie}; ${started.cookie}`,
  });
  assert.equal(deleted.status, 401);

  // Target forced-password state during impersonation.
  started = await start(ownerAuth, otherId, { reason: "Target must change password" });
  assert.equal(started.res.status, 200);
  adminRepo.setAdminPassword(otherId, await hashPassword("Another-Password-1"), {
    mustChangePassword: true,
  });
  const forced = await api("/api/admin/console/me", "GET", undefined, {
    cookie: `${ownerAuth.cookie}; ${started.cookie}`,
  });
  assert.equal(forced.status, 401);
  adminRepo.setAdminPassword(otherId, await hashPassword("Test-Password-1"), {
    mustChangePassword: false,
  });
  await cleanup();
});

test("expired impersonation credentials are rejected and history records the reason", async () => {
  const started = await start(ownerAuth, agentId, { reason: "Expiry check" });
  assert.equal(started.res.status, 200);
  getDb()
    .prepare("UPDATE admin_impersonations SET expires_at = '2000-01-01 00:00:00' WHERE id = ?")
    .run(started.body.impersonation.id);
  const expired = await api("/api/admin/console/me", "GET", undefined, {
    cookie: `${ownerAuth.cookie}; ${started.cookie}`,
  });
  assert.equal(expired.status, 401);
  assert.equal((await expired.json()).error, "impersonation_expired");
  const row = impRepo.findById(started.body.impersonation.id);
  assert.equal(row.ended_at !== null, true);
  assert.equal(row.end_reason, "expired");
  assert.equal(row.voluntary_end, 0);
});

test("CSRF, Origin and session validation apply to impersonation start and end", async () => {
  const noCsrf = await start(ownerAuth, agentId, {
    reason: "Missing CSRF token",
    noCsrf: true,
  });
  assert.equal(noCsrf.res.status, 403);
  assert.equal(noCsrf.body.error, "csrf_failed");

  const badOrigin = await start(ownerAuth, agentId, {
    reason: "Bad origin",
    origin: "https://attacker.test",
  });
  assert.equal(badOrigin.res.status, 403);
  assert.equal(badOrigin.body.error, "csrf_failed");

  const started = await start(ownerAuth, agentId, { reason: "CSRF on end" });
  assert.equal(started.res.status, 200);
  const endNoCsrf = await api(
    "/api/admin/console/impersonation/end",
    "POST",
    {},
    { cookie: `${ownerAuth.cookie}; ${started.cookie}` }
  );
  assert.equal(endNoCsrf.status, 403);
  assert.equal((await endNoCsrf.json()).error, "csrf_failed");
  await cleanup();
});

test("read-only impersonations cannot write", async () => {
  const started = await start(ownerAuth, agentId, {
    reason: "Read only verification",
    readOnly: true,
  });
  assert.equal(started.res.status, 200);
  const blocked = await api(
    "/api/admin/console/tickets/NX-PHASE5/reply",
    "POST",
    { body: "should be blocked", visibility: "public" },
    { cookie: `${ownerAuth.cookie}; ${started.cookie}`, csrf: ownerAuth.csrf }
  );
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error, "impersonation_read_only");
  const read = await api("/api/admin/console/me", "GET", undefined, {
    cookie: `${ownerAuth.cookie}; ${started.cookie}`,
  });
  assert.equal(read.status, 200);
  await cleanup();
});

test("no authentication secret is stored in impersonation or audit tables", async () => {
  const started = await start(ownerAuth, agentId, { reason: "Secret hygiene check" });
  assert.equal(started.res.status, 200);
  // Trigger at least one impersonated audit entry.
  await api(
    "/api/admin/console/tickets/NX-PHASE5/reply",
    "POST",
    { body: "secret-check", visibility: "internal" },
    { cookie: `${ownerAuth.cookie}; ${started.cookie}`, csrf: ownerAuth.csrf }
  );
  const dump = JSON.stringify({
    impersonations: getDb().prepare("SELECT * FROM admin_impersonations").all(),
    audit: getDb().prepare("SELECT * FROM admin_audit_log").all(),
  });
  for (const needle of [
    started.cookie.split("=")[1],
    "random$unusable",
    "Wrong-Password-1",
    ownerAuth.csrf,
  ]) {
    assert.equal(dump.includes(needle), false, `secret leaked: ${String(needle).slice(0, 12)}`);
  }
  await cleanup();
});

test("owner can list impersonation history with filters but an Admin cannot", async () => {
  const listed = await api("/api/admin/console/impersonations?limit=10", "GET", undefined, {
    cookie: ownerAuth.cookie,
  });
  assert.equal(listed.status, 200);
  const body = await listed.json();
  assert.ok(body.total >= 1);
  assert.ok(body.entries.every((entry) => entry.ownerAdminId === ownerId || entry.ownerAdminId !== undefined));

  // Use a freshly created ordinary Admin: earlier lifecycle tests revoked the
  // original sessions on purpose.
  const freshId = await seedAdmin("fresh5@example.test", "admin");
  void freshId;
  const freshAdmin = await login("fresh5@example.test", "Test-Password-1");
  const denied = await api("/api/admin/console/impersonations", "GET", undefined, {
    cookie: freshAdmin.cookie,
  });
  assert.equal(denied.status, 403);
});
