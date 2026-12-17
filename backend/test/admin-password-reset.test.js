/**
 * Phase 1 — password reset invalidates existing sessions.
 *
 * No real email is sent; the reset path is exercised via the service the CLI
 * script calls. The scrypt algorithm is unchanged and secrets never appear in
 * responses or audit details.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-pwreset-"));
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

process.env.DB_PATH = path.join(tmpDir, "pwreset.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";
process.env.LOGIN_MAX_ATTEMPTS_PER_IP = "500";
process.env.LOGIN_MAX_ATTEMPTS_PER_USER = "500";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const { openDatabase } = await import("../src/database/driver/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const { hashPassword } = await import("../src/utils/password.js");
const { resetAdminPassword } = await import("../src/services/adminAuth.js");

const app = createApp();
let server;
let baseUrl;
let adminId;

const OLD_PASSWORD = "Old-Admin-Password-1";
const NEW_PASSWORD = "New-Admin-Password-2";
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  adminId = adminRepo.insertAdminByEmail({
    email: "reset-target@example.test",
    role: "admin",
    displayName: "Reset Target",
    passwordHash: await hashPassword(OLD_PASSWORD),
  });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function cookieFrom(res) {
  const raw = res.headers.get("set-cookie");
  return raw ? raw.split(";")[0] : "";
}

function login(password) {
  return fetch(`${baseUrl}/api/admin/auth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "reset-target@example.test", password }),
  });
}

test("reset invalidates every existing session and both old credentials paths fail", async () => {
  const loginRes = await login(OLD_PASSWORD);
  assert.equal(loginRes.status, 200);
  const cookie = cookieFrom(loginRes);
  assert.ok(cookie.startsWith("nexora_admin="));

  const before = await fetch(`${baseUrl}/api/admin/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(before.status, 200);

  // Also add a second live session to prove ALL sessions are revoked.
  const second = await login(OLD_PASSWORD);
  assert.equal(second.status, 200);
  const secondCookie = cookieFrom(second);

  const result = await resetAdminPassword({
    adminId,
    password: NEW_PASSWORD,
    source: "cli",
  });
  assert.equal(result.sessionsRevoked, 2);

  const after = await fetch(`${baseUrl}/api/admin/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(after.status, 401);
  const afterSecond = await fetch(`${baseUrl}/api/admin/auth/me`, {
    headers: { Cookie: secondCookie },
  });
  assert.equal(afterSecond.status, 401);

  const live = getDb()
    .prepare("SELECT COUNT(*) AS n FROM admin_sessions WHERE admin_id = ? AND revoked_at IS NULL")
    .get(adminId).n;
  assert.equal(live, 0);

  const oldLogin = await login(OLD_PASSWORD);
  assert.equal(oldLogin.status, 401);
  assert.equal((await oldLogin.json()).error, "invalid_credentials");

  const newLogin = await login(NEW_PASSWORD);
  assert.equal(newLogin.status, 200);
  const body = await newLogin.json();
  assert.equal(body.admin.email, "reset-target@example.test");

  const row = adminRepo.findAdminById(adminId);
  assert.match(row.password_hash, /^scrypt\$/);
  assert.ok(!row.password_hash.includes(NEW_PASSWORD));
  assert.ok(!row.password_hash.includes(OLD_PASSWORD));
});

test("reset audit records no password material", () => {
  const rows = getDb()
    .prepare("SELECT action, detail FROM admin_audit_log WHERE action = 'admin_password_reset'")
    .all();
  assert.ok(rows.length >= 1);
  for (const row of rows) {
    const raw = JSON.stringify(row);
    assert.ok(!raw.includes(OLD_PASSWORD));
    assert.ok(!raw.includes(NEW_PASSWORD));
    assert.ok(!raw.includes("scrypt$"));
    const detail = JSON.parse(row.detail);
    assert.equal(detail.method, "cli");
    assert.equal(typeof detail.sessionsRevoked, "number");
  }
});

test("the CLI creates new accounts as ordinary admins, never Owner", () => {
  const cliDb = path.join(tmpDir, "cli-password.db");
  const env = {
    ...process.env,
    DB_PATH: cliDb,
    ADMIN_TOKEN: "",
    NEXORA_ADMIN_PASSWORD: "Cli-Admin-Pass-9",
  };
  const output = execFileSync(
    process.execPath,
    ["scripts/set-admin-password.js", "first-admin@example.test"],
    { cwd: backendRoot, env, encoding: "utf8" }
  );
  assert.match(output, /role:\s+admin/);
  assert.ok(!output.includes("Cli-Admin-Pass-9"));

  // Read the temporary CLI database directly through the project driver.
  const db = openDatabase(cliDb, "auto");
  try {
    const row = db
      .prepare("SELECT role, email, password_hash FROM administrators WHERE email = ?")
      .get("first-admin@example.test");
    assert.equal(row.role, "admin");
    assert.match(row.password_hash, /^scrypt\$/);
    const owners = db.prepare("SELECT COUNT(*) AS n FROM administrators WHERE role = 'owner'").get().n;
    assert.equal(owners, 0);
  } finally {
    db.close();
  }
});
