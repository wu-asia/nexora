/**
 * Nexora AI Phase 1 — database foundation, owner-only AI permissions and
 * AES-256-GCM provider key encryption.
 *
 * Isolated temporary database, no production touch. Covers migration 012,
 * idempotency, foreign keys, conversation isolation and cascade deletion,
 * encryption/decryption/rotation, log hygiene, and permission boundaries
 * including impersonation.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase1-"));
process.env.DB_PATH = path.join(tmpDir, "ai.db");
process.env.IP_SALT = "phase1-ip-salt-value-long-enough";
process.env.FORM_SECRET = "phase1-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "a".repeat(64);
process.env.AI_KEY_ENCRYPTION_SECRET_V2 = "b".repeat(64);
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb, LATEST_VERSION, inspectSchema } = await import(
  "../src/database/index.js"
);
const adminRepo = await import("../src/repositories/admins.js");
const {
  PERMISSION_DEFINITIONS,
  DEFAULT_ADMIN_PERMISSION_KEYS,
  ALL_PERMISSION_KEYS,
} = await import("../src/repositories/adminPermissions.js");
const {
  effectivePermissionsForAdmin,
  hasPermission,
  replaceAdminPermissions,
} = await import("../src/services/adminPermissions.js");
const { requireOwner, requirePermission } = await import("../src/middleware/adminRoles.js");
const {
  encryptApiKey,
  decryptApiKey,
  reencryptApiKey,
  maskApiKey,
  isAiKeyEncryptionConfigured,
} = await import("../src/utils/aiKeyEncryption.js");
const { hashPassword } = await import("../src/utils/password.js");

const AI_PERMISSION_KEYS = [
  "ai.providers.manage",
  "ai.models.manage",
  "ai.settings.manage",
  "ai.logs.view",
  "ai.usage.view",
  "ai.knowledge.view",
  "ai.knowledge.manage",
  "ai.prompt.manage",
  "ai.quota.view",
  "ai.quota.manage",
  "ai.quota.waive",
];
const AI_TABLES = [
  "ai_providers",
  "ai_provider_secrets",
  "ai_models",
  "ai_routing_policies",
  "ai_settings",
  "ai_conversations",
  "ai_messages",
  "ai_request_logs",
  "ai_usage_events",
];

let db = getDb();
const app = createApp();
let server;
let baseUrl;

const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");
const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

function seedUser(email) {
  return Number(
    db
      .prepare(
        `INSERT INTO users (email, password_hash, display_name, status, email_verified_at)
         VALUES (?, ?, ?, 'active', datetime('now'))`
      )
      .run(email, "scrypt$test$hash", email.split("@")[0]).lastInsertRowid
  );
}

function seedProvider(name = "njfu-ai-hub") {
  return Number(
    db
      .prepare(
        `INSERT INTO ai_providers (name, display_name, protocol, base_url, status)
         VALUES (?, ?, 'openai-compatible', 'https://acm.njfu.edu.cn/aihub/api/v1', 'inactive')`
      )
      .run(name, name).lastInsertRowid
  );
}

function seedModel(providerId, modelId) {
  return Number(
    db
      .prepare(
        `INSERT INTO ai_models (provider_id, model_id, display_name, enabled, supports_streaming)
         VALUES (?, ?, ?, 1, 0)`
      )
      .run(providerId, modelId, modelId).lastInsertRowid
  );
}

function seedEncryptedSecret(providerId, plaintext) {
  const encrypted = encryptApiKey(plaintext);
  return Number(
    db
      .prepare(
        `INSERT INTO ai_provider_secrets
           (provider_id, secret_version, encryption_key_version, algorithm,
            ciphertext, iv, auth_tag, key_hint, status, activated_at)
         VALUES (?, 1, ?, ?, ?, ?, ?, ?, 'active', datetime('now'))`
      )
      .run(
        providerId,
        encrypted.keyVersion,
        encrypted.algorithm,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.authTag,
        maskApiKey(plaintext)
      ).lastInsertRowid
  );
}

async function makeAdmin(email, role, { mustChangePassword = false, password = "" } = {}) {
  const id = adminRepo.insertAdminByEmail({
    email,
    role,
    displayName: email.split("@")[0],
    passwordHash: password ? await hashPassword(password) : `random$${'a'.repeat(64)}`,
    mustChangePassword,
  });
  const token = crypto.randomBytes(24).toString("base64url");
  const csrf = crypto.randomBytes(24).toString("base64url");
  adminRepo.insertSession({
    id: sha256(token),
    adminId: id,
    expiresAt: future,
    maxExpiresAt: future,
    csrfHash: sha256(csrf),
  });
  return { id, cookie: `nexora_admin=${token}`, csrf, token };
}

// ---------------------------------------------------------------------------
// Migration 012
// ---------------------------------------------------------------------------

test("migration 012 applies cleanly and creates all nine tables", () => {
  assert.equal(LATEST_VERSION, 18);
  assert.equal(db.pragma("user_version", { simple: true }), 18);
  const report = inspectSchema();
  assert.equal(report.ok, true);
  assert.equal(report.integrity, "ok");
  assert.deepEqual(report.missing, []);
  assert.equal(report.foreignKeyErrors.length, 0);
  for (const table of AI_TABLES) {
    assert.ok(report.tables.includes(table), `missing ${table}`);
  }
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_settings").get().n,
    11
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_provider_secrets").get().n,
    0
  );
});

test("required query indexes exist on the AI tables", () => {
  const indexes = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'index'")
    .all()
    .map((row) => row.name);
  for (const name of [
    "idx_ai_providers_status_priority",
    "idx_ai_provider_secret_one_active",
    "idx_ai_models_provider_enabled",
    "idx_ai_conversations_user_updated",
    "idx_ai_messages_conversation_id",
    "idx_ai_request_logs_created",
    "idx_ai_usage_user_day",
  ]) {
    assert.ok(indexes.includes(name), `missing index ${name}`);
  }
});

test("re-initialising the database is idempotent and preserves rows", () => {
  const providerId = seedProvider("idempotent-provider");
  seedModel(providerId, "deepseek-flash");
  closeDb();

  db = getDb();
  assert.equal(db.pragma("user_version", { simple: true }), 18);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_providers").get().n,
    1
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_models").get().n,
    1
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_settings").get().n,
    11
  );
});

test("foreign keys are declared and enforced", () => {
  const expectations = {
    ai_provider_secrets: ["ai_providers"],
    ai_models: ["ai_providers"],
    ai_routing_policies: ["ai_models"],
    ai_conversations: ["users", "ai_models", "ai_routing_policies"],
    ai_messages: ["ai_conversations", "ai_models", "ai_providers", "ai_request_logs"],
    ai_request_logs: ["users", "ai_conversations", "ai_providers", "ai_models", "ai_routing_policies"],
    ai_usage_events: ["users", "ai_conversations", "ai_messages", "ai_request_logs", "ai_providers", "ai_models"],
  };
  for (const [table, parents] of Object.entries(expectations)) {
    const referenced = db.pragma(`foreign_key_list(${table})`).map((fk) => fk.table);
    for (const parent of parents) {
      assert.ok(referenced.includes(parent), `${table} should reference ${parent}`);
    }
  }
  assert.throws(() =>
    db
      .prepare(
        `INSERT INTO ai_messages (conversation_id, role, content)
         VALUES (999999, 'user', 'orphan')`
      )
      .run()
  );
});

test("provider deletion cascades to secrets and models, and unique constraints hold", () => {
  const providerId = seedProvider("cascade-provider");
  seedModel(providerId, "glm-5.3");
  seedEncryptedSecret(providerId, "sk-cascade-test-key-1234");
  assert.throws(() =>
    seedEncryptedSecret(providerId, "sk-second-active-key-5678")
  );

  db.prepare("DELETE FROM ai_providers WHERE id = ?").run(providerId);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_models WHERE provider_id = ?").get(providerId).n,
    0
  );
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_provider_secrets WHERE provider_id = ?").get(providerId).n,
    0
  );
});

test("routing policies enforce primary/fallback constraints", () => {
  const providerId = seedProvider("routing-provider");
  const primary = seedModel(providerId, "deepseek-flash");
  const fallback = seedModel(providerId, "glm-5.3");
  const insert = db.prepare(
    `INSERT INTO ai_routing_policies (name, primary_model_id, fallback_model_id)
     VALUES (?, ?, ?)`
  );
  assert.throws(() => insert.run("same-model", primary, primary));
  insert.run("default", primary, fallback);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_routing_policies WHERE name = 'default'").get().n,
    1
  );
  assert.throws(() => insert.run("default", primary, fallback));
});

// ---------------------------------------------------------------------------
// Conversation isolation, cascade deletion, stats separation
// ---------------------------------------------------------------------------

test("conversations and messages are isolated per user", () => {
  const alice = seedUser("alice@example.test");
  const bob = seedUser("bob@example.test");
  const providerId = seedProvider("chat-provider");
  const modelId = seedModel(providerId, "deepseek-flash");

  const aliceConv = Number(
    db
      .prepare(
        `INSERT INTO ai_conversations (user_id, title, model_id)
         VALUES (?, 'Alice private', ?)`
      )
      .run(alice, modelId).lastInsertRowid
  );
  const bobConv = Number(
    db
      .prepare(
        `INSERT INTO ai_conversations (user_id, title, model_id)
         VALUES (?, 'Bob private', ?)`
      )
      .run(bob, modelId).lastInsertRowid
  );
  db.prepare(
    `INSERT INTO ai_messages (conversation_id, role, content) VALUES (?, 'user', ?)`
  ).run(aliceConv, "Alice secret message");
  db.prepare(
    `INSERT INTO ai_messages (conversation_id, role, content) VALUES (?, 'user', ?)`
  ).run(bobConv, "Bob secret message");

  const aliceRows = db
    .prepare(
      `SELECT m.content FROM ai_messages m
         JOIN ai_conversations c ON c.id = m.conversation_id
        WHERE c.user_id = ?`
    )
    .all(alice);
  assert.deepEqual(aliceRows, [{ content: "Alice secret message" }]);

  const bobRows = db
    .prepare(
      `SELECT m.content FROM ai_messages m
         JOIN ai_conversations c ON c.id = m.conversation_id
        WHERE c.user_id = ?`
    )
    .all(bob);
  assert.deepEqual(bobRows, [{ content: "Bob secret message" }]);
});

test("deleting a conversation removes its messages in a transaction and keeps telemetry", () => {
  const userId = seedUser("delete@example.test");
  const providerId = seedProvider("delete-provider");
  const modelId = seedModel(providerId, "deepseek-flash");
  const convId = Number(
    db
      .prepare("INSERT INTO ai_conversations (user_id, title, model_id) VALUES (?, 'Delete me', ?)")
      .run(userId, modelId).lastInsertRowid
  );
  const logId = Number(
    db
      .prepare(
        `INSERT INTO ai_request_logs (user_id, conversation_id, provider_id, model_id, protocol, status,
                                      prompt_tokens, completion_tokens, total_tokens)
         VALUES (?, ?, ?, ?, 'openai-compatible', 'success', 10, 20, 30)`
      )
      .run(userId, convId, providerId, modelId).lastInsertRowid
  );
  const msgId = Number(
    db
      .prepare(
        `INSERT INTO ai_messages (conversation_id, role, content, request_log_id, total_tokens)
         VALUES (?, 'assistant', 'stored answer', ?, 30)`
      )
      .run(convId, logId).lastInsertRowid
  );
  db.prepare(
    `INSERT INTO ai_usage_events (user_id, conversation_id, message_id, request_log_id,
                                  provider_id, model_id, event_type, quota_day, total_tokens)
     VALUES (?, ?, ?, ?, ?, ?, 'completion', '2026-12-30', 30)`
  ).run(userId, convId, msgId, logId, providerId, modelId);

  const deleteConversation = db.transaction((id) => {
    db.prepare("DELETE FROM ai_messages WHERE conversation_id = ?").run(id);
    db.prepare("DELETE FROM ai_conversations WHERE id = ?").run(id);
  });
  deleteConversation(convId);

  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_messages WHERE conversation_id = ?").get(convId).n, 0);
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM ai_conversations WHERE id = ?").get(convId).n, 0);
  const log = db.prepare("SELECT * FROM ai_request_logs WHERE id = ?").get(logId);
  assert.ok(log, "telemetry must survive conversation deletion");
  assert.equal(log.conversation_id, null);
  assert.equal(log.total_tokens, 30);
  const usage = db.prepare("SELECT * FROM ai_usage_events WHERE request_log_id = ?").get(logId);
  assert.ok(usage, "usage ledger must survive conversation deletion");
  assert.equal(usage.conversation_id, null);
  assert.equal(usage.message_id, null);
});

// ---------------------------------------------------------------------------
// AES-256-GCM key encryption
// ---------------------------------------------------------------------------

test("API key encryption uses random IV, stores auth tag and key version, and round-trips", () => {
  const secret = "sk-njfu-very-sensitive-key-987654321";
  const first = encryptApiKey(secret);
  const second = encryptApiKey(secret);
  assert.equal(first.algorithm, "aes-256-gcm");
  assert.equal(first.keyVersion, 1);
  assert.notEqual(first.iv, second.iv);
  assert.notEqual(first.ciphertext, second.ciphertext);
  assert.equal(Buffer.from(first.iv, "base64").length, 12);
  assert.equal(Buffer.from(first.authTag, "base64").length, 16);
  assert.ok(!first.ciphertext.includes(secret));
  assert.equal(decryptApiKey(first, { purpose: "provider-call" }), secret);
});

test("wrong master key, tampered ciphertext/tag and missing purpose cannot decrypt", () => {
  const encrypted = encryptApiKey("sk-do-not-leak-1234567890");
  const wrongKeyEnv = { AI_KEY_ENCRYPTION_SECRET: "c".repeat(64) };
  assert.throws(
    () => decryptApiKey(encrypted, { purpose: "provider-call", env: wrongKeyEnv }),
    (error) => error.code === "ai_key_decryption_failed" && !error.message.includes("sk-do-not-leak")
  );
  assert.throws(
    () => decryptApiKey({ ...encrypted, authTag: Buffer.alloc(16).toString("base64") }, { purpose: "provider-call" }),
    (error) => error.code === "ai_key_decryption_failed"
  );
  assert.throws(
    () => decryptApiKey({ ...encrypted, keyVersion: 2 }, { purpose: "provider-call" }),
    (error) => error.code === "ai_key_decryption_failed"
  );
  assert.throws(
    () => decryptApiKey(encrypted, { purpose: "provider-call", env: { AI_KEY_ENCRYPTION_SECRET: "d".repeat(64) } }),
    (error) => error.code === "ai_key_decryption_failed"
  );
  assert.throws(
    () => decryptApiKey(encrypted),
    (error) => error.code === "ai_key_decryption_forbidden"
  );
  assert.throws(
    () => decryptApiKey(encrypted, { purpose: "admin-preview" }),
    (error) => error.code === "ai_key_decryption_forbidden"
  );
});

test("missing or reused master key fails closed — never plaintext", () => {
  const emptyEnv = { IP_SALT: process.env.IP_SALT, FORM_SECRET: process.env.FORM_SECRET };
  assert.equal(isAiKeyEncryptionConfigured(emptyEnv), false);
  assert.throws(
    () => encryptApiKey("sk-plaintext-not-allowed", { env: emptyEnv }),
    (error) => error.code === "ai_key_encryption_unavailable"
  );
  const reusedSaltEnv = {
    AI_KEY_ENCRYPTION_SECRET: process.env.IP_SALT,
    IP_SALT: process.env.IP_SALT,
    FORM_SECRET: process.env.FORM_SECRET,
  };
  assert.equal(isAiKeyEncryptionConfigured(reusedSaltEnv), false);
  assert.throws(
    () => encryptApiKey("sk-plaintext-not-allowed", { env: reusedSaltEnv }),
    (error) => error.code === "ai_key_encryption_unavailable"
  );
  const reusedFormEnv = {
    AI_KEY_ENCRYPTION_SECRET: process.env.FORM_SECRET,
    IP_SALT: process.env.IP_SALT,
    FORM_SECRET: process.env.FORM_SECRET,
  };
  assert.equal(isAiKeyEncryptionConfigured(reusedFormEnv), false);
  assert.throws(() => encryptApiKey("sk-plaintext-not-allowed", { env: reusedFormEnv }));
  assert.equal(isAiKeyEncryptionConfigured({ AI_KEY_ENCRYPTION_SECRET: "a".repeat(64) }), true);
});

test("master-key rotation re-encrypts under the next version", () => {
  const secret = "sk-rotate-me-abcdef123456";
  const v1 = encryptApiKey(secret, { version: 1 });
  const v2 = reencryptApiKey(v1, { toVersion: 2 });
  assert.equal(v2.keyVersion, 2);
  assert.notEqual(v2.ciphertext, v1.ciphertext);
  assert.equal(decryptApiKey(v2, { purpose: "provider-call" }), secret);
  // Version 1 AAD is bound to keyVersion 1; v2 ciphertext cannot be read as v1.
  assert.throws(
    () => decryptApiKey({ ...v2, keyVersion: 1 }, { purpose: "provider-call" }),
    (error) => error.code === "ai_key_decryption_failed"
  );
});

test("stored secrets and application logs never contain the real API key", () => {
  const secret = "sk-super-secret-nexora-ai-key-ZXCVBNM";
  const providerId = seedProvider("secret-hygiene-provider");
  const rowId = seedEncryptedSecret(providerId, secret);
  const row = db.prepare("SELECT * FROM ai_provider_secrets WHERE id = ?").get(rowId);
  for (const [column, value] of Object.entries(row)) {
    assert.ok(
      typeof value !== "string" || !value.includes(secret),
      `plaintext API key leaked in column ${column}`
    );
  }
  assert.equal(row.key_hint, maskApiKey(secret));
  assert.equal(row.key_hint.includes(secret), false);

  const captured = [];
  const originals = ["log", "warn", "error", "info", "debug"].map((level) => {
    const fn = console[level];
    console[level] = (...args) => {
      captured.push(args.map(String).join(" "));
      return fn.apply(console, args);
    };
    return [level, fn];
  });
  try {
    const encrypted = encryptApiKey(secret);
    decryptApiKey(encrypted, { purpose: "provider-call" });
    assert.throws(() =>
      decryptApiKey(encrypted, { purpose: "provider-call", env: { AI_KEY_ENCRYPTION_SECRET: "e".repeat(64) } })
    );
    reencryptApiKey(encrypted, { toVersion: 2 });
    assert.equal(decryptApiKey(encrypted, { purpose: "provider-call" }), secret);
  } finally {
    for (const [level, fn] of originals) console[level] = fn;
  }
  for (const line of captured) {
    assert.equal(line.includes(secret), false, "real API key appeared in logs");
  }
});

// ---------------------------------------------------------------------------
// Permission boundaries
// ---------------------------------------------------------------------------

test("migration 012 catalogue and code mirror agree on five owner-only AI keys", () => {
  const rows = db
    .prepare("SELECT key, owner_only FROM admin_permissions WHERE group_name = 'ai' ORDER BY key")
    .all();
  assert.deepEqual(
    rows.map((row) => row.key),
    [...AI_PERMISSION_KEYS].sort()
  );
  assert.ok(rows.every((row) => row.owner_only === 1));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM admin_permissions").get().n, 28);
  assert.equal(PERMISSION_DEFINITIONS.length, 28);
  for (const key of AI_PERMISSION_KEYS) {
    const definition = PERMISSION_DEFINITIONS.find((item) => item.key === key);
    assert.ok(definition && definition.ownerOnly === true && definition.group === "ai");
    assert.ok(ALL_PERMISSION_KEYS.includes(key));
    assert.equal(DEFAULT_ADMIN_PERMISSION_KEYS.includes(key), false);
  }
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM admin_permission_grants").get().n,
    0,
    "migration must not seed any grants"
  );
});

test("Owner holds every AI permission without grant rows", async () => {
  const owner = await makeAdmin("ai-owner@example.test", "owner");
  const admin = await makeAdmin("ai-admin@example.test", "admin");
  assert.deepEqual(
    effectivePermissionsForAdmin(owner.id),
    [...ALL_PERMISSION_KEYS].sort()
  );
  for (const key of AI_PERMISSION_KEYS) {
    assert.equal(hasPermission(owner.id, key), true);
    assert.equal(hasPermission(admin.id, key), false);
  }
  const res = await fetch(`${baseUrl}/api/admin/console/me`, {
    headers: { Cookie: owner.cookie },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.permissions.length, 28);
  for (const key of AI_PERMISSION_KEYS) assert.ok(body.permissions.includes(key));

  const meAdmin = await fetch(`${baseUrl}/api/admin/console/me`, {
    headers: { Cookie: admin.cookie },
  });
  const adminBody = await meAdmin.json();
  assert.deepEqual(adminBody.permissions, [...DEFAULT_ADMIN_PERMISSION_KEYS].sort());
});

test("ordinary Admin cannot receive AI permissions via the grant API or hand-inserted rows", async () => {
  const admin = await makeAdmin("ai-grant-target@example.test", "admin");
  const owner = await makeAdmin("ai-grant-actor@example.test", "owner");
  assert.throws(
    () =>
      replaceAdminPermissions({
        adminId: admin.id,
        keys: [...DEFAULT_ADMIN_PERMISSION_KEYS, "ai.logs.view"],
        actorId: owner.id,
      }),
    (error) => error.code === "permission_not_grantable"
  );
  // Even a hand-inserted grant row is ignored by the live permission check.
  db.prepare(
    `INSERT OR IGNORE INTO admin_permission_grants (admin_id, permission_key)
     VALUES (?, 'ai.usage.view')`
  ).run(admin.id);
  assert.equal(hasPermission(admin.id, "ai.usage.view"), false);
});

function invokeGuard(guard, req = {}) {
  return new Promise((resolve) => guard(req, {}, (error) => resolve(error || null)));
}

test("requireOwner and requirePermission block AI access; impersonation cannot bypass", async () => {
  const owner = await makeAdmin("ai-imp-owner@example.test", "owner", {
    password: "Owner-Password-For-AI-1",
  });
  const target = await makeAdmin("ai-imp-target@example.test", "admin");

  assert.equal(
    (await invokeGuard(requireOwner, { admin: { id: owner.id, role: "owner" } }))?.code,
    undefined
  );
  assert.equal(
    (await invokeGuard(requireOwner, { admin: { id: target.id, role: "admin" } }))?.code,
    "forbidden"
  );
  for (const key of AI_PERMISSION_KEYS) {
    assert.equal(
      (await invokeGuard(requirePermission(key), { admin: { id: owner.id, role: "owner" } }))?.code,
      undefined
    );
    assert.equal(
      (await invokeGuard(requirePermission(key), { admin: { id: target.id, role: "admin" } }))?.code,
      "forbidden"
    );
    // Impersonating an admin whose role was changed to owner mid-session still
    // cannot execute an Owner-only action.
    assert.equal(
      (await invokeGuard(requireOwner, {
        admin: { id: owner.id, role: "owner", auth: "impersonation" },
        impersonation: { id: 1 },
      }))?.code,
      "forbidden"
    );
    assert.equal(
      (await invokeGuard(requirePermission(key), {
        admin: { id: target.id, role: "admin", auth: "impersonation" },
        impersonation: { id: 1 },
      }))?.code,
      "forbidden"
    );
  }

  // End-to-end: start a real impersonation through the console and verify an
  // Owner-only endpoint is forbidden while it is active.
  const startRes = await fetch(
    `${baseUrl}/api/admin/console/admins/${target.id}/impersonate`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: owner.cookie,
        "X-CSRF-Token": owner.csrf,
      },
      body: JSON.stringify({
        password: "Owner-Password-For-AI-1",
        reason: "AI permission boundary check",
        readOnly: false,
      }),
    }
  );
  assert.equal(startRes.status, 200, await startRes.clone().text());
  const startBody = await startRes.json();
  const impersonationCookie = (startRes.headers.getSetCookie?.() || [])
    .map((line) => line.split(";")[0])
    .find((line) => line.startsWith("nexora_impersonation="));
  assert.ok(impersonationCookie);
  assert.equal(startBody.admin.auth, "impersonation");
  const blocked = await fetch(`${baseUrl}/api/admin/console/email-domains`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Cookie: `${owner.cookie}; ${impersonationCookie}`,
      "X-CSRF-Token": owner.csrf,
    },
    body: JSON.stringify({ domain: "impersonation-ai.test" }),
  });
  assert.equal(blocked.status, 403);
  assert.equal((await blocked.json()).error, "forbidden");
  const me = await fetch(`${baseUrl}/api/admin/console/me`, {
    headers: { Cookie: `${owner.cookie}; ${impersonationCookie}` },
  });
  assert.equal(me.status, 200);
  const meBody = await me.json();
  assert.equal(meBody.admin.role, "admin");
  for (const key of AI_PERMISSION_KEYS) {
    assert.ok(!meBody.permissions.includes(key), `impersonation exposed ${key}`);
  }
});
