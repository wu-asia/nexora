/**
 * Phase 6 — user views, administrator whitelist and audit log.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-adminmgmt-"));
process.env.DB_PATH = path.join(tmpDir, "mgmt.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ADMIN_OWNER_EMAIL = "owner@gmail.com";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const { createFeedback } = await import("../src/services/support.js");
const { issueEmailProofToken } = await import("../src/utils/token.js");
const management = await import("../src/services/adminManagement.js");

const app = createApp();
let server;
let baseUrl;
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function makeSession(email, role) {
  let admin = adminRepo.findAdminByEmail(email);
  if (!admin) {
    adminRepo.insertAdminByEmail({ email, role, passwordHash: `random$${'d'.repeat(64)}` });
    admin = adminRepo.findAdminByEmail(email);
  }
  const token = crypto.randomBytes(24).toString("base64url");
  const csrf = crypto.randomBytes(24).toString("base64url");
  const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
  adminRepo.insertSession({
    id: sha256(token), adminId: admin.id, expiresAt: future, maxExpiresAt: future,
    csrfHash: sha256(csrf),
  });
  return { cookie: `nexora_admin=${token}`, csrf, admin };
}

let owner;
let admin;
let ownerHeaders;
let adminHeaders;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  owner = makeSession("owner@gmail.com", "owner");
  admin = makeSession("agent@gmail.com", "admin");
  ownerHeaders = { Cookie: owner.cookie, "X-CSRF-Token": owner.csrf, "Content-Type": "application/json" };
  adminHeaders = { Cookie: admin.cookie, "X-CSRF-Token": admin.csrf, "Content-Type": "application/json" };

  createFeedback({
    type: "question",
    title: "Billing question",
    description: "A sufficiently long description for a support ticket.",
    email: "customer@gmail.com",
    name: "Customer",
    emailProofToken: issueEmailProofToken("customer@gmail.com"),
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function send(pathname, method, body, headers = ownerHeaders) {
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("user views expose only aggregate contact data", async () => {
  const res = await fetch(`${baseUrl}/api/admin/console/users`, {
    headers: { Cookie: admin.cookie },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.total, 1);
  assert.equal(body.users[0].email, "customer@gmail.com");
  assert.equal(body.users[0].ticketCount, 1);
  const text = JSON.stringify(body);
  assert.ok(!text.includes("access_token"));
  assert.ok(!text.includes("code_hash"));

  const history = await fetch(
    `${baseUrl}/api/admin/console/users/${encodeURIComponent("customer@gmail.com")}/history`,
    { headers: { Cookie: admin.cookie } }
  );
  assert.equal(history.status, 200);
  const detail = await history.json();
  assert.equal(detail.tickets.length, 1);
  assert.ok(!JSON.stringify(detail).includes("access_token_hash"));
});

test("only an owner can manage the administrator whitelist", async () => {
  const denied = await fetch(`${baseUrl}/api/admin/console/admins`, {
    headers: { Cookie: admin.cookie },
  });
  assert.equal(denied.status, 403);

  const allowed = await fetch(`${baseUrl}/api/admin/console/admins`, {
    headers: { Cookie: owner.cookie },
  });
  assert.equal(allowed.status, 200);
  const body = await allowed.json();
  assert.ok(body.admins.some((row) => row.email === "owner@gmail.com"));
  assert.ok(!JSON.stringify(body).includes("password_hash"));
});

test("an owner can add an admin, but duplicates are rejected", async () => {
  const created = await send("/api/admin/console/admins", "POST", {
    email: "newadmin@gmail.com",
    displayName: "New Admin",
    role: "admin",
    password: "Initial-Admin-Pass-1",
  });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.admin.role, "admin");
  assert.equal(createdBody.admin.mustChangePassword, true);
  assert.equal(createdBody.initialPassword, "Initial-Admin-Pass-1");

  const duplicate = await send("/api/admin/console/admins", "POST", {
    email: "NEWADMIN@gmail.com",
    password: "Another-Admin-Pass-2",
  });
  assert.equal(duplicate.status, 409);
  assert.equal((await duplicate.json()).error, "admin_exists");
});

test("role changes are owner-only and revoke existing sessions", async () => {
  const denied = await send("/api/admin/console/admins/3/role", "PATCH", { role: "owner" }, adminHeaders);
  assert.equal(denied.status, 403);

  const newAdmin = adminRepo.findAdminByEmail("newadmin@gmail.com");
  makeSession("newadmin@gmail.com", "admin");
  const promoted = await send(`/api/admin/console/admins/${newAdmin.id}/role`, "PATCH", { role: "owner" });
  assert.equal(promoted.status, 200);
  assert.equal((await promoted.json()).admin.role, "owner");

  const sessions = getDb()
    .prepare("SELECT revoked_at FROM admin_sessions WHERE admin_id = ?")
    .all(newAdmin.id);
  assert.ok(sessions.length >= 1);
  assert.ok(sessions.every((row) => row.revoked_at), "all target sessions must be revoked");

  const deniedDelete = await send(`/api/admin/console/admins/${newAdmin.id}`, "DELETE", {}, adminHeaders);
  assert.equal(deniedDelete.status, 403);
  assert.equal((await deniedDelete.json()).error, "forbidden");
});

test("the last owner cannot be demoted or deleted", async () => {
  const otherOwner = adminRepo.findAdminByEmail("newadmin@gmail.com");
  adminRepo.deleteAdmin(otherOwner.id);

  assert.throws(
    () => management.changeAdminRole({ id: owner.admin.id, role: "admin", actorId: null }),
    (error) => error.code === "last_owner"
  );
  assert.throws(
    () => management.removeAdmin({ id: owner.admin.id, actorId: null }),
    (error) => error.code === "last_owner"
  );

  const selfDelete = await send(`/api/admin/console/admins/${owner.admin.id}`, "DELETE", {});
  assert.equal(selfDelete.status, 409);
  // The stronger last-owner rule takes precedence over the self-delete rule.
  assert.equal((await selfDelete.json()).error, "last_owner");
});

test("audit log is owner-only, filterable and free of secrets", async () => {
  const denied = await fetch(`${baseUrl}/api/admin/console/audit`, {
    headers: { Cookie: admin.cookie },
  });
  assert.equal(denied.status, 403);

  const res = await fetch(`${baseUrl}/api/admin/console/audit?action=admin_created`, {
    headers: { Cookie: owner.cookie },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.entries.some((entry) => entry.action === "admin_created"));
  assert.ok(!JSON.stringify(body).includes("password_hash"));
});
