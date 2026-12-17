/**
 * Phase 1 — explicitly enabled legacy ADMIN_TOKEN remains a separate,
 * non-console channel: it never becomes an Owner/Admin identity and cannot
 * bypass role, CSRF or Origin protections on console routes.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-tokenenabled-"));
process.env.DB_PATH = path.join(tmpDir, "token-enabled.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "explicit-legacy-token";
process.env.ADMIN_TOKEN_ENABLED = "true";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { closeDb } = await import("../src/database/index.js");
const { config } = await import("../src/config/index.js");
const adminRepo = await import("../src/repositories/admins.js");

const app = createApp();
let server;
let baseUrl;
let owner;
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const id = adminRepo.insertAdminByEmail({
    email: "owner@example.test",
    role: "owner",
    displayName: "Owner",
    passwordHash: `random$${"e".repeat(64)}`,
  });
  owner = adminRepo.findAdminById(id);
  const token = crypto.randomBytes(24).toString("base64url");
  const csrf = crypto.randomBytes(24).toString("base64url");
  const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
  adminRepo.insertSession({
    id: sha256(token),
    adminId: owner.id,
    expiresAt: future,
    maxExpiresAt: future,
    csrfHash: sha256(csrf),
  });
  globalThis.__ownerCookie = `nexora_admin=${token}`;
  globalThis.__ownerCsrf = csrf;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

const AUTH = "Bearer explicit-legacy-token";

test("explicit opt-in enables the legacy contact-message channel only", async () => {
  assert.equal(config.legacyAdminTokenEnabled, true);
  const res = await fetch(`${baseUrl}/api/admin/messages`, {
    headers: { Authorization: AUTH },
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ok, true);
});

test("legacy bearer cannot access any console or auth session endpoint", async () => {
  const paths = [
    ["GET", "/api/admin/auth/me"],
    ["GET", "/api/admin/console/me"],
    ["GET", "/api/admin/console/dashboard"],
    ["GET", "/api/admin/console/admins"],
    ["GET", "/api/admin/console/audit"],
    ["POST", "/api/admin/console/email-domains"],
    ["POST", "/api/admin/console/admins"],
    ["PATCH", "/api/admin/console/mail/policy"],
  ];
  for (const [method, pathname] of paths) {
    const res = await fetch(`${baseUrl}${pathname}`, {
      method,
      headers: {
        Authorization: AUTH,
        "Content-Type": "application/json",
        Origin: "https://evil.example",
      },
      body: method === "GET" ? undefined : JSON.stringify({}),
    });
    assert.equal(res.status, 401, `${method} ${pathname} accepted the legacy token`);
    assert.equal((await res.json()).error, "unauthorized");
  }
});

test("a real Owner session can still perform CSRF-protected writes", async () => {
  const res = await fetch(`${baseUrl}/api/admin/console/email-domains`, {
    method: "POST",
    headers: {
      Cookie: globalThis.__ownerCookie,
      "X-CSRF-Token": globalThis.__ownerCsrf,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ domain: "owner-ok.test" }),
  });
  assert.equal(res.status, 201);
  assert.equal((await res.json()).domain.domain, "owner-ok.test");
});

test("legacy bearer cannot perform Owner writes even with a CSRF-like header", async () => {
  const res = await fetch(`${baseUrl}/api/admin/console/email-domains`, {
    method: "POST",
    headers: {
      Authorization: AUTH,
      "Content-Type": "application/json",
      "X-CSRF-Token": "anything",
    },
    body: JSON.stringify({ domain: "bearer-write.test" }),
  });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, "unauthorized");
});

test("legitimate Owner sessions keep working alongside the legacy channel", async () => {
  const res = await fetch(`${baseUrl}/api/admin/console/admins`, {
    headers: { Cookie: globalThis.__ownerCookie },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.ok(body.admins.some((row) => row.email === "owner@example.test"));

  // A real Owner session write still needs CSRF; bearer does not bypass it.
  const noCsrf = await fetch(`${baseUrl}/api/admin/console/email-domains`, {
    method: "POST",
    headers: { Cookie: globalThis.__ownerCookie, "Content-Type": "application/json" },
    body: JSON.stringify({ domain: "owner-csrf.test" }),
  });
  assert.equal(noCsrf.status, 403);
  assert.equal((await noCsrf.json()).error, "csrf_failed");
});
