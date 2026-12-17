/**
 * Phase 1 — administrator authentication and sessions.
 *
 * All mail is stubbed; no real email is sent. The tests assert server-side
 * behaviour only: cookie attributes, session validity, revocation, CSRF and
 * the separation between visitor proofs and admin credentials.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-adminauth-"));
process.env.DB_PATH = path.join(tmpDir, "admin.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ADMIN_OWNER_EMAIL = "owner@example.test";
process.env.RESEND_API_KEY = "re_test_key_not_a_real_secret";
process.env.RESEND_FROM_EMAIL = "Nexora <respond@example.test>";
process.env.RESEND_API_BASE_URL = "https://resend.test";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const { issueEmailProofToken } = await import("../src/utils/token.js");

const app = createApp();
let server;
let baseUrl;
let seededOnBoot = false;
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

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  // Startup must NOT seed an Owner from env; create a legitimate Owner
  // explicitly (the same shape the bootstrap CLI produces) for the login flow.
  seededOnBoot = Boolean(
    getDb()
      .prepare("SELECT id FROM administrators WHERE email = ?")
      .get("owner@example.test")
  );
  if (!seededOnBoot) {
    adminRepo.insertAdminByEmail({
      email: "owner@example.test",
      displayName: "Owner",
      role: "owner",
      passwordHash: `random$${"b".repeat(64)}`,
    });
  }
});

test.after(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function post(pathname, body, headers = {}) {
  return fetch(`${baseUrl}${pathname}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function cookieFrom(res) {
  const value = res.headers.get("set-cookie");
  return value ? value.split(";")[0] : "";
}

function lastCode() {
  const body = JSON.parse(sent[sent.length - 1].options.body);
  const match = /login code is: (\d{6})/.exec(body.text);
  return match ? match[1] : null;
}

test("startup does not auto-seed an administrator from ADMIN_OWNER_EMAIL", () => {
  assert.equal(seededOnBoot, false);
});

test("unauthenticated console access is rejected", async () => {
  const res = await fetch(`${baseUrl}/api/admin/auth/me`);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, "unauthorized");
});

test("a visitor proof token cannot authenticate as an administrator", async () => {
  const proof = issueEmailProofToken("owner@example.test");
  const res = await fetch(`${baseUrl}/api/admin/auth/me`, {
    headers: { Authorization: `Bearer ${proof}` },
  });
  assert.equal(res.status, 401);
});

test("only whitelisted administrator addresses can request a code", async () => {
  const res = await post("/api/admin/auth/send-code", { email: "intruder@example.test" });
  assert.equal(res.status, 404);
  assert.equal((await res.json()).error, "invalid_admin");
  assert.equal(sent.length, 0);
});

let sessionCookie;
let csrfToken;

test("a valid code creates an HttpOnly session and returns a CSRF token", async () => {
  const send = await post("/api/admin/auth/send-code", { email: "owner@example.test" });
  assert.equal(send.status, 200);
  assert.equal(sent.length, 1);

  const code = lastCode();
  assert.match(code, /^\d{6}$/);
  const text = JSON.parse(sent[0].options.body).text;
  assert.ok(!text.includes("emailProofToken"));

  const wrong = await post("/api/admin/auth/verify-code", {
    email: "owner@example.test",
    code: code === "000000" ? "111111" : "000000",
  });
  assert.equal(wrong.status, 400);
  assert.equal((await wrong.json()).error, "invalid_code");

  const verify = await post("/api/admin/auth/verify-code", {
    email: "owner@example.test",
    code,
  });
  assert.equal(verify.status, 200);
  const body = await verify.json();
  assert.equal(body.admin.role, "owner");
  assert.equal(body.admin.email, "owner@example.test");
  assert.ok(body.csrfToken);
  csrfToken = body.csrfToken;

  const cookies = verify.headers.get("set-cookie");
  assert.match(cookies, /HttpOnly/);
  assert.match(cookies, /SameSite=Lax/);
  assert.match(cookies, /Path=\/api\/admin/);
  sessionCookie = cookieFrom(verify);
  assert.ok(sessionCookie.startsWith("nexora_admin="));
});

test("the code is single-use and cannot start a second session", async () => {
  const code = lastCode();
  const replay = await post("/api/admin/auth/verify-code", {
    email: "owner@example.test",
    code,
  });
  assert.equal(replay.status, 400);
  assert.equal((await replay.json()).error, "code_already_used");
});

test("the cookie restores the console state", async () => {
  const res = await fetch(`${baseUrl}/api/admin/auth/me`, {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.admin.role, "owner");
});

test("a cookie write without CSRF token is rejected", async () => {
  const res = await post("/api/admin/auth/logout", {}, { Cookie: sessionCookie });
  assert.equal(res.status, 403);
  assert.equal((await res.json()).error, "csrf_failed");

  const stillHere = await fetch(`${baseUrl}/api/admin/auth/me`, {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(stillHere.status, 200);
});

test("a forged Origin is rejected even with a valid CSRF token", async () => {
  const res = await post(
    "/api/admin/auth/logout",
    {},
    { Cookie: sessionCookie, "X-CSRF-Token": csrfToken, Origin: "https://evil.example" }
  );
  assert.equal(res.status, 403);
});

test("logout revokes the session", async () => {
  const res = await post(
    "/api/admin/auth/logout",
    {},
    { Cookie: sessionCookie, "X-CSRF-Token": csrfToken }
  );
  assert.equal(res.status, 200);
  const after = await fetch(`${baseUrl}/api/admin/auth/me`, {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(after.status, 401);
  assert.match(res.headers.get("set-cookie"), /Max-Age=0/);
});

test("repeated login attempts are throttled", async () => {
  for (let index = 0; index < 8; index += 1) {
    await post("/api/admin/auth/send-code", { email: "nobody@example.test" });
  }
  const res = await post("/api/admin/auth/send-code", { email: "nobody@example.test" });
  assert.equal(res.status, 429);
  assert.equal((await res.json()).error, "rate_limited");
});
