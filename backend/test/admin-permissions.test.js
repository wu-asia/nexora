/**
 * Phase 2 — server-side permission boundaries.
 * Roles come from the database session, never from a request field.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-adminroles-"));
process.env.DB_PATH = path.join(tmpDir, "roles.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "break-glass-token-for-tests";
// Explicitly enabled legacy contact-message bearer channel: it must still
// never be accepted as a console administrator identity.
process.env.ADMIN_TOKEN_ENABLED = "true";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");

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
      displayName: role,
      passwordHash: `random$${'a'.repeat(64)}`,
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

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function get(pathname, headers = {}) {
  return fetch(`${baseUrl}${pathname}`, { headers });
}

test("console data is unavailable without a session", async () => {
  const res = await get("/api/admin/console/me");
  assert.equal(res.status, 401);
});

test("an admin role cannot manage administrators", async () => {
  const { cookie } = makeSession("admin@example.test", "admin");
  const me = await get("/api/admin/console/me", { Cookie: cookie });
  assert.equal(me.status, 200);
  const body = await me.json();
  assert.equal(body.admin.role, "admin");
  assert.ok(Array.isArray(body.permissions));
  assert.ok(!body.permissions.includes("admins.view"));
  assert.ok(body.permissions.includes("tickets.view"));

  const admins = await get("/api/admin/console/admins", { Cookie: cookie });
  assert.equal(admins.status, 403);
  assert.equal((await admins.json()).error, "forbidden");
});

test("an owner role receives owner capabilities", async () => {
  const { cookie } = makeSession("owner@example.test", "owner");
  const res = await get("/api/admin/console/me", { Cookie: cookie });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.admin.role, "owner");
  assert.ok(Array.isArray(body.permissions));
  assert.ok(body.permissions.includes("admins.manage"));
  assert.ok(body.permissions.includes("audit.view"));
});

test("the legacy ADMIN_TOKEN cannot obtain any console or auth principal", async () => {
  const auth = "Bearer break-glass-token-for-tests";

  for (const pathname of ["/api/admin/auth/me", "/api/admin/console/me"]) {
    const res = await get(pathname, { Authorization: auth });
    assert.equal(res.status, 401, `${pathname} accepted the legacy token`);
    assert.equal((await res.json()).error, "unauthorized");
  }
});

test("the legacy ADMIN_TOKEN cannot reach Owner-only console routes", async () => {
  const auth = "Bearer break-glass-token-for-tests";

  for (const pathname of [
    "/api/admin/console/admins",
    "/api/admin/console/audit",
    "/api/admin/console/email-domains",
    "/api/admin/console/tickets",
  ]) {
    const res = await get(pathname, { Authorization: auth });
    assert.equal(res.status, 401, `${pathname} accepted the legacy token`);
  }

  const write = await fetch(`${baseUrl}/api/admin/console/email-domains`, {
    method: "POST",
    headers: { Authorization: auth, "Content-Type": "application/json" },
    body: JSON.stringify({ domain: "bearer.test" }),
  });
  assert.equal(write.status, 401);
  assert.equal((await write.json()).error, "unauthorized");
});

test("the legacy token only serves the legacy contact-message routes", async () => {
  const denied = await get("/api/admin/messages");
  assert.equal(denied.status, 401);

  const allowed = await get("/api/admin/messages", {
    Authorization: "Bearer break-glass-token-for-tests",
  });
  assert.equal(allowed.status, 200);
  const body = await allowed.json();
  assert.equal(body.ok, true);
});

test("a disabled administrator session is rejected", async () => {
  const { cookie } = makeSession("disabled@example.test", "admin");
  const admin = adminRepo.findAdminByEmail("disabled@example.test");
  adminRepo.setAdminDisabled(admin.id, true);
  const res = await get("/api/admin/console/me", { Cookie: cookie });
  assert.equal(res.status, 401);
});
