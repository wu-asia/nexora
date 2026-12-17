/**
 * Phase 5 — email policy management and enforcement.
 * Mail transport is stubbed; no real email is sent.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-adminmail-"));
process.env.DB_PATH = path.join(tmpDir, "mail.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ADMIN_OWNER_EMAIL = "owner@gmail.com";
process.env.RESEND_API_KEY = "re_test_key_not_a_real_secret";
process.env.RESEND_FROM_EMAIL = "Nexora <respond@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const policyRepo = await import("../src/repositories/emailPolicy.js");

const app = createApp();
let server;
let baseUrl;
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const originalFetch = globalThis.fetch;
globalThis.fetch = async (url, options) => {
  if (!String(url).startsWith("https://resend.test/")) return originalFetch(url, options);
  return new Response(JSON.stringify({ id: "test-id" }), { status: 200 });
};

function makeSession(email, role) {
  let admin = adminRepo.findAdminByEmail(email);
  if (!admin) {
    adminRepo.insertAdminByEmail({ email, role, passwordHash: `random$${'c'.repeat(64)}` });
    admin = adminRepo.findAdminByEmail(email);
  }
  const token = crypto.randomBytes(24).toString("base64url");
  const csrf = crypto.randomBytes(24).toString("base64url");
  const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
  adminRepo.insertSession({
    id: sha256(token), adminId: admin.id, expiresAt: future, maxExpiresAt: future,
    csrfHash: sha256(csrf),
  });
  return { cookie: `nexora_admin=${token}`, csrf };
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

  // No Owner override is auto-seeded anymore. Seed an explicit override row
  // (the same data an operator would have in an existing database) so the
  // overview/quota behaviour can still be verified.
  const ownerRow = adminRepo.findAdminByEmail("owner@gmail.com");
  policyRepo.upsertOverride({
    email: "owner@gmail.com",
    dailyLimit: null,
    cooldownSeconds: 0,
    note: "Test owner address override",
    adminId: ownerRow.id,
  });
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function send(pathname, method, body, headers = ownerHeaders) {
  return fetch(`${baseUrl}${pathname}`, {
    method,
    headers,
    body: JSON.stringify(body),
  });
}

test("mail overview exposes the default policy and an existing per-address override", async () => {
  const res = await fetch(`${baseUrl}/api/admin/console/mail`, {
    headers: { Cookie: owner.cookie },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.policy.daily_limit_per_email, 3);
  assert.equal(body.policy.cooldown_seconds, 300);
  assert.equal(body.policy.paused, 0);
  assert.ok(body.overrides.some((item) => item.email === "owner@gmail.com" && item.daily_limit === null));
});

test("an admin can read mail state but cannot change policy", async () => {
  const read = await fetch(`${baseUrl}/api/admin/console/mail`, {
    headers: { Cookie: admin.cookie },
  });
  assert.equal(read.status, 200);
  const write = await send("/api/admin/console/mail/policy", "PATCH", { paused: 1 }, adminHeaders);
  assert.equal(write.status, 403);
  assert.equal((await write.json()).error, "forbidden");
});

test("policy updates are validated and audited", async () => {
  const bad = await send("/api/admin/console/mail/policy", "PATCH", { paused: 2 });
  assert.equal(bad.status, 400);
  const unknown = await send("/api/admin/console/mail/policy", "PATCH", { deleteEverything: true });
  assert.equal(unknown.status, 400);

  const good = await send("/api/admin/console/mail/policy", "PATCH", {
    daily_limit_per_email: 4,
    cooldown_seconds: 60,
  });
  assert.equal(good.status, 200);
  assert.equal((await good.json()).policy.daily_limit_per_email, 4);
  const audit = getDb()
    .prepare("SELECT detail FROM admin_audit_log WHERE action = 'email_policy_updated' ORDER BY id DESC LIMIT 1")
    .get();
  assert.equal(JSON.parse(audit.detail).after.daily_limit_per_email, 4);
});

test("the global pause switch blocks visitor code delivery", async () => {
  await send("/api/admin/console/mail/policy", "PATCH", { paused: 1 });
  const res = await send("/api/auth/email/send-code", "POST", { email: "test@gmail.com" }, {
    "Content-Type": "application/json",
  });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "email_sending_paused");
  await send("/api/admin/console/mail/policy", "PATCH", { paused: 0 });
});

test("the global daily ceiling is enforced", async () => {
  await send("/api/admin/console/mail/policy", "PATCH", { global_daily_limit: 1 });
  const first = await send("/api/auth/email/send-code", "POST", { email: "limit@gmail.com" }, {
    "Content-Type": "application/json",
  });
  assert.equal(first.status, 200);
  const second = await send("/api/auth/email/send-code", "POST", { email: "another@gmail.com" }, {
    "Content-Type": "application/json",
  });
  assert.equal(second.status, 429);
  await send("/api/admin/console/mail/policy", "PATCH", { global_daily_limit: 0 });
});

test("per-address overrides can raise limits without changing the default", async () => {
  const put = await send("/api/admin/console/mail/overrides", "PUT", {
    email: "vip@gmail.com",
    dailyLimit: null,
    cooldownSeconds: 0,
    note: "Trusted tester",
  });
  assert.equal(put.status, 200);
  assert.equal((await put.json()).override.daily_limit, null);

  for (let index = 0; index < 4; index += 1) {
    const res = await send("/api/auth/email/send-code", "POST", { email: "vip@gmail.com" }, {
      "Content-Type": "application/json",
    });
    assert.equal(res.status, 200);
  }
  const overview = await fetch(`${baseUrl}/api/admin/console/mail?email=vip@gmail.com`, {
    headers: { Cookie: owner.cookie },
  });
  const body = await overview.json();
  assert.ok(body.addresses.items.some((row) => row.email === "vip@gmail.com" && row.sends === 4));

  const removed = await send(
    `/api/admin/console/mail/overrides/${encodeURIComponent("vip@gmail.com")}`,
    "DELETE",
    {}
  );
  assert.equal(removed.status, 200);
  assert.equal((await removed.json()).removed, true);
});

test("an existing per-address override bypasses the per-address quota", async () => {
  const res = await send("/api/auth/email/send-code", "POST", { email: "owner@gmail.com" }, {
    "Content-Type": "application/json",
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.quotaRemaining, null);
});
