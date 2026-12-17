/**
 * Administrator password sign-in — route level.
 *
 * The allow-list is the administrators table. These tests cover the two
 * credentials that exist: the emailed code (untouched) and a password set for a
 * specific account. No email is sent anywhere: the password route never talks
 * to the mail provider.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-adminpw-"));
process.env.DB_PATH = path.join(tmpDir, "admin-password.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ADMIN_OWNER_EMAIL = "owner@example.test";
process.env.ADMIN_SESSION_TTL_SECONDS = "3600";
process.env.RESEND_API_KEY = "re_test_key_not_a_real_secret";
process.env.RESEND_FROM_EMAIL = "Nexora <respond@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";
process.env.LOG_LEVEL = "error";
// The password suite intentionally triggers failures; the IP limiter is
// exercised on its own in admin-password-throttle.test.js.
process.env.LOGIN_MAX_ATTEMPTS_PER_IP = "500";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const { hashPassword } = await import("../src/utils/password.js");

const app = createApp();
let server;
let baseUrl;

const PASSWORD = "Correct-Horse-9";
const OTHER_PASSWORD = "Battery-Staple-7";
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

async function seedAdmin({ email, password, role = "admin", disabled = false }) {
  const passwordHash = password ? await hashPassword(password) : `random$${"a".repeat(64)}`;
  const id = adminRepo.insertAdminByEmail({ email, role, passwordHash });
  if (disabled) adminRepo.setAdminDisabled(id, true);
  return id;
}

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Startup no longer seeds the Owner; create one explicitly for the password
  // sign-in tests (mirrors the bootstrap-owned account shape).
  let owner = adminRepo.findAdminByEmail("owner@example.test");
  if (!owner) {
    const id = adminRepo.insertAdminByEmail({
      email: "owner@example.test",
      displayName: "Owner",
      role: "owner",
      passwordHash: `random$${"a".repeat(64)}`,
    });
    owner = adminRepo.findAdminById(id);
  }
  adminRepo.setAdminPassword(owner.id, await hashPassword(PASSWORD));
  await seedAdmin({ email: "second@example.test", password: OTHER_PASSWORD });
  await seedAdmin({ email: "disabled@example.test", password: OTHER_PASSWORD, disabled: true });
  await seedAdmin({ email: "nopassword@example.test" });
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function login(body, headers = {}) {
  return fetch(`${baseUrl}/api/admin/auth/password`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function cookieFrom(res) {
  const value = res.headers.get("set-cookie");
  return value ? value.split(";")[0] : "";
}

test("an explicitly created owner account exists with role owner", () => {
  const row = getDb()
    .prepare("SELECT * FROM administrators WHERE email = ?")
    .get("owner@example.test");
  assert.ok(row);
  assert.equal(row.role, "owner");
});

test("a correct password starts a session and returns a CSRF token", async () => {
  const res = await login({ email: "owner@example.test", password: PASSWORD });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.ok, true);
  assert.equal(body.admin.email, "owner@example.test");
  assert.equal(body.admin.role, "owner");
  assert.ok(body.csrfToken);

  const setCookie = res.headers.get("set-cookie");
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /Path=\/api\/admin/);
  assert.match(setCookie, /nexora_admin=/);

  const me = await fetch(`${baseUrl}/api/admin/auth/me`, {
    headers: { Cookie: cookieFrom(res) },
  });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).admin.email, "owner@example.test");
});

test("the session cookie works for a CSRF-protected write", async () => {
  const res = await login({ email: "owner@example.test", password: PASSWORD });
  const { csrfToken } = await res.json();
  const logout = await fetch(`${baseUrl}/api/admin/auth/logout`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: cookieFrom(res),
      "X-CSRF-Token": csrfToken,
    },
    body: "{}",
  });
  assert.equal(logout.status, 200);
});

test("the address is matched case-insensitively", async () => {
  const res = await login({ email: "OWNER@Example.Test", password: PASSWORD });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).admin.email, "owner@example.test");
});

test("a wrong password is a generic 401 and issues no cookie", async () => {
  const res = await login({ email: "owner@example.test", password: "not-the-password" });
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.error, "invalid_credentials");
  assert.match(body.message, /do not match an administrator account/);
  assert.equal(res.headers.get("set-cookie"), null);
});

test("an unknown address answers exactly like a wrong password", async () => {
  const res = await login({ email: "stranger@example.test", password: PASSWORD });
  assert.equal(res.status, 401);
  const body = await res.json();
  assert.equal(body.error, "invalid_credentials");
  assert.match(body.message, /do not match an administrator account/);
  assert.equal(res.headers.get("set-cookie"), null);
});

test("a disabled account cannot sign in with its password", async () => {
  const res = await login({ email: "disabled@example.test", password: OTHER_PASSWORD });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, "invalid_credentials");
});

test("an allow-listed account with no password set cannot sign in", async () => {
  const res = await login({ email: "nopassword@example.test", password: "anything-at-all" });
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, "invalid_credentials");
});

test("the password is compared exactly, not trimmed", async () => {
  const id = await seedAdmin({ email: "spaced@example.test", password: "  padded secret  " });
  assert.ok(id);

  const trimmed = await login({ email: "spaced@example.test", password: "padded secret" });
  assert.equal(trimmed.status, 401);

  const exact = await login({ email: "spaced@example.test", password: "  padded secret  " });
  assert.equal(exact.status, 200);
});

test("a missing password is a validation error, not a credential failure", async () => {
  const res = await login({ email: "owner@example.test" });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, "validation_failed");
  assert.ok(body.fields.password);
});

test("an over-long password is refused before hashing", async () => {
  const res = await login({ email: "owner@example.test", password: "x".repeat(201) });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, "validation_failed");
});

test("the audit trail records the method but never the password", async () => {
  await login({ email: "second@example.test", password: OTHER_PASSWORD });

  const rows = getDb()
    .prepare("SELECT action, detail FROM admin_audit_log WHERE action = 'admin_password_login'")
    .all();
  assert.ok(rows.length >= 1);
  for (const row of rows) {
    const detail = JSON.parse(row.detail);
    assert.equal(detail.method, "password");
    assert.ok(!row.detail.includes(OTHER_PASSWORD));
    assert.ok(!row.detail.includes(PASSWORD));
    assert.ok(!("password" in detail));
    assert.ok(!("length" in detail));
  }
});

test("password sign-in sends no email", () => {
  assert.equal(sent.length, 0);
});

test("an administrator added with the CLI becomes reachable immediately", async () => {
  const { hashPassword: hash } = await import("../src/utils/password.js");
  const newPassword = "Freshly-Set-42";
  const id = adminRepo.insertAdminByEmail({
    email: "newcomer@example.test",
    username: "newcomer",
    role: "admin",
    passwordHash: await hash("placeholder-will-be-replaced"),
  });
  adminRepo.setAdminPassword(id, await hash(newPassword));

  const res = await login({ email: "newcomer@example.test", password: newPassword });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.admin.email, "newcomer@example.test");
  assert.equal(body.admin.role, "admin");
});

test("every credential failure category is externally identical", async () => {
  const cases = [
    { email: "stranger@example.test", password: PASSWORD },
    { email: "disabled@example.test", password: OTHER_PASSWORD },
    { email: "nopassword@example.test", password: "anything-at-all" },
    { email: "owner@example.test", password: "not-the-password" },
  ];
  const expected = {
    status: 401,
    error: "invalid_credentials",
    message: "That email address and password do not match an administrator account.",
    hasCookie: false,
  };

  for (const body of cases) {
    const res = await login(body);
    const json = await res.json();
    assert.deepEqual(
      {
        status: res.status,
        error: json.error,
        message: json.message,
        hasCookie: res.headers.get("set-cookie") !== null,
      },
      expected,
      `response leaked the failure category for ${body.email}`
    );
  }
});

test("a placeholder hash still spends one scrypt verification", async () => {
  const crypto = (await import("node:crypto")).default;
  const originalScrypt = crypto.scrypt;
  let scryptCalls = 0;

  // Count derivations instead of wall-clock time: a stub keeps the test fast
  // and deterministic, and proves the decoy work is actually performed.
  crypto.scrypt = (_password, _salt, keyLength, _options, callback) => {
    scryptCalls += 1;
    callback(null, crypto.randomBytes(keyLength));
  };

  try {
    // Warm the process-wide decoy outside the counted window.
    const warm = await login({
      email: "warmup-unknown@example.test",
      password: "warm-up-value",
    });
    assert.equal(warm.status, 401);
    const before = scryptCalls;

    const res = await login({
      email: "nopassword@example.test",
      password: "anything-at-all",
    });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error, "invalid_credentials");
    assert.equal(
      scryptCalls - before,
      1,
      "a random$ placeholder must still run one scrypt verification"
    );
  } finally {
    crypto.scrypt = originalScrypt;
  }
});

test("NULL and malformed stored hashes fall back to the decoy hash", async () => {
  const { verificationHashFor } = await import("../src/services/adminAuth.js");
  const { hasUsablePasswordHash } = await import("../src/utils/password.js");

  const decoy = await verificationHashFor(null);
  assert.equal(hasUsablePasswordHash(decoy), true, "decoy must be a usable scrypt hash");

  for (const unusable of [null, undefined, "not-a-scrypt-hash", `random$${"a".repeat(64)}`]) {
    const selected = await verificationHashFor({ password_hash: unusable });
    assert.equal(selected, decoy, `unusable hash ${String(unusable)} did not use the decoy`);
  }

  const real = await hashPassword("a-real-stored-password");
  assert.equal(await verificationHashFor({ password_hash: real }), real);
});

test("a malformed stored hash still spends one scrypt verification on the route", async () => {
  const crypto = (await import("node:crypto")).default;
  const originalScrypt = crypto.scrypt;
  const email = "malformed-hash@example.test";
  const id = adminRepo.insertAdminByEmail({
    email,
    username: "malformed_hash",
    role: "admin",
    passwordHash: "not-a-scrypt-hash",
  });
  let scryptCalls = 0;

  crypto.scrypt = (_password, _salt, keyLength, _options, callback) => {
    scryptCalls += 1;
    callback(null, Buffer.alloc(keyLength, scryptCalls));
  };

  try {
    const warm = await login({ email: "warmup-unknown-2@example.test", password: "warm-up-value" });
    assert.equal(warm.status, 401);
    const before = scryptCalls;

    const res = await login({ email, password: "anything-at-all" });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error, "invalid_credentials");
    assert.equal(scryptCalls - before, 1, "a malformed hash skipped password derivation");
  } finally {
    crypto.scrypt = originalScrypt;
  }

  const row = getDb().prepare("SELECT password_hash FROM administrators WHERE id = ?").get(id);
  assert.equal(row.password_hash, "not-a-scrypt-hash");
});

test("a failed password login creates no session row and no cookie", async () => {
  const before = getDb().prepare("SELECT COUNT(*) AS n FROM admin_sessions").get().n;

  const res = await login({ email: "owner@example.test", password: "not-the-password" });
  assert.equal(res.status, 401);
  assert.equal(res.headers.get("set-cookie"), null);

  const after = getDb().prepare("SELECT COUNT(*) AS n FROM admin_sessions").get().n;
  assert.equal(after, before, "a failed login must not create a server-side admin session");
});
