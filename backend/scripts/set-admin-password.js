#!/usr/bin/env node
/**
 * Sets (or resets) an ordinary administrator's password, adding the address as
 * an admin-only account when it is not there yet.
 *
 *   npm run admin:password -- agent@example.com
 *   NEXORA_ADMIN_PASSWORD='…' npm run admin:password -- agent@example.com --username agent
 *
 * This script NEVER creates or promotes an Owner (not even for the first
 * account, and not by email match). Use `npm run admin:bootstrap-owner` for
 * the explicit, one-time Owner bootstrap/recovery procedure.
 *
 * Where the password comes from:
 *   1. the NEXORA_ADMIN_PASSWORD environment variable, or
 *   2. an interactive prompt with echo disabled.
 *
 * It is never taken from argv (process listings are world-readable on many
 * systems) and never written anywhere in plaintext: only the scrypt hash
 * reaches the database, and nothing is printed back.
 *
 * Resetting an existing administrator's password revokes every existing
 * session for that account (except when one-time creation has no sessions).
 * The account keeps working with the emailed sign-in code; this only adds a
 * second, password-based way in. Run it from the `backend/` directory so the
 * relative DB_PATH in `.env` resolves to the database you expect.
 */
import crypto from "node:crypto";
import readline from "node:readline";
import { config } from "../src/config/index.js";
import { getDb, closeDb } from "../src/database/index.js";
import * as adminRepo from "../src/repositories/admins.js";
import { hashPassword } from "../src/utils/password.js";
import { validatePassword, validateUsername } from "../src/utils/credentials.js";
import { resetAdminPassword } from "../src/services/adminAuth.js";

function usage(message) {
  if (message) console.error(`[admin:password] ${message}`);
  console.error(
    [
      "Usage: npm run admin:password -- <email> [--username <name>] [--display-name <name>]",
      "",
      "The password is read from NEXORA_ADMIN_PASSWORD, or prompted for when",
      "stdin is a terminal. It is never accepted as a command-line argument.",
      "New accounts are created with role 'admin' only; create the first Owner",
      "explicitly with: npm run admin:bootstrap-owner -- <email>",
    ].join("\n")
  );
}

function parseArgs(argv) {
  const out = { email: null, username: null, displayName: null };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--username" || arg === "--display-name") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value`);
      if (arg === "--username") out.username = value;
      else out.displayName = value;
      i += 1;
    } else if (arg.startsWith("--")) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      rest.push(arg);
    }
  }
  out.email = rest[0] || null;
  return out;
}

function promptHidden(question) {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout,
      terminal: true,
    });
    let settled = false;
    rl._writeToOutput = () => {};
    process.stdout.write(question);
    rl.question("", (answer) => {
      settled = true;
      process.stdout.write("\n");
      rl.close();
      resolve(answer);
    });
    rl.on("SIGINT", () => {
      rl.close();
      reject(new Error("Cancelled"));
    });
    rl.on("close", () => {
      if (!settled) reject(new Error("Cancelled"));
    });
  });
}

async function readPassword() {
  const fromEnv = process.env.NEXORA_ADMIN_PASSWORD;
  if (typeof fromEnv === "string" && fromEnv.length > 0) return fromEnv;

  if (!process.stdin.isTTY) {
    throw new Error(
      "No password supplied. Set NEXORA_ADMIN_PASSWORD or run this in a terminal to be prompted."
    );
  }
  const first = await promptHidden("New administrator password: ");
  const second = await promptHidden("Repeat the password: ");
  if (first !== second) throw new Error("The two passwords did not match.");
  return first;
}

function defaultUsername(email) {
  const local = String(email).split("@")[0] || "";
  const cleaned = local.replace(/[^A-Za-z0-9_]/g, "_").slice(0, 40);
  if (validateUsername(cleaned) === null) return cleaned;
  return `admin_${crypto.randomBytes(3).toString("hex")}`;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.email) {
    usage("An administrator email address is required.");
    process.exitCode = 1;
    return;
  }

  const email = args.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    usage(`"${args.email}" does not look like an email address.`);
    process.exitCode = 1;
    return;
  }

  const password = await readPassword();
  const problem = validatePassword(password);
  if (problem) {
    // The message names the rule, never the value.
    console.error(`[admin:password] ${problem}`);
    process.exitCode = 1;
    return;
  }

  getDb();
  const existing = adminRepo.findAdminByEmail(email);

  let username = args.username || existing?.username || defaultUsername(email);
  const usernameProblem = validateUsername(username);
  if (usernameProblem) {
    console.error(`[admin:password] ${usernameProblem}`);
    process.exitCode = 1;
    return;
  }
  const owner = adminRepo.findAdminByUsername(username);
  if (owner && Number(owner.id) !== Number(existing?.id ?? -1)) {
    console.error(
      `[admin:password] The username "${username}" belongs to another administrator (id ${owner.id}). ` +
        "Pass --username to choose a different one."
    );
    process.exitCode = 1;
    return;
  }

  let adminId;
  let created = false;
  let sessionsRevoked = 0;

  if (existing) {
    adminId = existing.id;
    // Password reset path: scrypt hash update + revoke all existing sessions.
    const result = await resetAdminPassword({ adminId, password, source: "cli" });
    sessionsRevoked = result.sessionsRevoked;
  } else {
    // New accounts created here are ALWAYS ordinary admins. Owners are created
    // only through the deliberate bootstrap procedure.
    const passwordHash = await hashPassword(password);
    adminId = adminRepo.insertAdminByEmail({
      email,
      username,
      displayName: args.displayName,
      role: "admin",
      passwordHash,
      // A CLI-provisioned initial password follows the same forced-change
      // rule as an Owner-created account.
      mustChangePassword: true,
    });
    created = true;
    adminRepo.insertAudit({
      adminId,
      action: "admin_password_created",
      targetType: "admin",
      targetId: String(adminId),
      detail: { email, created: true, method: "cli", mustChangePassword: true },
    });
  }

  const row = adminRepo.findAdminById(adminId);

  console.log("[admin:password] done");
  console.log(`  email:     ${row.email}`);
  console.log(`  username:  ${row.username}`);
  console.log(`  role:      ${row.role}`);
  console.log(`  account:   ${created ? "created (role admin)" : "updated"}`);
  console.log(`  password:  set (not shown, stored as a scrypt hash)`);
  if (!created) {
    console.log(`  sessions:  ${sessionsRevoked} existing session(s) revoked`);
  }
  console.log(`  database:  ${config.dbPath}`);
}

try {
  await main();
} catch (error) {
  console.error(`[admin:password] failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  closeDb();
}
