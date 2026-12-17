#!/usr/bin/env node
/**
 * One-time Owner bootstrap / recovery — the ONLY supported way to create the
 * first Owner account. Startup never seeds or promotes an Owner.
 *
 *   npm run admin:bootstrap-owner -- owner@example.com
 *   NEXORA_OWNER_PASSWORD='…' npm run admin:bootstrap-owner -- owner@example.com
 *
 * Recovery of an existing Owner (explicit, deliberate):
 *   NEXORA_OWNER_RECOVERY_CONFIRM='BOOTSTRAP-OWNER-RECOVERY' \
 *     npm run admin:bootstrap-owner -- owner@example.com --recovery
 *
 * Rules:
 *   - refuses if any Owner already exists unless --recovery AND the explicit
 *     confirmation phrase are supplied;
 *   - never promotes an existing ordinary Admin by email;
 *   - resets an existing Owner's password only in recovery mode, hashing with
 *     scrypt (unchanged algorithm) and revoking all of that Owner's sessions;
 *   - the password comes from NEXORA_OWNER_PASSWORD or a hidden prompt, never
 *     argv; nothing secret is printed or written in plaintext;
 *   - the action is recorded in admin_audit_log (action owner_bootstrapped /
 *     owner_recovered).
 *
 * Run from the backend directory so DB_PATH resolves as expected.
 */
import readline from "node:readline";
import { config } from "../src/config/index.js";
import { getDb, closeDb } from "../src/database/index.js";
import {
  OWNER_RECOVERY_CONFIRMATION,
  bootstrapOwner,
} from "../src/services/ownerBootstrap.js";

function usage(message) {
  if (message) console.error(`[bootstrap-owner] ${message}`);
  console.error(
    [
      "Usage: npm run admin:bootstrap-owner -- <email> [options]",
      "",
      "Options:",
      "  --username <name>          optional handle (defaults to the email)",
      "  --display-name <name>      optional display name (default: Owner)",
      "  --recovery                 recover an existing Owner instead of creating",
      "  --confirm-recovery <text>  explicit recovery confirmation (or env",
      `                             NEXORA_OWNER_RECOVERY_CONFIRM=${OWNER_RECOVERY_CONFIRMATION})`,
      "",
      "The password is read from NEXORA_OWNER_PASSWORD, or prompted for when",
      "stdin is a terminal. It is never accepted as a command-line argument.",
    ].join("\n")
  );
}

function parseArgs(argv) {
  const out = {
    email: null,
    username: null,
    displayName: "Owner",
    recovery: false,
    confirmRecovery: process.env.NEXORA_OWNER_RECOVERY_CONFIRM || "",
  };
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--recovery") {
      out.recovery = true;
    } else if (
      arg === "--username" ||
      arg === "--display-name" ||
      arg === "--confirm-recovery"
    ) {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error(`${arg} needs a value`);
      if (arg === "--username") out.username = value;
      else if (arg === "--display-name") out.displayName = value;
      else out.confirmRecovery = value;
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
  const fromEnv = process.env.NEXORA_OWNER_PASSWORD;
  if (typeof fromEnv === "string" && fromEnv.length > 0) return fromEnv;

  if (!process.stdin.isTTY) {
    throw new Error(
      "No password supplied. Set NEXORA_OWNER_PASSWORD or run this in a terminal to be prompted."
    );
  }
  const first = await promptHidden("Owner password: ");
  const second = await promptHidden("Repeat the owner password: ");
  if (first !== second) throw new Error("The two passwords did not match.");
  return first;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.email) {
    usage("An Owner email address is required.");
    process.exitCode = 1;
    return;
  }

  const password = await readPassword();
  getDb();

  const result = await bootstrapOwner({
    email: args.email,
    password,
    username: args.username,
    displayName: args.displayName,
    recovery: args.recovery,
    recoveryConfirmation: args.confirmRecovery,
  });

  console.log("[bootstrap-owner] done");
  console.log(`  email:    ${result.email}`);
  console.log(`  role:     ${result.role}`);
  console.log(
    `  action:   ${
      result.recovered
        ? `owner recovered (${result.sessionsRevoked} session(s) revoked)`
        : "owner created"
    }`
  );
  console.log("  password: set (not shown, stored as a scrypt hash)");
  console.log(`  database: ${config.dbPath}`);
}

try {
  await main();
} catch (error) {
  console.error(`[bootstrap-owner] failed: ${error.message}`);
  process.exitCode = 1;
} finally {
  closeDb();
}
