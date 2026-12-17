/**
 * Username and password character rules, plus case-insensitive username
 * uniqueness.
 *
 * Two layers are covered on purpose:
 *
 *   * the pure validators, which are what the console form mirrors, and
 *   * the HTTP surface, called directly with a session cookie, so nothing
 *     depends on the browser having run the same checks.
 *
 * The final group proves the database — not the pre-check — is what makes two
 * simultaneous inserts impossible.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-credentials-"));
process.env.DB_PATH = path.join(tmpDir, "credentials.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ADMIN_OWNER_EMAIL = "owner@gmail.com";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const {
  PASSWORD_RULE_MESSAGE,
  USERNAME_RULE_MESSAGE,
  USERNAME_TAKEN_MESSAGE,
  isValidPassword,
  isValidUsername,
  usernameKey,
  validatePassword,
  validateUsername,
} = await import("../src/utils/credentials.js");

const app = createApp();
let server;
let baseUrl;
let ownerCookie;
let ownerCsrf;

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

function makeSession(email) {
  let admin = adminRepo.findAdminByEmail(email);
  if (!admin) {
    const id = adminRepo.insertAdminByEmail({
      email,
      role: "owner",
      displayName: "Owner",
      passwordHash: `random$${"f".repeat(64)}`,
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

function send(body) {
  return fetch(`${baseUrl}/api/admin/console/admins`, {
    method: "POST",
    headers: {
      Cookie: ownerCookie,
      "X-CSRF-Token": ownerCsrf,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });
}

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  const session = makeSession("owner@gmail.com");
  ownerCookie = session.cookie;
  ownerCsrf = session.csrf;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// --- Username validators ---------------------------------------------------

test("username accepts letters, digits and underscores", () => {
  for (const value of ["Alex_123", "user2026", "___", "a".repeat(3), "x".repeat(40)]) {
    assert.equal(validateUsername(value), null, `should accept ${value}`);
    assert.equal(isValidUsername(value), true);
  }
});

test("username rejects CJK, spaces, hyphens, emoji and punctuation", () => {
  for (const value of ["张三", "Alex 123", "alex-123", "alex😀", "alex.123", "alex@example.com", "ë" ]) {
    assert.equal(validateUsername(value), USERNAME_RULE_MESSAGE, `should reject ${value}`);
    assert.equal(isValidUsername(value), false);
  }
});

test("username length bounds are reported separately from the character rule", () => {
  assert.equal(validateUsername(""), "Username is required.");
  assert.match(validateUsername("ab"), /at least 3 characters/);
  assert.match(validateUsername("x".repeat(41)), /40 characters or fewer/);
});

test("username comparison folds case but never changes the stored value", () => {
  assert.equal(usernameKey("Alex_123"), "alex_123");
  assert.equal(usernameKey("Alex_123"), usernameKey("alex_123"));
  assert.notEqual(usernameKey("Alex_123"), usernameKey("Alex_124"));
  // The helper is a comparison key only: the input itself is untouched.
  const typed = "Alex_123";
  usernameKey(typed);
  assert.equal(typed, "Alex_123");
});

// --- Password validators ---------------------------------------------------

test("password accepts printable ASCII including spaces and symbols", () => {
  for (const value of [
    "correct horse battery",
    "P@ssw0rd!#$%^&*()",
    "with space 12345",
    "a-b_c.d+e/f=g?h",
    'quote"and\'apos`tick~pipe|',
  ]) {
    assert.equal(validatePassword(value), null, `should accept ${value}`);
    assert.equal(isValidPassword(value), true);
  }
});

test("password rejects CJK, emoji, other non-ASCII and control characters", () => {
  for (const value of ["密码密码密码密码", "pass😀word12", "pässwörd1234", "pass\tword123", "pass\nword123"]) {
    assert.equal(validatePassword(value), PASSWORD_RULE_MESSAGE, `should reject ${JSON.stringify(value)}`);
    assert.equal(isValidPassword(value), false);
  }
});

test("password is never trimmed or normalised", () => {
  // A leading space is a legal character, so a 10-character value with a
  // leading space stays valid rather than being trimmed down to 9.
  // Ten characters, one of them the leading space: valid as typed.
  assert.equal(validatePassword(" abcdefghi"), null);
  // Nine characters. Trimming is irrelevant here; the length rule is what
  // rejects it, and the space is never removed on the way to the hash.
  assert.match(validatePassword("abcdefghi"), /at least 10 characters/);
  assert.equal(validatePassword(""), "Password is required.");
});

// --- HTTP surface ----------------------------------------------------------

test("an owner can create an administrator with a valid username", async () => {
  const res = await send({
    email: "alex.admin@gmail.com",
    username: "Alex_123",
    role: "admin",
    password: "Initial-Temp-Pass-1",
  });
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.admin.username, "Alex_123", "casing is preserved exactly as typed");
  assert.equal(JSON.stringify(body).includes("password_hash"), false);
});

test("a duplicate username is rejected case-insensitively over HTTP", async () => {
  const res = await send({
    email: "second.alex@gmail.com",
    username: "alex_123",
    role: "admin",
    password: "Initial-Temp-Pass-1",
  });
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.error, "username_taken");
  assert.equal(body.message, USERNAME_TAKEN_MESSAGE);
  assert.equal(body.fields.username, USERNAME_TAKEN_MESSAGE);
});

test("a different username is accepted", async () => {
  const res = await send({
    email: "alex.other@gmail.com",
    username: "Alex_124",
    role: "admin",
    password: "Initial-Temp-Pass-1",
  });
  assert.equal(res.status, 201);
});

test("an invalid username is rejected over HTTP even though the UI would block it", async () => {
  const cases = ["张三", "Alex 123", "Alex-123", "Alex😀"];
  for (const username of cases) {
    const res = await send({ email: `bad.${Buffer.from(username).toString("hex").slice(0, 12)}@gmail.com`, username });
    assert.equal(res.status, 400, `expected 400 for ${username}`);
    const body = await res.json();
    assert.equal(body.error, "validation_failed");
    assert.equal(body.message, USERNAME_RULE_MESSAGE);
    assert.equal(body.fields.username, USERNAME_RULE_MESSAGE);
  }
});

test("the database rejects a case-variant duplicate that bypassed the service", async () => {
  // insertAdmin talks to the repository directly, exactly as a future caller
  // that forgot the pre-check would.
  adminRepo.insertAdmin({
    username: "Direct_Insert",
    passwordHash: `random$${'e'.repeat(64)}`,
  });
  assert.throws(
    () => adminRepo.insertAdmin({ username: "direct_insert", passwordHash: `random$${'f'.repeat(64)}` }),
    (error) => String(error.code || "").startsWith("SQLITE_CONSTRAINT")
  );
});

test("two simultaneous inserts with the same username produce exactly one account", async () => {
  const [first, second] = await Promise.all([
    send({
      email: "race.one@gmail.com",
      username: "Race_Name",
      role: "admin",
      password: "Initial-Temp-Pass-1",
    }),
    send({
      email: "race.two@gmail.com",
      username: "race_name",
      role: "admin",
      password: "Initial-Temp-Pass-1",
    }),
  ]);

  const statuses = [first.status, second.status].sort();
  assert.deepEqual(statuses, [201, 409], `unexpected statuses: ${statuses}`);

  const rows = adminRepo
    .listAdmins()
    .filter((row) => String(row.username).toLowerCase() === "race_name");
  assert.equal(rows.length, 1, "the unique index must keep exactly one row");
});
