/**
 * Phase 1 — disabled administrator enforcement.
 *
 * Covers: disabled accounts cannot sign in (password or code request), existing
 * sessions are rejected and revoked on suspension, restoring never revives a
 * revoked session, and only an Owner can change Admin status (Owner accounts
 * can never be suspended).
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-admindisabled-"));
process.env.DB_PATH = path.join(tmpDir, "disabled-account.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";
process.env.LOGIN_MAX_ATTEMPTS_PER_IP = "500";
process.env.LOGIN_MAX_ATTEMPTS_PER_USER = "500";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const management = await import("../src/services/adminManagement.js");
const { hashPassword } = await import("../src/utils/password.js");

const app = createApp();
let server;
let baseUrl;
let ownerId;
let secondOwnerId;
let targetId;
let agentId;

const PASSWORD = "Disabled-Account-Pass-1";
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  ownerId = adminRepo.insertAdminByEmail({
    email: "owner@example.test",
    role: "owner",
    passwordHash: `random$${"f".repeat(64)}`,
    displayName: "Owner",
  });
  secondOwnerId = adminRepo.insertAdminByEmail({
    email: "owner2@example.test",
    role: "owner",
    passwordHash: `random$${"f".repeat(64)}`,
    displayName: "Owner 2",
  });
  targetId = adminRepo.insertAdminByEmail({
    email: "target@example.test",
    role: "admin",
    // Usable scrypt hash so password login can be checked before/after.
    passwordHash: await hashPassword(PASSWORD),
    displayName: "Target",
  });
  agentId = adminRepo.insertAdminByEmail({
    email: "agent@example.test",
    role: "admin",
    passwordHash: `random$${"f".repeat(64)}`,
    displayName: "Agent",
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function insertSession(adminId) {
  const token = crypto.randomBytes(24).toString("base64url");
  const csrf = crypto.randomBytes(24).toString("base64url");
  const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
  adminRepo.insertSession({
    id: sha256(token),
    adminId,
    expiresAt: future,
    maxExpiresAt: future,
    csrfHash: sha256(csrf),
  });
  return { token, cookie: `nexora_admin=${token}`, csrf };
}

test("only an Owner can change an administrator's status", () => {
  assert.throws(
    () => management.setAdministratorDisabled({ id: targetId, disabled: true, actorId: agentId }),
    (error) => error.code === "forbidden" && error.status === 403
  );
  assert.equal(adminRepo.findAdminById(targetId).disabled, 0);

  assert.throws(
    () => management.setAdministratorDisabled({ id: targetId, disabled: true, actorId: null }),
    (error) => error.code === "forbidden" && error.status === 403
  );
  assert.equal(adminRepo.findAdminById(targetId).disabled, 0);
});

test("Owner accounts cannot be disabled, even by an Owner", () => {
  for (const target of [ownerId, secondOwnerId]) {
    assert.throws(
      () => management.setAdministratorDisabled({ id: target, disabled: true, actorId: ownerId }),
      (error) => error.code === "owner_protected" && error.status === 409
    );
    assert.equal(adminRepo.findAdminById(target).disabled, 0);
  }
});

test("suspending an Admin revokes existing sessions and blocks login", async () => {
  const session = insertSession(targetId);
  const before = await fetch(`${baseUrl}/api/admin/auth/me`, {
    headers: { Cookie: session.cookie },
  });
  assert.equal(before.status, 200);

  const result = management.setAdministratorDisabled({
    id: targetId,
    disabled: true,
    actorId: ownerId,
  });
  assert.equal(result.disabled, true);

  const row = getDb()
    .prepare("SELECT revoked_at FROM admin_sessions WHERE id = ?")
    .get(sha256(session.token));
  assert.ok(row.revoked_at, "suspension must set revoked_at");

  const after = await fetch(`${baseUrl}/api/admin/auth/me`, {
    headers: { Cookie: session.cookie },
  });
  assert.equal(after.status, 401);

  const pwd = await fetch(`${baseUrl}/api/admin/auth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "target@example.test", password: PASSWORD }),
  });
  assert.equal(pwd.status, 401);

  const code = await fetch(`${baseUrl}/api/admin/auth/send-code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "target@example.test" }),
  });
  assert.equal(code.status, 404);
  assert.equal((await code.json()).error, "invalid_admin");

  const verify = await fetch(`${baseUrl}/api/admin/auth/verify-code`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "target@example.test", code: "123456" }),
  });
  assert.equal(verify.status, 404);
  assert.equal((await verify.json()).error, "invalid_admin");
});

test("restoring an Admin does not restore the revoked session", async () => {
  const session = insertSession(targetId);
  // Disable then restore.
  management.setAdministratorDisabled({ id: targetId, disabled: true, actorId: ownerId });
  management.setAdministratorDisabled({ id: targetId, disabled: false, actorId: ownerId });

  const old = await fetch(`${baseUrl}/api/admin/auth/me`, {
    headers: { Cookie: session.cookie },
  });
  assert.equal(old.status, 401);

  const row = getDb()
    .prepare("SELECT revoked_at FROM admin_sessions WHERE id = ?")
    .get(sha256(session.token));
  assert.ok(row.revoked_at, "revoked_at must survive restore");

  // Password login works again after restore, but the old cookie stays dead.
  const restoredLogin = await fetch(`${baseUrl}/api/admin/auth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "target@example.test", password: PASSWORD }),
  });
  assert.equal(restoredLogin.status, 200);

  // A fresh session works after restore.
  const fresh = insertSession(targetId);
  const ok = await fetch(`${baseUrl}/api/admin/auth/me`, {
    headers: { Cookie: fresh.cookie },
  });
  assert.equal(ok.status, 200);
});
