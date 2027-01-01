/**
 * Nexora Phase 20 — migration 018 upgrade, idempotent re-start, partial
 * failure rollback and backup/restore verification on real SQLite databases.
 *
 * No production database, credential or network resource is touched: every
 * database lives in a fresh temporary directory.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATIONS_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "../src/database/migrations"
);
const LEGACY_FILES = [
  "001_init.sql",
  "002_feedback.sql",
  "003_email_verification.sql",
  "004_admin_console.sql",
  "005_username_unique.sql",
  "006_user_accounts.sql",
  "007_email_domain_allowlist.sql",
  "008_admin_lifecycle.sql",
  "009_admin_permissions.sql",
  "010_admin_audit_sessions.sql",
  "011_admin_impersonation.sql",
  "012_ai_foundation.sql",
  "013_ai_admin_api.sql",
  "014_ai_gateway_ledger.sql",
  "015_ai_chat_api.sql",
  "016_ai_timeout_tuning.sql",
  "017_ai_user_quota_management.sql",
];

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase20-mig-"));
const legacyPath = path.join(tmpDir, "legacy-v17.db");

process.env.DB_PATH = legacyPath;
process.env.IP_SALT = "phase20m-ip-salt-value-long-enough";
process.env.FORM_SECRET = "phase20m-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "n".repeat(64);
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { openDatabase } = await import("../src/database/driver/index.js");
const { getDb, closeDb, inspectSchema, applyMigrations, LATEST_VERSION } = await import(
  "../src/database/index.js"
);
const quota = await import("../src/ai/quota.js");
const gatewayRepo = await import("../src/repositories/aiGateway.js");

function columnNames(handle, table) {
  return handle
    .pragma(`table_info(${table})`)
    .map((row) => row.name)
    .sort();
}

function tableExists(handle, table) {
  return Boolean(
    handle
      .prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(table)
  );
}

function seedUser(handle, email, displayName) {
  return Number(
    handle
      .prepare(
        `INSERT INTO users (email, password_hash, display_name, status, email_verified_at, created_at)
         VALUES (?, 'scrypt$test$hash', ?, 'active', datetime('now'), datetime('now'))`
      )
      .run(email, displayName).lastInsertRowid
  );
}

function buildLegacyV17(dbPath, { seed = true } = {}) {
  const handle = openDatabase(dbPath, "auto");
  handle.pragma("journal_mode = WAL");
  handle.pragma("foreign_keys = ON");
  for (const file of LEGACY_FILES) {
    handle.exec(fs.readFileSync(path.join(MIGRATIONS_DIR, file), "utf8"));
  }
  handle.pragma("user_version = 17");

  if (!seed) return handle;

  const ownerId = Number(
    handle
      .prepare(
        `INSERT INTO administrators
           (username, password_hash, display_name, role, email, must_change_password, created_at)
         VALUES ('legacy-owner', 'scrypt$test$hash', 'Legacy Owner', 'owner',
                 'owner@legacy.test', 0, datetime('now'))`
      )
      .run().lastInsertRowid
  );
  const userA = seedUser(handle, "legacy-a@example.test", "Legacy A");
  const userB = seedUser(handle, "legacy-b@example.test", "Legacy B");
  const userC = seedUser(handle, "legacy-c@example.test", "Legacy C");

  // Pre-existing per-user overrides: full override and token-only override.
  handle
    .prepare(
      `INSERT INTO ai_user_quota_overrides
         (user_id, daily_tokens_per_user, daily_requests_per_user, updated_by_admin_id)
       VALUES (?, 12000, 30, ?)`
    )
    .run(userA, ownerId);
  handle
    .prepare(
      `INSERT INTO ai_user_quota_overrides
         (user_id, daily_tokens_per_user, daily_requests_per_user, updated_by_admin_id)
       VALUES (?, 7000, NULL, ?)`
    )
    .run(userC, ownerId);

  // Historical usage events and reservations that must survive untouched.
  handle
    .prepare(
      `INSERT INTO ai_usage_events
         (user_id, event_type, quota_day, prompt_tokens, completion_tokens, total_tokens)
       VALUES (?, 'completion', '2026-12-30', 300, 500, 800)`
    )
    .run(userA);
  handle
    .prepare(
      `INSERT INTO ai_usage_events
         (user_id, event_type, quota_day, prompt_tokens, completion_tokens, total_tokens)
       VALUES (?, 'completion', '2026-12-30', 100, 200, 300)`
    )
    .run(userB);
  handle
    .prepare(
      `INSERT INTO ai_chat_quota_reservations
         (request_id, user_id, quota_day, status, release_reason)
       VALUES ('legacy-req-1', ?, '2026-12-30', 'committed', NULL)`
    )
    .run(userA);
  handle
    .prepare(
      `INSERT INTO ai_chat_quota_reservations
         (request_id, user_id, quota_day, status, release_reason)
       VALUES ('legacy-req-2', ?, '2026-12-30', 'released', 'client_cancelled')`
    )
    .run(userA);

  return handle;
}

const legacy = buildLegacyV17(legacyPath, { seed: true });
const beforePermissions = legacy.prepare("SELECT COUNT(*) AS n FROM admin_permissions").get().n;
const beforeSettings = legacy.prepare("SELECT COUNT(*) AS n FROM ai_settings").get().n;
const legacyUsers = legacy.prepare("SELECT COUNT(*) AS n FROM users").get().n;
const legacyUsage = legacy.prepare("SELECT COUNT(*) AS n FROM ai_usage_events").get().n;
const legacyOverrides = legacy
  .prepare("SELECT COUNT(*) AS n FROM ai_user_quota_overrides")
  .get().n;
const legacyReservationsColsBefore = columnNames(legacy, "ai_chat_quota_reservations");
const legacyUsageColsBefore = columnNames(legacy, "ai_usage_events");
legacy.close();

function snapshot(db) {
  const rows = (sql) => db.prepare(sql).all();
  return {
    users: rows("SELECT id, email, status FROM users ORDER BY id"),
    articles: rows(
      `SELECT id, slug, title, category, status, review_status, source, priority
         FROM ai_knowledge_articles ORDER BY id`
    ),
    scopeRules: rows(
      "SELECT id, kind, pattern, label, enabled FROM ai_scope_rules ORDER BY id"
    ),
    policies: rows(
      `SELECT user_id, mode, daily_requests_limit, daily_tokens_limit
         FROM ai_user_quota_policies ORDER BY user_id`
    ),
    buckets: rows(
      `SELECT user_id, quota_day, allowance_tokens, debt_opening, adjustment_tokens,
              waived_tokens, policy_mode
         FROM ai_token_daily_buckets ORDER BY user_id, quota_day`
    ),
    ledger: rows(
      `SELECT user_id, quota_day, entry_type, amount, request_id, admin_id, reason,
              idempotency_key
         FROM ai_token_ledger ORDER BY id`
    ),
    reservations: rows(
      `SELECT request_id, user_id, quota_day, status, release_reason, policy_mode,
              daily_requests_limit, daily_tokens_limit, charged_tokens, usage_source
         FROM ai_chat_quota_reservations ORDER BY request_id`
    ),
    usageEvents: rows(
      `SELECT user_id, request_id, event_type, quota_day, total_tokens, usage_source
         FROM ai_usage_events ORDER BY id`
    ),
    settings: rows("SELECT key, value, value_type FROM ai_settings ORDER BY key"),
    permissions: rows(
      "SELECT key, group_name, owner_only FROM admin_permissions ORDER BY key"
    ),
  };
}

test.after(() => {
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("migration 018 upgrades a v17 database additively and preserves existing data", () => {
  assert.equal(LATEST_VERSION, 18);
  const db = getDb();
  const schema = inspectSchema();

  assert.equal(schema.ok, true);
  assert.equal(schema.version, 18);
  assert.equal(schema.expectedVersion, 18);
  assert.deepEqual(schema.missing, []);
  assert.deepEqual(schema.foreignKeyErrors, []);
  assert.equal(db.pragma("integrity_check", { simple: true }), "ok");

  // Existing rows are untouched.
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM users").get().n, legacyUsers);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_usage_events").get().n, legacyUsage);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_user_quota_overrides").get().n,
    legacyOverrides
  );
  assert.deepEqual(
    db
      .prepare(
        "SELECT id, quota_day, total_tokens, usage_source FROM ai_usage_events ORDER BY id"
      )
      .all()
      .map((row) => [row.id, row.quota_day, row.total_tokens, row.usage_source]),
    [
      [1, "2026-12-30", 800, null],
      [2, "2026-12-30", 300, null],
    ]
  );
  const legacyReservations = db
    .prepare(
      `SELECT request_id, status, release_reason, policy_mode, charged_tokens, usage_source,
              settled_at
         FROM ai_chat_quota_reservations ORDER BY request_id`
    )
    .all();
  assert.deepEqual(
    legacyReservations.map((row) => ({ ...row })),
    [
      {
        request_id: "legacy-req-1",
        status: "committed",
        release_reason: null,
        policy_mode: null,
        charged_tokens: 0,
        usage_source: null,
        settled_at: null,
      },
      {
        request_id: "legacy-req-2",
        status: "released",
        release_reason: "client_cancelled",
        policy_mode: null,
        charged_tokens: 0,
        usage_source: null,
        settled_at: null,
      },
    ]
  );

  // Existing settings keep their values; two new keys are added.
  const settings = Object.fromEntries(
    db.prepare("SELECT key, value FROM ai_settings").all().map((row) => [row.key, row.value])
  );
  assert.equal(settings.quota_timezone, "UTC");
  assert.equal(settings.support_prompt_enabled, "false");
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_settings").get().n,
    beforeSettings + 2
  );

  // New permissions are Owner-only catalogue entries; old permissions remain.
  const newKeys = [
    "ai.knowledge.view",
    "ai.knowledge.manage",
    "ai.prompt.manage",
    "ai.quota.view",
    "ai.quota.manage",
    "ai.quota.waive",
  ];
  const perms = db
    .prepare("SELECT key, owner_only FROM admin_permissions WHERE key IN (?,?,?,?,?,?)")
    .all(...newKeys);
  assert.equal(perms.length, 6);
  assert.ok(perms.every((row) => row.owner_only === 1));
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM admin_permissions").get().n,
    beforePermissions + 6
  );
  for (const oldKey of ["ai.providers.manage", "ai.usage.view", "admins.manage"]) {
    assert.ok(
      db.prepare("SELECT 1 AS ok FROM admin_permissions WHERE key = ?").get(oldKey),
      `old permission ${oldKey} preserved`
    );
  }

  // New columns are present on the extended tables.
  const reservationCols = columnNames(db, "ai_chat_quota_reservations");
  for (const col of [
    "policy_mode",
    "daily_requests_limit",
    "daily_tokens_limit",
    "charged_tokens",
    "usage_source",
    "settled_at",
  ]) {
    assert.ok(reservationCols.includes(col), `reservation column ${col} exists`);
  }
  assert.ok(legacyReservationsColsBefore.every((col) => reservationCols.includes(col)));
  const usageCols = columnNames(db, "ai_usage_events");
  assert.ok(usageCols.includes("usage_source"));
  assert.ok(legacyUsageColsBefore.every((col) => usageCols.includes(col)));

  // Pre-existing overrides are backfilled as custom policies.
  const policies = db
    .prepare(
      `SELECT p.user_id, u.email, p.mode, p.daily_requests_limit, p.daily_tokens_limit
         FROM ai_user_quota_policies p
         JOIN users u ON u.id = p.user_id
        ORDER BY u.email`
    )
    .all()
    .map((row) => ({ ...row }));
  assert.deepEqual(policies, [
    {
      user_id: policies[0].user_id,
      email: "legacy-a@example.test",
      mode: "custom",
      daily_requests_limit: 30,
      daily_tokens_limit: 12000,
    },
    {
      user_id: policies[1].user_id,
      email: "legacy-c@example.test",
      mode: "custom",
      daily_requests_limit: null,
      daily_tokens_limit: 7000,
    },
  ]);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_user_quota_policies").get().n,
    legacyOverrides
  );

  // Seeded verification content: 10 published articles, 63 deterministic rules.
  const articles = db
    .prepare("SELECT status, review_status, source, COUNT(*) AS n FROM ai_knowledge_articles GROUP BY 1,2,3")
    .all();
  assert.deepEqual(articles.map((row) => ({ ...row })), [
    { status: "published", review_status: "approved", source: "product_documentation", n: 10 },
  ]);
  const ruleCounts = db
    .prepare("SELECT kind, COUNT(*) AS n FROM ai_scope_rules GROUP BY kind ORDER BY kind")
    .all()
    .map((row) => ({ ...row }));
  assert.deepEqual(ruleCounts, [
    { kind: "allow_keyword", n: 28 },
    { kind: "handoff_keyword", n: 19 },
    { kind: "off_topic_keyword", n: 16 },
  ]);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_scope_rules WHERE enabled = 0").get().n,
    0
  );

  // New indexes exist.
  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_ai_%'")
    .all()
    .map((row) => row.name);
  for (const index of [
    "idx_ai_knowledge_status",
    "idx_ai_knowledge_category",
    "idx_ai_knowledge_updated",
    "idx_ai_knowledge_terms_article",
    "idx_ai_scope_rules_kind_enabled",
    "idx_ai_user_quota_policies_mode",
    "idx_ai_token_buckets_day",
    "idx_ai_token_ledger_user_day",
    "idx_ai_token_ledger_request",
    "idx_ai_token_ledger_idempotency",
    "idx_ai_token_ledger_one_usage",
    "idx_ai_chat_reservations_user_day_policy",
  ]) {
    assert.ok(indexes.includes(index), `index ${index} exists`);
  }
});

test("re-running migrations and restarting on a v18 database is an idempotent no-op", () => {
  const db = getDb();
  const before = snapshot(db);

  // Direct re-run (what a second boot would do after user_version = 18).
  applyMigrations(db);
  assert.equal(db.pragma("user_version", { simple: true }), 18);
  assert.deepEqual(snapshot(db), before);

  // Full close + reopen cycle: same state, no duplicate rows or grants.
  closeDb();
  const reopened = getDb();
  assert.equal(reopened.pragma("user_version", { simple: true }), 18);
  assert.equal(inspectSchema().ok, true);
  assert.deepEqual(snapshot(reopened), before);
  assert.equal(
    reopened.prepare("SELECT COUNT(*) AS n FROM ai_knowledge_articles").get().n,
    10
  );
  assert.equal(reopened.prepare("SELECT COUNT(*) AS n FROM ai_scope_rules").get().n, 63);
  assert.equal(
    reopened.prepare("SELECT COUNT(*) AS n FROM ai_token_ledger").get().n,
    0
  );
});

test("a partial failure during migration 018 rolls back completely and can be retried", () => {
  const failureDbPath = path.join(tmpDir, "partial-v17.db");
  const handle = buildLegacyV17(failureDbPath, { seed: false });
  const permissionsBefore = handle
    .prepare("SELECT COUNT(*) AS n FROM admin_permissions")
    .get().n;

  // Simulate a conflicting pre-existing column so ALTER TABLE in the middle of
  // migration 018 fails after earlier CREATE TABLE statements have executed.
  handle.exec("ALTER TABLE ai_chat_quota_reservations ADD COLUMN policy_mode TEXT");

  assert.throws(
    () => applyMigrations(handle),
    (error) =>
      /Migration 018_ai_support_knowledge_and_quota_ledger\.sql failed/.test(error.message) &&
      /duplicate column name/i.test(error.message)
  );

  // Nothing from the failed attempt survives: no new tables, columns, seeds,
  // permissions, settings and user_version stays at 17.
  assert.equal(handle.pragma("user_version", { simple: true }), 17);
  for (const table of [
    "ai_knowledge_articles",
    "ai_knowledge_terms",
    "ai_scope_rules",
    "ai_user_quota_policies",
    "ai_token_daily_buckets",
    "ai_token_ledger",
  ]) {
    assert.equal(tableExists(handle, table), false, `${table} rolled back`);
  }
  const reservationCols = columnNames(handle, "ai_chat_quota_reservations");
  assert.ok(reservationCols.includes("policy_mode"), "simulated conflicting column only");
  for (const col of [
    "daily_requests_limit",
    "daily_tokens_limit",
    "charged_tokens",
    "usage_source",
    "settled_at",
  ]) {
    assert.equal(reservationCols.includes(col), false, `${col} rolled back`);
  }
  assert.equal(columnNames(handle, "ai_usage_events").includes("usage_source"), false);
  assert.equal(
    handle.prepare("SELECT COUNT(*) AS n FROM admin_permissions").get().n,
    permissionsBefore
  );
  assert.equal(
    handle.prepare("SELECT COUNT(*) AS n FROM ai_settings WHERE key = 'quota_timezone'").get().n,
    0
  );

  // Remove the conflicting column and retry: the migration now completes.
  handle.exec("ALTER TABLE ai_chat_quota_reservations DROP COLUMN policy_mode");
  applyMigrations(handle);
  assert.equal(handle.pragma("user_version", { simple: true }), 18);
  assert.equal(handle.prepare("SELECT COUNT(*) AS n FROM ai_knowledge_articles").get().n, 10);
  assert.equal(handle.prepare("SELECT COUNT(*) AS n FROM ai_scope_rules").get().n, 63);
  assert.equal(
    handle.prepare("SELECT COUNT(*) AS n FROM admin_permissions").get().n,
    permissionsBefore + 6
  );
  assert.equal(
    handle.prepare("SELECT value FROM ai_settings WHERE key = 'quota_timezone'").get().value,
    "UTC"
  );
  assert.equal(handle.pragma("foreign_key_check").length, 0);
  handle.close();
});

test("VACUUM INTO backup and file restore preserve knowledge, quota buckets and token debt", () => {
  const db = getDb();
  const SETTINGS = Object.freeze({
    daily_requests_per_user: 10,
    daily_tokens_per_user: 1000,
    daily_requests_global: 500,
    max_output_tokens: 64,
    chat_enabled: true,
  });
  const D0 = "2026-03-10";
  const D1 = "2026-03-11";
  const now0 = new Date(`${D0}T10:00:00.000Z`);
  const now1 = new Date(`${D1}T00:00:05.000Z`);

  const ownerId = db
    .prepare("SELECT id FROM administrators WHERE username = 'legacy-owner'")
    .get().id;
  const userId = (email) => db.prepare("SELECT id FROM users WHERE email = ?").get(email).id;
  const userA = userId("legacy-a@example.test");
  const userB = userId("legacy-b@example.test");

  function recordAndSettle(userIdValue, requestId, tokens, now) {
    const admission = quota.reserveQuotaSlot({
      requestId,
      userId: userIdValue,
      conversationId: null,
      settings: SETTINGS,
      now,
    });
    assert.equal(admission.ok, true, `${requestId} admitted`);
    const day = admission.quotaDay;
    const prompt = Math.floor(tokens / 2);
    gatewayRepo.insertUsageEvent({
      request_id: requestId,
      user_id: userIdValue,
      event_type: "completion",
      quota_day: day,
      prompt_tokens: prompt,
      completion_tokens: tokens - prompt,
      total_tokens: tokens,
      usage_source: "provider",
    });
    const settled = quota.settleReservation(requestId, {
      status: "committed",
      usage: { total_tokens: tokens },
      usageSource: "provider",
      now,
    });
    assert.equal(settled.settled, true);
    return { admission, day };
  }

  // User B inherits 1000 tokens/day; a 1500-token request overshoots to -500.
  const first = recordAndSettle(userB, "bk-r1", 1500, now0);
  assert.equal(first.day, D0);
  // User A uses its backfilled custom allowance (12000 tokens / 30 requests).
  const second = recordAndSettle(userA, "bk-r2", 400, now0);
  assert.equal(second.day, D0);

  const debtStatus = quota.getUserQuotaStatus(userB, { settings: SETTINGS, now: now0 });
  assert.equal(debtStatus.tokens.allowance, 1000);
  assert.equal(debtStatus.tokens.used, 1500);
  assert.equal(debtStatus.tokens.balance, -500);
  assert.equal(debtStatus.tokens.debt, 500);
  assert.equal(debtStatus.blocked.reason, "token_debt");
  assert.equal(debtStatus.recovery.kind, "debt_repayment");
  assert.equal(debtStatus.recovery.days_until_clear, 1);

  // A draft article exists only so the backup has non-seeded knowledge data.
  db.prepare(
    `INSERT INTO ai_knowledge_articles
       (slug, title, category, tags, content, source, status, review_status, priority)
     VALUES ('backup-draft', 'Backup draft', 'general', '', 'Draft kept in backup',
             'manual', 'draft', 'pending', 100)`
  ).run();

  const backupPath = path.join(tmpDir, "backup-v18.db");
  const escapedBackupPath = backupPath.replace(/'/g, "''");
  db.exec(`VACUUM INTO '${escapedBackupPath}'`);
  assert.ok(fs.existsSync(backupPath));
  assert.ok(fs.statSync(backupPath).size > 0, "backup file is not empty");

  // The backup file itself is a complete, consistent v18 database.
  const backupHandle = openDatabase(backupPath, "auto");
  assert.equal(backupHandle.pragma("user_version", { simple: true }), 18);
  assert.equal(backupHandle.pragma("integrity_check", { simple: true }), "ok");
  assert.equal(backupHandle.pragma("foreign_key_check").length, 0);
  assert.equal(backupHandle.prepare("SELECT COUNT(*) AS n FROM ai_knowledge_articles").get().n, 11);
  const backupSnapshot = snapshot(backupHandle);
  backupHandle.close();
  assert.deepEqual(snapshot(db), backupSnapshot, "live DB matches backup at snapshot time");

  // Mutations after the backup must disappear on restore.
  quota.adjustTodayTokens({
    userId: userB,
    amount: 2000,
    reason: "goodwill credit after backup",
    idempotencyKey: "bk-adjust-1",
    adminId: ownerId,
    settings: SETTINGS,
    now: now0,
  });
  quota.setUserQuotaPolicy({
    userId: userB,
    mode: "custom",
    dailyRequestsLimit: 5,
    dailyTokensLimit: 400,
    adminId: ownerId,
    reason: "post-backup policy change",
    now: now0,
  });
  recordAndSettle(userB, "bk-r-after", 100, now0);
  db.prepare(
    `INSERT INTO ai_knowledge_articles
       (slug, title, category, tags, content, source, status, review_status, priority)
     VALUES ('post-backup', 'Post backup', 'general', '', 'Should not survive restore',
             'manual', 'draft', 'pending', 100)`
  ).run();
  assert.notDeepEqual(snapshot(db), backupSnapshot);

  // Restore: stop the app connection, replace the database file with the
  // backup (and drop stale WAL/SHM side files), then boot through getDb().
  closeDb();
  for (const suffix of ["", "-wal", "-shm"]) {
    fs.rmSync(legacyPath + suffix, { force: true });
  }
  fs.copyFileSync(backupPath, legacyPath);
  const restored = getDb();

  assert.equal(restored.pragma("user_version", { simple: true }), 18);
  const restoredSchema = inspectSchema();
  assert.equal(restoredSchema.ok, true);
  assert.deepEqual(restoredSchema.missing, []);
  assert.deepEqual(restoredSchema.foreignKeyErrors, []);
  assert.deepEqual(snapshot(restored), backupSnapshot, "restored DB matches backup");
  assert.equal(
    restored
      .prepare("SELECT COUNT(*) AS n FROM ai_knowledge_articles WHERE slug = 'post-backup'")
      .get().n,
    0
  );
  assert.equal(
    restored
      .prepare("SELECT COUNT(*) AS n FROM ai_user_quota_policies WHERE user_id = ?")
      .get(userB).n,
    0
  );

  // The debt recorded before the backup survived the restore and still blocks
  // admissions on the same day.
  const restoredDebt = quota.getUserQuotaStatus(userB, { settings: SETTINGS, now: now0 });
  assert.equal(restoredDebt.tokens.balance, -500);
  assert.equal(restoredDebt.tokens.debt, 500);
  assert.equal(restoredDebt.blocked.reason, "token_debt");

  const blocked = quota.reserveQuotaSlot({
    requestId: "bk-r-blocked",
    userId: userB,
    settings: SETTINGS,
    now: now0,
  });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "token_debt");

  // Next day's materialised bucket repays the carried debt first, then allows
  // new usage again — proving recovery after restore is fully functional.
  const nextDay = recordAndSettle(userB, "bk-r3", 100, now1);
  assert.equal(nextDay.day, D1);

  const bucketD1 = restored
    .prepare(
      `SELECT allowance_tokens, debt_opening, adjustment_tokens, waived_tokens, policy_mode
         FROM ai_token_daily_buckets WHERE user_id = ? AND quota_day = ?`
    )
    .get(userB, D1);
  assert.deepEqual({ ...bucketD1 }, {
    allowance_tokens: 1000,
    debt_opening: 500,
    adjustment_tokens: 0,
    waived_tokens: 0,
    policy_mode: "inherit",
  });
  const ledgerD1 = restored
    .prepare(
      `SELECT entry_type, amount, idempotency_key FROM ai_token_ledger
        WHERE user_id = ? AND quota_day = ? ORDER BY id`
    )
    .all(userB, D1)
    .map((row) => ({ ...row }));
  assert.deepEqual(ledgerD1, [
    { entry_type: "grant", amount: 1000, idempotency_key: `grant:${userB}:${D1}` },
    { entry_type: "auto_repay", amount: 500, idempotency_key: `repay:${userB}:${D1}` },
    { entry_type: "usage", amount: -100, idempotency_key: null },
  ]);

  const afterRepay = quota.getUserQuotaStatus(userB, { settings: SETTINGS, now: now1 });
  assert.equal(afterRepay.tokens.allowance, 1000);
  assert.equal(afterRepay.tokens.used, 100);
  assert.equal(afterRepay.tokens.balance, 400);
  assert.equal(afterRepay.tokens.debt, 0);
  assert.equal(afterRepay.blocked, null);
});
