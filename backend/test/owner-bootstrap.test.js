/**
 * Phase 1 — explicit Owner bootstrap / recovery lifecycle.
 *
 * Runs against an isolated temp database. No real account is created outside
 * the temporary test file; a deliberate bootstrap procedure is exercised only
 * here. No email is sent.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-bootstrap-"));
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

process.env.DB_PATH = path.join(tmpDir, "bootstrap.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ADMIN_OWNER_EMAIL = "owner@example.test";
process.env.LOG_LEVEL = "error";
process.env.LOGIN_MAX_ATTEMPTS_PER_IP = "500";
process.env.LOGIN_MAX_ATTEMPTS_PER_USER = "500";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");
const { config } = await import("../src/config/index.js");
const {
  OWNER_RECOVERY_CONFIRMATION,
  bootstrapOwner,
} = await import("../src/services/ownerBootstrap.js");
const { findSession, loginWithPassword } = await import("../src/services/adminAuth.js");

const OLD_PASSWORD = "Initial-Owner-Pass-1";
const NEW_PASSWORD = "Recovered-Owner-Pass-2";

test.before(() => {
  createApp();
  getDb();
});

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("application startup never seeds an Owner from configuration", () => {
  assert.equal("adminOwnerEmail" in config, false);
  const count = getDb().prepare("SELECT COUNT(*) AS n FROM administrators").get().n;
  assert.equal(count, 0);
  assert.equal(adminRepo.findAdminByEmail("owner@example.test"), undefined);

  // Rebuilding the app (a restart) does not create anyone either.
  createApp();
  assert.equal(adminRepo.countAdmins(), 0);
  const afterRestart = getDb().prepare("SELECT COUNT(*) AS n FROM administrators").get().n;
  assert.equal(afterRestart, 0);
});

test("bootstrap validates email and password without writing anything", async () => {
  await assert.rejects(
    () => bootstrapOwner({ email: "not-an-email", password: OLD_PASSWORD }),
    (error) => error.code === "validation_failed"
  );
  await assert.rejects(
    () => bootstrapOwner({ email: "owner@example.test", password: "short" }),
    (error) => error.code === "validation_failed"
  );
  assert.equal(getDb().prepare("SELECT COUNT(*) AS n FROM administrators").get().n, 0);
});

let ownerId;

test("explicit bootstrap creates exactly one Owner with a scrypt hash and an audit entry", async () => {
  const result = await bootstrapOwner({
    email: "Owner@Example.Test",
    password: OLD_PASSWORD,
  });
  ownerId = result.id;
  assert.equal(result.created, true);
  assert.equal(result.role, "owner");
  assert.equal(result.email, "owner@example.test");

  const row = adminRepo.findAdminById(ownerId);
  assert.equal(row.role, "owner");
  assert.equal(row.email, "owner@example.test");
  assert.match(row.password_hash, /^scrypt\$/);
  assert.ok(!row.password_hash.includes(OLD_PASSWORD));

  const audit = getDb()
    .prepare("SELECT action, detail FROM admin_audit_log WHERE action = 'owner_bootstrapped' ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(audit);
  assert.ok(!audit.detail.includes(OLD_PASSWORD));
  const detail = JSON.parse(audit.detail);
  assert.equal(detail.role, "owner");
  assert.equal(detail.method, "cli");
});

test("bootstrap refuses duplicate Owner creation without recovery", async () => {
  await assert.rejects(
    () => bootstrapOwner({ email: "second-owner@example.test", password: NEW_PASSWORD }),
    (error) => error.code === "owner_exists"
  );
  await assert.rejects(
    () => bootstrapOwner({ email: "owner@example.test", password: NEW_PASSWORD }),
    (error) => error.code === "owner_exists"
  );
  assert.equal(adminRepo.countOwnerAccounts(), 1);
});

test("bootstrap never promotes an existing ordinary administrator by email", async () => {
  const id = adminRepo.insertAdminByEmail({
    email: "agent@example.test",
    role: "admin",
    passwordHash: `random$${"c".repeat(64)}`,
  });
  await assert.rejects(
    () => bootstrapOwner({ email: "agent@example.test", password: NEW_PASSWORD, recovery: true, recoveryConfirmation: OWNER_RECOVERY_CONFIRMATION }),
    (error) => error.code === "admin_exists"
  );
  assert.equal(adminRepo.findAdminById(id).role, "admin");
});

test("recovery requires explicit confirmation and otherwise does nothing", async () => {
  await assert.rejects(
    () => bootstrapOwner({ email: "owner@example.test", password: NEW_PASSWORD, recovery: true, recoveryConfirmation: "wrong" }),
    (error) => error.code === "recovery_not_authorized"
  );
  await assert.rejects(
    () => bootstrapOwner({ email: "owner@example.test", password: NEW_PASSWORD, recovery: true }),
    (error) => error.code === "recovery_not_authorized"
  );
  // Original password still works.
  const session = await loginWithPassword({ email: "owner@example.test", password: OLD_PASSWORD });
  assert.ok(session.token);
});

test("authorized recovery resets the Owner password and revokes existing sessions", async () => {
  const before = await loginWithPassword({ email: "owner@example.test", password: OLD_PASSWORD });
  assert.ok(findSession(before.token), "session should be live before recovery");

  const result = await bootstrapOwner({
    email: "owner@example.test",
    password: NEW_PASSWORD,
    recovery: true,
    recoveryConfirmation: OWNER_RECOVERY_CONFIRMATION,
  });
  assert.equal(result.recovered, true);
  assert.equal(result.created, false);
  assert.ok(result.sessionsRevoked >= 1);

  assert.ok(!findSession(before.token), "recovery must revoke existing sessions");

  await assert.rejects(
    () => loginWithPassword({ email: "owner@example.test", password: OLD_PASSWORD }),
    (error) => error.code === "invalid_credentials"
  );
  const after = await loginWithPassword({ email: "owner@example.test", password: NEW_PASSWORD });
  assert.ok(after.token);

  const audit = getDb()
    .prepare("SELECT action, detail FROM admin_audit_log WHERE action = 'owner_recovered' ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(audit);
  assert.ok(!audit.detail.includes(NEW_PASSWORD));
  assert.ok(!audit.detail.includes(OLD_PASSWORD));
  assert.equal(adminRepo.countOwnerAccounts(), 1);
});

test("the bootstrap CLI creates an Owner once and refuses a second run", () => {
  const cliDb = path.join(tmpDir, "cli-bootstrap.db");
  const env = {
    ...process.env,
    DB_PATH: cliDb,
    ADMIN_OWNER_EMAIL: "",
    ADMIN_TOKEN: "",
    NEXORA_OWNER_PASSWORD: "Cli-Bootstrap-Pass-9",
  };
  const output = execFileSync(
    process.execPath,
    ["scripts/bootstrap-owner.js", "cli-owner@example.test"],
    { cwd: backendRoot, env, encoding: "utf8" }
  );
  assert.match(output, /owner created/);
  assert.ok(!output.includes("Cli-Bootstrap-Pass-9"));

  let failure = null;
  try {
    execFileSync(
      process.execPath,
      ["scripts/bootstrap-owner.js", "another-owner@example.test"],
      { cwd: backendRoot, env, encoding: "utf8", stdio: "pipe" }
    );
  } catch (error) {
    failure = error;
  }
  assert.ok(failure, "second normal bootstrap must fail");
  assert.notEqual(failure.status, 0);
  assert.match(String(failure.stderr), /Owner already exists/);
});
