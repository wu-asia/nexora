#!/usr/bin/env node
/**
 * Creates (or upgrades) the SQLite database and prints a structural report.
 *
 *   npm run db:init      open the database, apply pending migrations
 *   npm run db:check     same, plus integrity / foreign-key / table checks
 *
 * Never touches existing rows. Safe to run repeatedly.
 */
import { getDb, inspectSchema, closeDb, LATEST_VERSION } from "../src/database/index.js";
import { config } from "../src/config/index.js";

const check = process.argv.includes("--check");

try {
  console.log(`[db] file:    ${config.dbPath}`);
  getDb();
  console.log(`[db] version: ${LATEST_VERSION} (${check ? "verified" : "ensured"})`);

  if (check) {
    const report = inspectSchema();
    console.log(`[db] integrity_check: ${report.integrity}`);
    console.log(`[db] foreign_key_check: ${report.foreignKeyErrors.length} violation(s)`);
    console.log(`[db] tables:`);
    for (const table of report.tables) {
      if (table.startsWith("sqlite_")) continue;
      console.log(`       - ${table}`);
    }
    if (report.missing.length) {
      console.error(`[db] MISSING TABLES: ${report.missing.join(", ")}`);
    }
    if (report.version !== report.expectedVersion) {
      console.error(
        `[db] schema version ${report.version} does not match expected ${report.expectedVersion}`
      );
    }
    if (!report.ok || report.missing.length) {
      closeDb();
      process.exit(1);
    }
    console.log("[db] status: OK");
  }
  closeDb();
} catch (error) {
  console.error(`[db] failed: ${error.message}`);
  closeDb();
  process.exit(1);
}
