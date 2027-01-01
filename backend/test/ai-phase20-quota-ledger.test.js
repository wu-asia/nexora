/**
 * Nexora AI Phase 20 — dual-bucket quota, token overage / cross-day debt and
 * admin quota operations tests on a real SQLite database.
 *
 * Cases 1–8 from the specification are exercised through the real admission
 * and settlement transactions (no mocked balance fields):
 *   1 overshoot completes, balance goes negative, next request blocked
 *   2 next day's grant repays the debt first (10000 - 1500 = 8500)
 *   3 second day consumption creates new debt (-500), repaid the day after
 *   4 debt (25000) larger than the daily grant: whole-day repayment, blocked
 *     until the day the debt clears
 *   5 changing global / personal policies or switching modes never erases debt
 *   6 concurrent admissions never reuse a quota slot; settlement is idempotent
 *   7 a request starting before midnight settles to its start-day snapshot
 *   8 partial interruption, retry, provider failure, missing usage and restart
 *     recovery all settle consistently
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-phase20q-"));
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

process.env.DB_PATH = path.join(tmpDir, "ai.db");
process.env.IP_SALT = "phase20q-ip-salt-value-long-enough";
process.env.FORM_SECRET = "phase20q-form-secret-value-long-enough";
process.env.AI_KEY_ENCRYPTION_SECRET = "m".repeat(64);
process.env.ADMIN_TOKEN = "";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const { createUserSession } = await import("../src/services/userAuth.js");
const { userSessionCookie } = await import("../src/middleware/userSession.js");
const quota = await import("../src/ai/quota.js");
const gatewayRepo = await import("../src/repositories/aiGateway.js");
const quotaRepo = await import("../src/repositories/aiQuota.js");
const chatRepo = await import("../src/repositories/aiChat.js");
const { recoverStalePendingChatTurns } = await import("../src/ai/chatRecovery.js");
const { config } = await import("../src/config/index.js");

const db = getDb();
const app = createApp();
const OWNER_CSRF = "phase20q-owner-csrf";
const ADMIN_CSRF = "phase20q-admin-csrf";

let server;
let baseUrl;
let ownerToken;
let adminToken;
let ownerId;
let adminId;
let userSeq = 0;

const BASE_SETTINGS = Object.freeze({
  daily_requests_per_user: 1000,
  daily_tokens_per_user: 10000,
  daily_requests_global: 1000000,
  max_output_tokens: 2048,
  chat_enabled: true,
});

function settingsWith(overrides = {}) {
  return { ...BASE_SETTINGS, ...overrides };
}

const at = (day, time = "10:00:00") => new Date(`${day}T${time}.000Z`);

function usageOf(tokens) {
  const prompt = Math.floor(tokens / 2);
  return { prompt_tokens: prompt, completion_tokens: tokens - prompt, total_tokens: tokens };
}

function seedUser(label = "u", { withSession = false } = {}) {
  userSeq += 1;
  const id = Number(
    db
      .prepare(
        `INSERT INTO users (email, password_hash, display_name, status, email_verified_at, created_at)
         VALUES (?, 'scrypt$test$hash', ?, 'active', datetime('now'), datetime('now'))`
      )
      .run(`${label}-${userSeq}-${crypto.randomUUID().slice(0, 6)}@example.test`, `User ${label}`)
      .lastInsertRowid
  );
  if (!withSession) return { id };
  const session = createUserSession(db.prepare("SELECT * FROM users WHERE id = ?").get(id));
  return {
    id,
    cookie: userSessionCookie(session.token, 3600).split(";")[0],
    csrf: session.csrfToken,
  };
}

function reserve(userId, requestId, now, settings = BASE_SETTINGS) {
  return quota.reserveQuotaSlot({
    requestId,
    userId,
    conversationId: null,
    settings,
    now,
  });
}

function recordUsage(userId, requestId, day, tokens, { eventType = "completion", usageSource = "provider", errorCode = null } = {}) {
  const inserted = gatewayRepo.insertUsageEvent({
    request_id: requestId,
    user_id: userId,
    event_type: eventType,
    quota_day: day,
    ...usageOf(tokens),
    usage_source: usageSource,
    error_code: errorCode,
  });
  return inserted;
}

function settle(requestId, status, tokens, { usageSource = "provider", reason = null, usage = true } = {}) {
  return quota.settleReservation(requestId, {
    status,
    usage: usage ? usageOf(tokens) : null,
    usageSource,
    reason,
  });
}

function ledgerRows(userId) {
  return db
    .prepare("SELECT * FROM ai_token_ledger WHERE user_id = ? ORDER BY id ASC")
    .all(userId);
}

function reservationRow(requestId) {
  return db.prepare("SELECT * FROM ai_chat_quota_reservations WHERE request_id = ?").get(requestId);
}

function statusOf(userId, settings, now) {
  return quota.getUserQuotaStatus(userId, { settings, now });
}

async function api(method, urlPath, { session, csrf, body, cookie } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  else if (session) headers.Cookie = `nexora_admin=${session}`;
  if (csrf) headers["x-csrf-token"] = csrf;
  const hasBody = !["GET", "HEAD", "OPTIONS"].includes(method);
  if (hasBody) headers["content-type"] = "application/json";
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: hasBody ? JSON.stringify(body ?? {}) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* raw */
  }
  return { status: res.status, body: json, text, headers: res.headers };
}

const owner = (method, urlPath, body) =>
  api(method, urlPath, { session: ownerToken, csrf: OWNER_CSRF, body });
const ordinary = (method, urlPath, body) =>
  api(method, urlPath, { session: adminToken, csrf: ADMIN_CSRF, body });

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  ownerId = Number(
    db
      .prepare(
        `INSERT INTO administrators
           (username, password_hash, display_name, role, email, must_change_password, created_at)
         VALUES ('p20q-owner', 'scrypt$test$hash', 'owner', 'owner', 'owner@p20q.test', 0, datetime('now'))`
      )
      .run().lastInsertRowid
  );
  adminId = Number(
    db
      .prepare(
        `INSERT INTO administrators
           (username, password_hash, display_name, role, email, must_change_password, created_at)
         VALUES ('p20q-admin', 'scrypt$test$hash', 'admin', 'admin', 'admin@p20q.test', 0, datetime('now'))`
      )
      .run().lastInsertRowid
  );
  ownerToken = crypto.randomBytes(32).toString("base64url");
  adminToken = crypto.randomBytes(32).toString("base64url");
  const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
  db.prepare(
    `INSERT INTO admin_sessions (id, admin_id, csrf_hash, expires_at, max_expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))`
  ).run(sha256(ownerToken), ownerId, sha256(OWNER_CSRF), future, future);
  db.prepare(
    `INSERT INTO admin_sessions (id, admin_id, csrf_hash, expires_at, max_expires_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, datetime('now'))`
  ).run(sha256(adminToken), adminId, sha256(ADMIN_CSRF), future, future);

  db.prepare("INSERT OR REPLACE INTO ai_settings (key, value, value_type) VALUES ('chat_enabled', 'true', 'boolean')").run();
  db.prepare("INSERT OR REPLACE INTO ai_settings (key, value, value_type) VALUES ('daily_tokens_per_user', '10000', 'integer')").run();
  db.prepare("INSERT OR REPLACE INTO ai_settings (key, value, value_type) VALUES ('daily_requests_per_user', '100', 'integer')").run();
  db.prepare("INSERT OR REPLACE INTO ai_settings (key, value, value_type) VALUES ('daily_requests_global', '100000', 'integer')").run();
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

// ===========================================================================
// Cases 1–3 (same user across three days)
// ===========================================================================

test("case 1: admitted request completes past the allowance, balance turns negative and the next request is blocked", () => {
  const user = seedUser("case1");
  const D1 = "2026-03-01";
  const settings = settingsWith();

  const r1 = reserve(user.id, "c1-r1", at(D1));
  assert.equal(r1.ok, true);
  assert.equal(r1.quotaDay, D1);
  assert.equal(r1.policyMode, "inherit");
  recordUsage(user.id, "c1-r1", D1, 9500);
  const s1 = settle("c1-r1", "committed", 9500);
  assert.equal(s1.settled, true);
  assert.equal(s1.charged_tokens, 9500);

  let status = statusOf(user.id, settings, at(D1));
  assert.equal(status.tokens.used, 9500);
  assert.equal(status.tokens.balance, 500);
  assert.equal(status.tokens.remaining, 500);
  assert.equal(status.tokens.debt, 0);
  assert.equal(status.blocked, null);

  // Admitted while balance > 0: allowed to finish even though it overshoots.
  const r2 = reserve(user.id, "c1-r2", at(D1, "11:00:00"));
  assert.equal(r2.ok, true);
  recordUsage(user.id, "c1-r2", D1, 2000);
  const s2 = settle("c1-r2", "committed", 2000);
  assert.equal(s2.settled, true);
  assert.equal(s2.charged_tokens, 2000);

  status = statusOf(user.id, settings, at(D1, "12:00:00"));
  assert.equal(status.tokens.used, 11500);
  assert.equal(status.tokens.allowance, 10000);
  assert.equal(status.tokens.balance, -1500);
  assert.equal(status.tokens.remaining, 0);
  assert.equal(status.tokens.debt, 1500);
  assert.equal(status.blocked.reason, "token_debt");
  assert.equal(status.recovery.kind, "debt_repayment");

  // Third request on the same day is refused before any provider call.
  const r3 = reserve(user.id, "c1-r3", at(D1, "13:00:00"));
  assert.equal(r3.ok, false);
  assert.equal(r3.reason, "token_debt");
  assert.equal(r3.tokenStatus.debt, 1500);
  assert.equal(reservationRow("c1-r3"), undefined, "blocked request must not create a reservation");
  assert.equal(quota.usedRequestsForDay(user.id, D1), 2);

  // Reservation snapshots captured the policy and quota day.
  const row2 = reservationRow("c1-r2");
  assert.equal(row2.policy_mode, "inherit");
  assert.equal(row2.daily_tokens_limit, 10000);
  assert.equal(row2.charged_tokens, 2000);
  assert.equal(row2.usage_source, "provider");
  assert.ok(row2.settled_at);
});

test("case 2: next day's grant repays the opening debt first (10000 - 1500 = 8500)", () => {
  const user = seedUser("case2");
  const D1 = "2026-03-02";
  const D2 = "2026-03-03";
  const settings = settingsWith();

  reserve(user.id, "c2-r1", at(D1));
  recordUsage(user.id, "c2-r1", D1, 11500);
  settle("c2-r1", "committed", 11500);
  assert.equal(statusOf(user.id, settings, at(D1, "18:00:00")).tokens.debt, 1500);

  const day2 = statusOf(user.id, settings, at(D2, "00:05:00"));
  assert.equal(day2.quota_day, D2);
  assert.equal(day2.tokens.allowance, 10000);
  assert.equal(day2.tokens.debt_opening, 1500);
  assert.equal(day2.tokens.used, 0);
  assert.equal(day2.tokens.balance, 8500);
  assert.equal(day2.tokens.remaining, 8500);
  assert.equal(day2.tokens.debt, 0);
  assert.equal(day2.blocked, null);

  const day2Ledger = ledgerRows(user.id).filter((row) => row.quota_day === D2);
  const grant = day2Ledger.find((row) => row.entry_type === "grant");
  const repay = day2Ledger.find((row) => row.entry_type === "auto_repay");
  assert.equal(grant.amount, 10000);
  assert.equal(repay.amount, 1500);
  assert.equal(day2Ledger.filter((row) => row.entry_type === "grant").length, 1, "grant must be idempotent");
  assert.equal(day2Ledger.filter((row) => row.entry_type === "auto_repay").length, 1);

  // A new request is admitted again on day 2.
  const r = reserve(user.id, "c2-r2", at(D2, "00:10:00"));
  assert.equal(r.ok, true);
  assert.equal(r.quotaDay, D2);
  assert.equal(settle("c2-r2", "committed", 0).settled, true);
});

test("case 3: day-2 consumption creates fresh debt (-500) that is repaid on day 3", () => {
  const user = seedUser("case3");
  const D1 = "2026-03-04";
  const D2 = "2026-03-05";
  const D3 = "2026-03-06";
  const settings = settingsWith();

  reserve(user.id, "c3-r1", at(D1));
  recordUsage(user.id, "c3-r1", D1, 11500);
  settle("c3-r1", "committed", 11500);

  const r2 = reserve(user.id, "c3-r2", at(D2));
  assert.equal(r2.ok, true);
  recordUsage(user.id, "c3-r2", D2, 9000);
  settle("c3-r2", "committed", 9000);
  const day2 = statusOf(user.id, settings, at(D2, "12:00:00"));
  assert.equal(day2.tokens.balance, -500, "10000 - 1500 debt - 9000 usage");
  assert.equal(day2.tokens.debt, 500);
  assert.equal(day2.blocked.reason, "token_debt");
  const blocked = reserve(user.id, "c3-r3", at(D2, "13:00:00"));
  assert.equal(blocked.ok, false);
  assert.equal(blocked.reason, "token_debt");

  const day3 = statusOf(user.id, settings, at(D3, "00:01:00"));
  assert.equal(day3.tokens.debt_opening, 500);
  assert.equal(day3.tokens.balance, 9500);
  assert.equal(day3.tokens.debt, 0);
  assert.equal(day3.blocked, null);
  const repay = ledgerRows(user.id).find((row) => row.quota_day === D3 && row.entry_type === "auto_repay");
  assert.equal(repay.amount, 500);
  const r3 = reserve(user.id, "c3-r3b", at(D3));
  assert.equal(r3.ok, true);
  settle("c3-r3b", "committed", 0);
});

// ===========================================================================
// Case 4: debt larger than the daily grant
// ===========================================================================

test("case 4: a 25000 debt is repaid 10000/day with no new requests until the clearing day", () => {
  const user = seedUser("case4");
  const D0 = "2026-03-10";
  const settings = settingsWith();

  // Day 0: admitted with a fresh allowance, then a large overshoot creates 25000 debt.
  const r0 = reserve(user.id, "c4-r0", at(D0));
  assert.equal(r0.ok, true);
  recordUsage(user.id, "c4-r0", D0, 35000);
  settle("c4-r0", "committed", 35000);
  const d0 = statusOf(user.id, settings, at(D0, "12:00:00"));
  assert.equal(d0.tokens.balance, -25000);
  assert.equal(d0.tokens.debt, 25000);
  assert.equal(d0.blocked.reason, "token_debt");

  const expected = [
    { day: "2026-03-11", opening: 25000, balance: -15000, debt: 15000, blocked: "token_debt", days: 2 },
    { day: "2026-03-12", opening: 15000, balance: -5000, debt: 5000, blocked: "token_debt", days: 1 },
  ];
  for (const [index, exp] of expected.entries()) {
    const day = statusOf(user.id, settings, at(exp.day));
    assert.equal(day.tokens.debt_opening, exp.opening, `${exp.day} opening debt`);
    assert.equal(day.tokens.allowance, 10000);
    assert.equal(day.tokens.balance, exp.balance, `${exp.day} balance`);
    assert.equal(day.tokens.debt, exp.debt);
    assert.equal(day.tokens.remaining, 0);
    assert.equal(day.blocked.reason, exp.blocked);
    assert.equal(day.recovery.kind, "debt_repayment");
    assert.equal(day.recovery.days_until_clear, exp.days);
    const blocked = reserve(user.id, `c4-blocked-${index}`, at(exp.day, "09:00:00"));
    assert.equal(blocked.ok, false);
    assert.equal(blocked.reason, "token_debt");
    const repay = ledgerRows(user.id).find((row) => row.quota_day === exp.day && row.entry_type === "auto_repay");
    assert.equal(repay.amount, 10000, `${exp.day} repays a full day's allowance`);
  }

  // Day 3: only 5000 of the final grant is consumed by the debt; 5000 is usable again.
  const day3 = statusOf(user.id, settings, at("2026-03-13", "00:01:00"));
  assert.equal(day3.tokens.debt_opening, 5000);
  assert.equal(day3.tokens.balance, 5000);
  assert.equal(day3.tokens.debt, 0);
  assert.equal(day3.blocked, null);
  const repay3 = ledgerRows(user.id).find((row) => row.quota_day === "2026-03-13" && row.entry_type === "auto_repay");
  assert.equal(repay3.amount, 5000, "only the remaining debt is repaid");
  const allowed = reserve(user.id, "c4-r3", at("2026-03-13", "09:00:00"));
  assert.equal(allowed.ok, true);
  settle("c4-r3", "committed", 0);
});

// ===========================================================================
// Case 5: policy changes & mode switches never erase debt
// ===========================================================================

test("case 5a: changing global or personal limits keeps the carried debt (new grant repays it first)", () => {
  const user = seedUser("case5a");
  const D1 = "2026-03-20";
  const D2 = "2026-03-21";

  reserve(user.id, "c5a-r1", at(D1), settingsWith());
  recordUsage(user.id, "c5a-r1", D1, 11500);
  settle("c5a-r1", "committed", 11500);

  // Start of day 2 with the old global default: 1500 opening debt.
  const initial = statusOf(user.id, settingsWith(), at(D2, "00:01:00"));
  assert.equal(initial.tokens.debt_opening, 1500);
  assert.equal(initial.tokens.balance, 8500);

  // Global default lowered from 10000 to 4000: 4000 - 1500 debt = 2500, not 4000.
  const lowered = statusOf(user.id, settingsWith({ daily_tokens_per_user: 4000 }), at(D2, "00:02:00"));
  assert.equal(lowered.tokens.allowance, 4000);
  assert.equal(lowered.tokens.debt_opening, 1500);
  assert.equal(lowered.tokens.balance, 2500);
  assert.equal(lowered.tokens.remaining, 2500, "debt must be repaid before new usage");

  // Global default raised again: allowance updates, opening debt is still recorded.
  const raised = statusOf(user.id, settingsWith({ daily_tokens_per_user: 20000 }), at(D2, "00:03:00"));
  assert.equal(raised.tokens.debt_opening, 1500);
  assert.equal(raised.tokens.balance, 18500);

  // Individual custom policy: allowance follows the custom value, debt untouched.
  quota.setUserQuotaPolicy({ userId: user.id, mode: "custom", dailyRequestsLimit: 50, dailyTokensLimit: 8000 });
  const custom = statusOf(user.id, settingsWith(), at(D2, "00:04:00"));
  assert.equal(custom.policy_mode, "custom");
  assert.equal(custom.tokens.allowance, 8000);
  assert.equal(custom.tokens.debt_opening, 1500);
  assert.equal(custom.tokens.balance, 6500);

  // Back to inherit: global default applies, the debt is still there.
  quota.setUserQuotaPolicy({ userId: user.id, mode: "inherit" });
  const inherited = statusOf(user.id, settingsWith({ daily_tokens_per_user: 6000 }), at(D2, "00:05:00"));
  assert.equal(inherited.policy_mode, "inherit");
  assert.equal(inherited.tokens.allowance, 6000);
  assert.equal(inherited.tokens.debt_opening, 1500);
  assert.equal(inherited.tokens.balance, 4500);

  const policyEvents = ledgerRows(user.id).filter((row) => row.entry_type === "policy_change");
  assert.ok(policyEvents.length >= 2, "policy changes are recorded in the ledger history");
});

test("case 5b: switching through unlimited does not erase debt, and unlimited consumption never becomes debt", () => {
  const user = seedUser("case5b");
  const D1 = "2026-03-25";
  const D2 = "2026-03-26";
  const D3 = "2026-03-27";

  // Day 1: overshoot creates 5000 debt (10000 allowance - 15000 usage).
  reserve(user.id, "c5b-r1", at(D1));
  recordUsage(user.id, "c5b-r1", D1, 15000);
  settle("c5b-r1", "committed", 15000);
  assert.equal(statusOf(user.id, settingsWith(), at(D1, "23:00:00")).tokens.debt, 5000);

  // Day 2: unlimited mode (effective from day 2). No bucket is created and
  // usage is exempt from debt.
  quota.setUserQuotaPolicy({ userId: user.id, mode: "unlimited", now: at(D2, "00:00:10") });
  const unlimitedSettings = settingsWith({ daily_requests_per_user: 100000 });
  const unlimitedStatus = statusOf(user.id, unlimitedSettings, at(D2, "08:00:00"));
  assert.equal(unlimitedStatus.policy_mode, "unlimited");
  assert.equal(unlimitedStatus.tokens.unlimited, true);
  assert.equal(unlimitedStatus.blocked, null);
  const r2 = reserve(user.id, "c5b-r2", at(D2, "09:00:00"), unlimitedSettings);
  assert.equal(r2.ok, true);
  assert.equal(r2.policyMode, "unlimited");
  recordUsage(user.id, "c5b-r2", D2, 120000);
  settle("c5b-r2", "committed", 120000);
  assert.equal(quotaRepo.bucketForDay(user.id, D2), null, "unlimited days have no bucket");
  // No usage ledger row is written for unlimited consumption.
  assert.equal(
    ledgerRows(user.id).filter((row) => row.entry_type === "usage" && row.request_id === "c5b-r2").length,
    0
  );

  // Day 3: back to metered (effective from day 3). The 5000 debt from day 1
  // survives; unlimited usage is ignored.
  quota.setUserQuotaPolicy({ userId: user.id, mode: "inherit", now: at(D3, "00:00:10") });
  const back = statusOf(user.id, settingsWith(), at(D3, "00:01:00"));
  assert.equal(back.policy_mode, "inherit");
  assert.equal(back.tokens.debt_opening, 5000, "debt survived the unlimited period");
  assert.equal(back.tokens.used, 0, "exempt unlimited usage must not count against day 3");
  assert.equal(back.tokens.balance, 5000);
  assert.equal(quotaRepo.bucketForDay(user.id, D2), null, "gap day during unlimited stays unmaterialised");
  assert.equal(
    statusOf(user.id, settingsWith(), at(D3, "00:02:00")).tokens.debt_opening,
    5000,
    "reading the status again is idempotent"
  );
});

test("case 5c: disabled and unlimited are explicit modes, never encoded as a zero allowance", () => {
  const user = seedUser("case5c");
  const settings = settingsWith();

  quota.setUserQuotaPolicy({ userId: user.id, mode: "unlimited" });
  let policy = quota.resolveQuotaPolicy(user.id, settings);
  assert.equal(policy.mode, "unlimited");
  assert.equal(policy.daily_requests_limit, null);
  assert.equal(policy.daily_tokens_limit, null);
  assert.equal(policy.request_source, "unlimited");
  assert.equal(policy.token_source, "unlimited");

  quota.setUserQuotaPolicy({ userId: user.id, mode: "disabled" });
  policy = quota.resolveQuotaPolicy(user.id, settings);
  assert.equal(policy.mode, "disabled");
  assert.equal(policy.daily_requests_limit, 0);
  const refused = reserve(user.id, "c5c-r1", at("2026-04-01"), settings);
  assert.equal(refused.ok, false);
  assert.equal(refused.reason, "user_disabled");
  assert.equal(reservationRow("c5c-r1"), undefined);

  // Disabled is not unlimited: after switching to custom, limits apply again.
  quota.setUserQuotaPolicy({
    userId: user.id,
    mode: "custom",
    dailyRequestsLimit: 2,
    dailyTokensLimit: 500,
  });
  const ok = reserve(user.id, "c5c-r2", at("2026-04-02"), settings);
  assert.equal(ok.ok, true);
  assert.equal(ok.policyMode, "custom");
  assert.equal(reservationRow("c5c-r2").daily_requests_limit, 2);
  assert.equal(reservationRow("c5c-r2").daily_tokens_limit, 500);
});

test("case 5d: custom policy can override only one dimension and inherit the other", () => {
  const user = seedUser("case5d");
  const settings = settingsWith({ daily_requests_per_user: 50, daily_tokens_per_user: 10000 });

  quota.setUserQuotaPolicy({ userId: user.id, mode: "custom", dailyRequestsLimit: null, dailyTokensLimit: 3000 });
  let policy = quota.resolveQuotaPolicy(user.id, settings);
  assert.equal(policy.daily_requests_limit, 50, "request limit inherits the global default");
  assert.equal(policy.daily_tokens_limit, 3000, "token limit is overridden");
  assert.equal(policy.request_source, "global");
  assert.equal(policy.token_source, "custom");

  quota.setUserQuotaPolicy({ userId: user.id, mode: "custom", dailyRequestsLimit: 5, dailyTokensLimit: null });
  policy = quota.resolveQuotaPolicy(user.id, settings);
  assert.equal(policy.daily_requests_limit, 5);
  assert.equal(policy.daily_tokens_limit, 10000);
  assert.equal(policy.request_source, "custom");
  assert.equal(policy.token_source, "global");

  // Changing the global token default flows through the inherited dimension only.
  policy = quota.resolveQuotaPolicy(user.id, settingsWith({ daily_requests_per_user: 50, daily_tokens_per_user: 12000 }));
  assert.equal(policy.daily_tokens_limit, 12000);
  assert.equal(policy.daily_requests_limit, 5);
});

// ===========================================================================
// Case 6: concurrency & idempotent settlement
// ===========================================================================

test("case 6a: two admissions cannot share one request slot, and global cap is atomic", async () => {
  const user = seedUser("case6a");
  const settings = settingsWith({ daily_requests_per_user: 1 });
  const [a, b] = await Promise.all([
    Promise.resolve().then(() => reserve(user.id, "c6a-r1", at("2026-04-10"), settings)),
    Promise.resolve().then(() => reserve(user.id, "c6a-r2", at("2026-04-10"), settings)),
  ]);
  assert.equal([a.ok, b.ok].filter(Boolean).length, 1, "exactly one request may be admitted");
  assert.equal([a.reason, b.reason].filter((reason) => reason === "user_quota").length, 1);
  assert.equal(
    db.prepare("SELECT COUNT(*) AS n FROM ai_chat_quota_reservations WHERE user_id = ?").get(user.id).n,
    1
  );

  const u1 = seedUser("case6b1");
  const u2 = seedUser("case6b2");
  const capped = settingsWith({ daily_requests_global: 1, daily_requests_per_user: 10 });
  const [g1, g2] = await Promise.all([
    Promise.resolve().then(() => reserve(u1.id, "c6b-r1", at("2026-04-11"), capped)),
    Promise.resolve().then(() => reserve(u2.id, "c6b-r2", at("2026-04-11"), capped)),
  ]);
  assert.equal([g1.ok, g2.ok].filter(Boolean).length, 1, "global cap is enforced atomically");
  const loser = g1.ok ? g2 : g1;
  assert.equal(loser.reason, "global_quota");
});

test("case 6b: repeated settlement is a no-op — one usage ledger row per request and no double charge", () => {
  const user = seedUser("case6b");
  const D = "2026-04-12";
  const settings = settingsWith();
  const requestId = "c6s-r1";
  reserve(user.id, requestId, at(D));
  recordUsage(user.id, requestId, D, 2500);
  const first = settle(requestId, "committed", 2500);
  assert.equal(first.settled, true);
  assert.equal(first.charged_tokens, 2500);

  // Retry with different/missing usage: the first settlement wins.
  const second = settle(requestId, "committed", 2500);
  assert.equal(second.settled, false);
  assert.equal(second.already.status, "committed");
  assert.equal(second.already.charged_tokens, 2500);
  const third = settle(requestId, "released", 0, { usage: false });
  assert.equal(third.settled, false);

  const usageLedger = ledgerRows(user.id).filter((row) => row.entry_type === "usage");
  assert.equal(usageLedger.length, 1);
  assert.equal(usageLedger[0].amount, -2500);
  assert.equal(usageLedger[0].request_id, requestId);
  assert.equal(reservationRow(requestId).charged_tokens, 2500);

  // Balance is computed from usage events, so retries cannot double count either.
  const status = statusOf(user.id, settings, at(D));
  assert.equal(status.tokens.used, 2500);
  assert.equal(status.tokens.balance, 7500);

  // The duplicate-logical-request rule: one usage event per request id.
  assert.equal(recordUsage(user.id, requestId, D, 2500), false, "duplicate usage event must be ignored");
  assert.equal(statusOf(user.id, settings, at(D)).tokens.used, 2500);
});

// ===========================================================================
// Case 7: cross-day settlement uses the start-day snapshot
// ===========================================================================

test("case 7: a request admitted before midnight settles to its start day and start policy", () => {
  const user = seedUser("case7");
  const D1 = "2026-05-01";
  const D2 = "2026-05-02";
  const settings = settingsWith({ daily_tokens_per_user: 10000, daily_requests_per_user: 5 });

  // Start 23:59:50 on day 1 under inherit (10000 tokens).
  const beforeMidnight = at(D1, "23:59:50");
  const admission = reserve(user.id, "c7-r1", beforeMidnight, settings);
  assert.equal(admission.ok, true);
  assert.equal(admission.quotaDay, D1);

  // Admin switches the user to a strict custom policy while the request is in flight.
  quota.setUserQuotaPolicy({ userId: user.id, mode: "custom", dailyRequestsLimit: 1, dailyTokensLimit: 1000 });

  // The request finishes after midnight (day 2) and consumed 12000 tokens.
  recordUsage(user.id, "c7-r1", D1, 12000);
  const settled = settle("c7-r1", "committed", 12000);
  assert.equal(settled.settled, true);
  assert.equal(settled.quota_day, D1, "settlement booked to the start day");

  const row = reservationRow("c7-r1");
  assert.equal(row.quota_day, D1);
  assert.equal(row.policy_mode, "inherit", "policy snapshot locked at admission");
  assert.equal(row.daily_tokens_limit, 10000);
  assert.equal(row.daily_requests_limit, 5);
  assert.equal(row.charged_tokens, 12000);

  // The day-1 bucket was granted under the admission policy (inherit, 10000)
  // and settlement is booked to that start day — never to day 2.
  const day1 = quotaRepo.bucketForDay(user.id, D1);
  assert.ok(day1, "day 1 bucket must exist");
  assert.equal(day1.allowance_tokens, 10000, "day 1 grant came from the admission policy");
  assert.equal(day1.debt_opening, 0);
  assert.equal(quotaRepo.bucketForDay(user.id, D2), null, "no day 2 bucket created by the late settlement");

  // Viewing day 1 while it is still "today" applies the new effective policy
  // to today's allowance (same rule as case 5a) while usage stays booked to
  // day 1: 1000 allowance - 12000 usage = -11000, debt is never erased.
  const day1Status = statusOf(user.id, settings, at(D1, "23:59:59"));
  assert.equal(day1Status.policy_mode, "custom");
  assert.equal(day1Status.tokens.allowance, 1000);
  assert.equal(day1Status.tokens.used, 12000);
  assert.equal(day1Status.tokens.balance, -11000);
  assert.equal(day1Status.tokens.debt, 11000);

  // Day 2 opens with the carried 11000 debt against the new custom 1000 grant
  // (auto-repayment 1000 leaves 10000 outstanding and still blocks requests).
  const day2Status = statusOf(user.id, settings, at(D2, "00:01:00"));
  assert.equal(day2Status.tokens.allowance, 1000);
  assert.equal(day2Status.tokens.debt_opening, 11000);
  assert.equal(day2Status.tokens.balance, -10000);
  assert.equal(day2Status.tokens.debt, 10000);
  assert.equal(day2Status.blocked.reason, "token_debt");
  const day2Repay = ledgerRows(user.id).find((row) => row.quota_day === D2 && row.entry_type === "auto_repay");
  assert.equal(day2Repay.amount, 1000, "day 2 repays up to its allowance");
  const blocked = reserve(user.id, "c7-r2", at(D2, "00:02:00"), settings);
  assert.equal(blocked.ok, false);

  const usageLedger = ledgerRows(user.id).filter((row) => row.entry_type === "usage");
  assert.equal(usageLedger.length, 1);
  assert.equal(usageLedger[0].quota_day, D1);
  assert.equal(usageLedger[0].amount, -12000);
});

// ===========================================================================
// Case 8: partial interruption, provider failure, no usage, restart recovery
// ===========================================================================

test("case 8a: interrupted request with partial usage is charged with a labelled estimate; missing usage is never treated as zero-billing on ambiguity", () => {
  const user = seedUser("case8a");
  const D = "2026-06-01";
  const settings = settingsWith();

  // Partial stream interruption: gateway recorded an estimated_partial error event.
  reserve(user.id, "c8a-r1", at(D));
  gatewayRepo.recordGatewayOutcome({
    requestId: "c8a-r1",
    userId: user.id,
    conversationId: null,
    attempts: [],
    outcome: null,
    error: { code: "AI_STREAM_TRUNCATED" },
    quotaDay: D,
    usage: usageOf(300),
    usageSource: "estimated_partial",
  });
  const s1 = settle("c8a-r1", "failed", 300, { usageSource: "estimated_partial", reason: "stream_premature_close" });
  assert.equal(s1.settled, true);
  assert.equal(s1.charged_tokens, 300);
  const row1 = reservationRow("c8a-r1");
  assert.equal(row1.usage_source, "estimated_partial");
  assert.equal(row1.status, "failed");
  assert.equal(row1.release_reason, "stream_premature_close");

  // Client cancel with partial content: released, but consumption is still charged.
  reserve(user.id, "c8a-r2", at(D, "10:05:00"));
  gatewayRepo.recordGatewayOutcome({
    requestId: "c8a-r2",
    userId: user.id,
    conversationId: null,
    attempts: [],
    outcome: null,
    error: { code: "AI_CLIENT_CANCELLED" },
    quotaDay: D,
    usage: usageOf(200),
    usageSource: "estimated_partial",
  });
  const s2 = settle("c8a-r2", "released", 200, { usageSource: "estimated_partial", reason: "client_cancelled" });
  assert.equal(s2.settled, true);
  assert.equal(s2.charged_tokens, 200);
  assert.equal(reservationRow("c8a-r2").release_reason, "client_cancelled");

  // Ambiguous transport timeout with no usage: labelled uncertain, zero tokens,
  // reservation left for recovery (not silently released here).
  reserve(user.id, "c8a-r3", at(D, "10:10:00"));
  gatewayRepo.recordGatewayOutcome({
    requestId: "c8a-r3",
    userId: user.id,
    conversationId: null,
    attempts: [],
    outcome: null,
    error: { code: "AI_REQUEST_TIMEOUT" },
    quotaDay: D,
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    usageSource: "uncertain",
  });
  const event3 = chatRepo.findUsageEventByRequest("c8a-r3");
  assert.equal(event3.usage_source, "uncertain");
  assert.equal(event3.total_tokens, 0);

  // Provider failure without usage: failed reservation still occupies a request slot.
  reserve(user.id, "c8a-r4", at(D, "10:15:00"));
  gatewayRepo.recordGatewayOutcome({
    requestId: "c8a-r4",
    userId: user.id,
    conversationId: null,
    attempts: [],
    outcome: null,
    error: { code: "AI_PROVIDER_UNAVAILABLE" },
    quotaDay: D,
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 },
    usageSource: "not_billed",
  });
  settle("c8a-r4", "failed", 0, { usageSource: "not_billed", reason: "AI_PROVIDER_UNAVAILABLE" });

  const status = statusOf(user.id, settings, at(D, "11:00:00"));
  assert.equal(status.tokens.used, 500, "only evidenced estimates are charged");
  assert.equal(status.requests.used, 4, "failed/released requests remain counted as requests");
  const usageLedger = ledgerRows(user.id).filter((row) => row.entry_type === "usage");
  assert.equal(usageLedger.length, 2, "zero-token settlements write no usage ledger entry");
});

test("case 8b: process restart recovery settles stale pending turns exactly once from ledger evidence", () => {
  const user = seedUser("case8b");
  const D = quota.quotaTimeInfo(new Date()).day;
  const now = new Date();
  const staleStamp = new Date(now.getTime() - (config.aiChatPendingTimeoutSeconds + 120) * 1000)
    .toISOString()
    .replace("T", " ")
    .slice(0, 19);

  function seedPendingTurn(label, evidence) {
    const requestId = `c8b-${label}-${crypto.randomUUID()}`;
    const conversationId = Number(
      db
        .prepare(
          `INSERT INTO ai_conversations (public_id, user_id, title, created_at, updated_at)
           VALUES (?, ?, 'recovery', datetime('now'), datetime('now'))`
        )
        .run(`cnv_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`, user.id).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO ai_messages (conversation_id, role, content, status, request_id, created_at, updated_at)
       VALUES (?, 'user', 'question', 'completed', ?, datetime('now'), datetime('now'))`
    ).run(conversationId, requestId);
    const messageId = Number(
      db
        .prepare(
          `INSERT INTO ai_messages (conversation_id, role, content, status, request_id, created_at, updated_at)
           VALUES (?, 'assistant', '', 'pending', ?, datetime('now'), ?)`
        )
        .run(conversationId, requestId, staleStamp).lastInsertRowid
    );
    db.prepare(
      `INSERT INTO ai_chat_quota_reservations
         (request_id, user_id, conversation_id, quota_day, status, policy_mode,
          daily_requests_limit, daily_tokens_limit, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'reserved', 'inherit', 100, 10000, ?, ?)`
    ).run(requestId, user.id, conversationId, D, staleStamp, staleStamp);
    if (evidence.type === "completion") {
      gatewayRepo.insertUsageEvent({
        request_id: requestId,
        user_id: user.id,
        event_type: "completion",
        quota_day: D,
        ...usageOf(evidence.tokens),
        usage_source: "provider",
      });
    } else if (evidence.type === "error") {
      gatewayRepo.insertUsageEvent({
        request_id: requestId,
        user_id: user.id,
        event_type: "error",
        quota_day: D,
        ...usageOf(evidence.tokens),
        usage_source: evidence.usageSource ?? "estimated_partial",
        error_code: "AI_PROVIDER_UNAVAILABLE",
      });
    }
    return { requestId, messageId, conversationId };
  }

  const completed = seedPendingTurn("completed", { type: "completion", tokens: 1234 });
  const failedWithEstimate = seedPendingTurn("failed-est", { type: "error", tokens: 400 });
  const failedNoUsage = seedPendingTurn("failed-none", { type: "none" });

  // Simulate a fresh process stabilising the database.
  const firstRun = recoverStalePendingChatTurns({ now });
  const touched = firstRun.details.filter((detail) =>
    [completed.requestId, failedWithEstimate.requestId, failedNoUsage.requestId].includes(detail.requestId)
  );
  assert.equal(touched.length, 3);

  const byRequest = Object.fromEntries(touched.map((detail) => [detail.requestId, detail]));
  assert.equal(byRequest[completed.requestId].reservationStatus, "committed");
  assert.equal(byRequest[failedWithEstimate.requestId].reservationStatus, "failed");
  assert.equal(byRequest[failedNoUsage.requestId].reservationStatus, "released");

  assert.equal(reservationRow(completed.requestId).status, "committed");
  assert.equal(reservationRow(completed.requestId).charged_tokens, 1234);
  assert.equal(reservationRow(completed.requestId).release_reason, "startup_recovery_stale_pending");
  assert.equal(reservationRow(completed.requestId).usage_source, "provider");

  assert.equal(reservationRow(failedWithEstimate.requestId).status, "failed");
  assert.equal(reservationRow(failedWithEstimate.requestId).charged_tokens, 400);
  assert.equal(reservationRow(failedWithEstimate.requestId).usage_source, "estimated_partial");

  assert.equal(reservationRow(failedNoUsage.requestId).status, "released");
  assert.equal(reservationRow(failedNoUsage.requestId).charged_tokens, 0);

  const ledgerAfterFirst = ledgerRows(user.id).filter((row) => row.entry_type === "usage");
  assert.equal(ledgerAfterFirst.filter((row) => row.request_id === completed.requestId).length, 1);
  assert.equal(ledgerAfterFirst.filter((row) => row.request_id === failedWithEstimate.requestId).length, 1);
  assert.equal(ledgerAfterFirst.filter((row) => row.request_id === failedNoUsage.requestId).length, 0);

  // Second recovery run (restart again) must be a complete no-op.
  const secondRun = recoverStalePendingChatTurns({ now });
  const touchedAgain = secondRun.details.filter((detail) =>
    [completed.requestId, failedWithEstimate.requestId, failedNoUsage.requestId].includes(detail.requestId)
  );
  assert.equal(touchedAgain.length, 0, "settled turns are never recovered twice");
  assert.equal(
    ledgerRows(user.id).filter((row) => row.entry_type === "usage").length,
    ledgerAfterFirst.length,
    "no duplicate usage ledger rows after repeated restarts"
  );
  assert.equal(reservationRow(completed.requestId).charged_tokens, 1234);
  assert.equal(
    db.prepare("SELECT status FROM ai_messages WHERE id = ?").get(completed.messageId).status,
    "failed"
  );
});

// ===========================================================================
// Admin quota operations (HTTP, owner-only)
// ===========================================================================

function currentDay() {
  return quota.quotaTimeInfo(new Date()).day;
}

async function seedDebtor(label, { tokensLimit = 10000, consume = 12000 } = {}) {
  const user = seedUser(label, { withSession: true });
  const policyRes = await owner("PUT", `/api/admin/console/ai/quota/users/${user.id}/policy`, {
    mode: "custom",
    daily_tokens_limit: tokensLimit,
    daily_requests_limit: 100,
    reason: "phase20 test policy",
  });
  assert.equal(policyRes.status, 200, policyRes.text);
  const requestId = `debtor-${label}-${crypto.randomUUID()}`;
  const day = currentDay();
  const settings = {
    daily_requests_per_user: 100,
    daily_tokens_per_user: 10000,
    daily_requests_global: 100000,
  };
  const admission = reserve(user.id, requestId, new Date(), settings);
  assert.equal(admission.ok, true, JSON.stringify(admission));
  recordUsage(user.id, requestId, day, consume);
  settle(requestId, "committed", consume);
  return { ...user, requestId, day };
}

test("admin global quota: timezone, limits and switch are validated, audited and immediately effective", async () => {
  const invalidTz = await owner("PUT", "/api/admin/console/ai/quota/global", { quota_timezone: "Mars/Olympus" });
  assert.equal(invalidTz.status, 400);
  assert.equal(invalidTz.body.error, "validation_failed");

  const invalidLimit = await owner("PUT", "/api/admin/console/ai/quota/global", { daily_tokens_per_user: 0 });
  assert.equal(invalidLimit.status, 400);

  const update = await owner("PUT", "/api/admin/console/ai/quota/global", {
    daily_tokens_per_user: 12000,
    daily_requests_per_user: 50,
    quota_timezone: "Asia/Shanghai",
  });
  assert.equal(update.status, 200, update.text);
  assert.equal(update.body.quota.daily_tokens_per_user, 12000);
  assert.equal(update.body.quota.quota_timezone, "Asia/Shanghai");
  assert.equal(update.body.changes.daily_tokens_per_user.before, 10000);
  assert.equal(update.body.changes.daily_tokens_per_user.after, 12000);

  const view = await owner("GET", "/api/admin/console/ai/quota/global");
  assert.equal(view.status, 200);
  assert.equal(view.body.quota.daily_requests_per_user, 50);
  assert.equal(view.body.quota.quota_timezone, "Asia/Shanghai");

  // Audit entry exists with before/after, without exposing any secrets.
  const auditRow = db
    .prepare("SELECT detail FROM admin_audit_log WHERE action = 'ai_global_quota_updated' ORDER BY id DESC LIMIT 1")
    .get();
  assert.ok(auditRow);
  assert.match(auditRow.detail, /12000/);

  // Restore defaults for the remaining tests.
  const restore = await owner("PUT", "/api/admin/console/ai/quota/global", {
    daily_tokens_per_user: 10000,
    daily_requests_per_user: 100,
    quota_timezone: "UTC",
  });
  assert.equal(restore.status, 200);
  assert.equal(restore.body.quota.quota_timezone, "UTC");
});

test("admin per-user policy: inherit / custom / unlimited / disabled with validation and audit", async () => {
  const user = seedUser("policy-user", { withSession: true });

  const customNoLimits = await owner("PUT", `/api/admin/console/ai/quota/users/${user.id}/policy`, {
    mode: "custom",
  });
  assert.equal(customNoLimits.status, 400);

  const badMode = await owner("PUT", `/api/admin/console/ai/quota/users/${user.id}/policy`, {
    mode: "superuser",
  });
  assert.equal(badMode.status, 400);

  const unknownUser = await owner("PUT", "/api/admin/console/ai/quota/users/999999/policy", {
    mode: "unlimited",
  });
  assert.equal(unknownUser.status, 404);

  const custom = await owner("PUT", `/api/admin/console/ai/quota/users/${user.id}/policy`, {
    mode: "custom",
    daily_tokens_limit: 7000,
    reason: "pilot customer",
  });
  assert.equal(custom.status, 200, custom.text);
  assert.equal(custom.body.after.mode, "custom");
  assert.equal(custom.body.after.effective_tokens_limit, 7000);
  assert.equal(custom.body.after.effective_requests_limit, 100, "unspecified dimension inherits global");

  const unlimited = await owner("PUT", `/api/admin/console/ai/quota/users/${user.id}/policy`, {
    mode: "unlimited",
    reason: "internal tester",
  });
  assert.equal(unlimited.status, 200);
  assert.equal(unlimited.body.after.mode, "unlimited");
  assert.equal(unlimited.body.after.effective_tokens_limit, null);
  assert.equal(unlimited.body.after.effective_requests_limit, null);
  assert.equal(unlimited.body.today.blocked, null);

  const disabled = await owner("PUT", `/api/admin/console/ai/quota/users/${user.id}/policy`, {
    mode: "disabled",
    reason: "abuse investigation",
  });
  assert.equal(disabled.status, 200);
  assert.equal(disabled.body.after.mode, "disabled");

  // Disabled users are refused at chat admission with a specific error code.
  const chatRes = await api("POST", "/api/ai/chat", {
    cookie: user.cookie,
    csrf: user.csrf,
    body: { conversationId: null, message: "hello" },
  });
  assert.equal(chatRes.status, 403, chatRes.text);
  assert.equal(chatRes.body.error, "ai_user_disabled");

  const inherit = await owner("PUT", `/api/admin/console/ai/quota/users/${user.id}/policy`, {
    mode: "inherit",
  });
  assert.equal(inherit.status, 200);
  assert.equal(inherit.body.after.mode, "inherit");
  assert.equal(inherit.body.after.effective_tokens_limit, 10000);

  const detail = await owner("GET", `/api/admin/console/ai/quota/users/${user.id}`);
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.body.policy.mode, "inherit");
  assert.ok(detail.body.ledger.some((entry) => entry.entry_type === "policy_change"));
  const policyAudits = db
    .prepare("SELECT COUNT(*) AS n FROM admin_audit_log WHERE action = 'ai_user_quota_policy_updated' AND target_id = ?")
    .get(String(user.id)).n;
  assert.ok(policyAudits >= 4);
  assert.equal((await ordinary("PUT", `/api/admin/console/ai/quota/users/${user.id}/policy`, { mode: "unlimited" })).status, 403);
});

test("admin debt management: debt list, detail, manual token adjustment and audited waiver", async () => {
  const debtor = await seedDebtor("debtor1", { tokensLimit: 10000, consume: 12000 });
  assert.equal(
    db.prepare("SELECT status FROM ai_chat_quota_reservations WHERE request_id = ?").get(debtor.requestId).status,
    "committed"
  );

  // Debt overview lists the user with the outstanding amount and history.
  const debts = await owner("GET", "/api/admin/console/ai/quota/debts");
  assert.equal(debts.status, 200, debts.text);
  assert.ok(debts.body.summary.debtors_count >= 1);
  assert.ok(debts.body.summary.total_outstanding_debt_tokens >= 2000);
  const listed = debts.body.debtors.find((item) => item.user_id === debtor.id);
  assert.ok(listed, "debtor must appear in the debt list");
  assert.equal(listed.debt_tokens, 2000);
  assert.equal(listed.policy_mode, "custom");

  const filtered = await owner("GET", "/api/admin/console/ai/quota/users?filter=debt");
  assert.equal(filtered.status, 200);
  assert.ok(filtered.body.users.some((u) => u.user_id === debtor.id && u.today.tokens_debt === 2000));

  // Detail exposes debt breakdown, ledger, reservations with request ids, buckets.
  const detail = await owner("GET", `/api/admin/console/ai/quota/users/${debtor.id}`);
  assert.equal(detail.status, 200, detail.text);
  assert.equal(detail.body.debt.outstanding_tokens, 2000);
  assert.equal(detail.body.debt.formed_day, debtor.day);
  assert.equal(detail.body.today.tokens_debt, 2000);
  assert.equal(detail.body.blocked.reason, "token_debt");
  assert.equal(detail.body.recovery.kind, "debt_repayment");
  assert.ok(detail.body.ledger.some((entry) => entry.entry_type === "usage" && entry.request_id === debtor.requestId));
  assert.ok(detail.body.ledger.some((entry) => entry.entry_type === "grant"));
  const reservation = detail.body.reservations.find((row) => row.request_id === debtor.requestId);
  assert.ok(reservation);
  assert.equal(reservation.charged_tokens, 12000);
  assert.equal(reservation.usage_source, "provider");
  assert.equal(detail.body.buckets[0].quota_day, debtor.day);
  assert.equal(detail.body.buckets[0].balance_tokens, -2000);

  // Manual token adjustment: +500 today (audited, idempotent).
  const adjustKey = `adj-${crypto.randomUUID()}`;
  const adjust = await owner("POST", `/api/admin/console/ai/quota/users/${debtor.id}/token-adjustments`, {
    amount: 500,
    reason: "goodwill credit",
    idempotency_key: adjustKey,
  });
  assert.equal(adjust.status, 201, adjust.text);
  assert.equal(adjust.body.idempotent_replay, false);
  assert.equal(adjust.body.today.tokens_balance, -1500);
  assert.equal(adjust.body.today.tokens_debt, 1500);
  assert.equal(adjust.body.today.adjustment_tokens, 500);

  const replay = await owner("POST", `/api/admin/console/ai/quota/users/${debtor.id}/token-adjustments`, {
    amount: 500,
    reason: "goodwill credit",
    idempotency_key: adjustKey,
  });
  assert.equal(replay.status, 200);
  assert.equal(replay.body.idempotent_replay, true);
  assert.equal(replay.body.today.tokens_balance, -1500, "replay must not double credit");

  const badAdjust = await owner("POST", `/api/admin/console/ai/quota/users/${debtor.id}/token-adjustments`, {
    amount: 0,
    reason: "zero",
    idempotency_key: `adj-${crypto.randomUUID()}`,
  });
  assert.equal(badAdjust.status, 400);

  // Waiver requires a reason and is capped by the real outstanding debt.
  const noReason = await owner("POST", `/api/admin/console/ai/quota/users/${debtor.id}/waive-debt`, {
    reason: "",
    idempotency_key: `waive-${crypto.randomUUID()}`,
  });
  assert.equal(noReason.status, 400);

  const waiveKey = `waive-${crypto.randomUUID()}`;
  const waivePart = await owner("POST", `/api/admin/console/ai/quota/users/${debtor.id}/waive-debt`, {
    amount: 500,
    reason: "billing incident compensation",
    idempotency_key: waiveKey,
  });
  assert.equal(waivePart.status, 201, waivePart.text);
  assert.equal(waivePart.body.idempotent_replay, false);
  assert.equal(waivePart.body.waiver.waived_tokens, 500);
  assert.equal(waivePart.body.waiver.debt_before_tokens, 1500);
  assert.equal(waivePart.body.waiver.debt_after_tokens, 1000);
  assert.equal(waivePart.body.today.tokens_debt, 1000);

  const waiveReplay = await owner("POST", `/api/admin/console/ai/quota/users/${debtor.id}/waive-debt`, {
    amount: 500,
    reason: "billing incident compensation",
    idempotency_key: waiveKey,
  });
  assert.equal(waiveReplay.status, 200);
  assert.equal(waiveReplay.body.idempotent_replay, true);
  assert.equal(waiveReplay.body.today.tokens_debt, 1000);

  // Waive the remainder (omit amount = full outstanding debt).
  const waiveRest = await owner("POST", `/api/admin/console/ai/quota/users/${debtor.id}/waive-debt`, {
    reason: "remaining balance waived",
    idempotency_key: `waive-rest-${crypto.randomUUID()}`,
  });
  assert.equal(waiveRest.status, 201, waiveRest.text);
  assert.equal(waiveRest.body.waiver.waived_tokens, 1000);
  assert.equal(waiveRest.body.today.tokens_debt, 0);
  // Debt is fully cleared; the remaining block is only the exhausted daily
  // allowance (usage 12000 = allowance 10000 + adjustment 500 + waiver 1500).
  assert.equal(waiveRest.body.today.tokens_balance, 0);
  assert.equal(waiveRest.body.today.blocked.reason, "token_quota");
  assert.notEqual(waiveRest.body.today.blocked.reason, "token_debt");

  // Once a small credit is added, the unblocked user can be admitted again.
  const postWaiverCredit = await owner("POST", `/api/admin/console/ai/quota/users/${debtor.id}/token-adjustments`, {
    amount: 1000,
    reason: "post-waiver continued service",
    idempotency_key: `adj-post-${crypto.randomUUID()}`,
  });
  assert.equal(postWaiverCredit.status, 201, postWaiverCredit.text);
  assert.equal(postWaiverCredit.body.today.tokens_balance, 1000);
  const postWaiverRequestId = `post-waiver-${crypto.randomUUID()}`;
  const postWaiverAdmission = reserve(debtor.id, postWaiverRequestId, new Date(), {
    daily_requests_per_user: 100,
    daily_tokens_per_user: 10000,
    daily_requests_global: 100000,
  });
  assert.equal(postWaiverAdmission.ok, true, JSON.stringify(postWaiverAdmission));
  settle(postWaiverRequestId, "released", 0, { usage: false });

  // Waiving again with no debt is a conflict, not a silent success.
  const nothing = await owner("POST", `/api/admin/console/ai/quota/users/${debtor.id}/waive-debt`, {
    reason: "nothing left",
    idempotency_key: `waive-none-${crypto.randomUUID()}`,
  });
  assert.equal(nothing.status, 409);
  assert.equal(nothing.body.error, "no_outstanding_debt");

  // Waiver with an oversized amount is capped at the outstanding debt.
  const debtor2 = await seedDebtor("debtor2", { tokensLimit: 5000, consume: 6500 });
  const capped = await owner("POST", `/api/admin/console/ai/quota/users/${debtor2.id}/waive-debt`, {
    amount: 999999,
    reason: "full waiver cap check",
    idempotency_key: `waive-cap-${crypto.randomUUID()}`,
  });
  assert.equal(capped.status, 201, capped.text);
  assert.equal(capped.body.waiver.waived_tokens, 1500);

  // Audit trail for both adjustment and waiver carries the reason.
  const auditRows = db
    .prepare("SELECT action, detail FROM admin_audit_log WHERE target_id = ? AND action IN ('ai_user_tokens_adjusted','ai_token_debt_waived') ORDER BY id")
    .all(String(debtor.id));
  assert.ok(auditRows.some((row) => row.action === "ai_user_tokens_adjusted" && row.detail.includes("goodwill credit")));
  assert.ok(auditRows.some((row) => row.action === "ai_token_debt_waived" && row.detail.includes("billing incident compensation")));

  // 欠款免除 is a separate capability: an ordinary admin is rejected.
  assert.equal(
    (await ordinary("POST", `/api/admin/console/ai/quota/users/${debtor2.id}/waive-debt`, {
      reason: "should fail",
      idempotency_key: `waive-deny-${crypto.randomUUID()}`,
    })).status,
    403
  );

  // Ledger remains append-only and complete after all operations.
  const ledger = quotaRepo.listLedgerForUser(debtor.id, { limit: 200 });
  const types = new Set(ledger.map((row) => row.entry_type));
  for (const type of ["grant", "usage", "admin_adjust", "debt_waiver"]) {
    assert.ok(types.has(type), `missing ledger entry type ${type}`);
  }
  assert.ok(ledger.some((row) => row.entry_type === "admin_adjust" && row.admin_id === ownerId));
  assert.ok(ledger.some((row) => row.entry_type === "debt_waiver" && row.admin_id === ownerId && row.reason));
});

// ===========================================================================
// HTTP contract: quota refusals carry Retry-After / debtRecovery / quota
// snapshot, and GET /api/ai/chat/quota is the server-authoritative source.
// ===========================================================================

test("HTTP contract: token debt, token quota and global cap refusals expose stable error codes and quota metadata", async () => {
  // Healthy user: the panel snapshot says it may send.
  const healthy = seedUser("http-healthy", { withSession: true });
  const healthyQuota = await api("GET", "/api/ai/chat/quota", { cookie: healthy.cookie });
  assert.equal(healthyQuota.status, 200, healthyQuota.text);
  assert.equal(healthyQuota.body.ok, true);
  assert.equal(healthyQuota.body.chat_enabled, true);
  assert.equal(healthyQuota.body.can_send, true);
  assert.equal(healthyQuota.body.blocked, null);
  assert.equal(healthyQuota.body.policy_mode, "inherit");
  assert.equal(healthyQuota.body.tokens.allowance, 10000);
  assert.equal(healthyQuota.body.tokens.debt, 0);
  assert.equal(typeof healthyQuota.body.resets_at, "string");
  assert.ok(healthyQuota.body.retry_after_seconds > 0);

  // 1) Token debt: 429 ai_token_debt + Retry-After + debtRecovery + quota.
  const debtor = await seedDebtor("http-debtor", { tokensLimit: 10000, consume: 12000 });
  const debtQuota = await api("GET", "/api/ai/chat/quota", { cookie: debtor.cookie });
  assert.equal(debtQuota.status, 200, debtQuota.text);
  assert.equal(debtQuota.body.can_send, false);
  assert.equal(debtQuota.body.blocked.reason, "token_debt");
  assert.equal(debtQuota.body.tokens.allowance, 10000);
  assert.equal(debtQuota.body.tokens.used, 12000);
  assert.equal(debtQuota.body.tokens.balance, -2000);
  assert.equal(debtQuota.body.tokens.debt, 2000);
  assert.equal(debtQuota.body.recovery.kind, "debt_repayment");
  assert.equal(debtQuota.body.recovery.days_until_clear, 1);

  const debtRes = await api("POST", "/api/ai/chat", {
    cookie: debtor.cookie,
    csrf: debtor.csrf,
    body: { conversationId: null, message: "hello" },
  });
  assert.equal(debtRes.status, 429, debtRes.text);
  assert.equal(debtRes.body.ok, false);
  assert.equal(debtRes.body.error, "ai_token_debt");
  assert.equal(debtRes.headers.get("retry-after"), String(debtRes.body.retryAfterSeconds));
  assert.ok(debtRes.body.retryAfterSeconds > 0);
  assert.deepEqual(debtRes.body.debtRecovery, { debt_tokens: 2000, days_until_clear: 1 });
  assert.equal(debtRes.body.quota.blocked.reason, "token_debt");
  assert.equal(debtRes.body.quota.tokens.debt, 2000);
  assert.equal(debtRes.body.details, undefined, "no internal detail leaked");

  // 2) Exhausted token allowance without debt: 429 ai_quota_tokens.
  const spent = await seedDebtor("http-tokens", { tokensLimit: 1000, consume: 1000 });
  assert.equal(spent.day, currentDay());
  const spentRes = await api("POST", "/api/ai/chat", {
    cookie: spent.cookie,
    csrf: spent.csrf,
    body: { conversationId: null, message: "hello" },
  });
  assert.equal(spentRes.status, 429, spentRes.text);
  assert.equal(spentRes.body.error, "ai_quota_tokens");
  assert.ok(spentRes.body.retryAfterSeconds > 0);
  assert.equal(spentRes.body.debtRecovery, undefined);
  assert.equal(spentRes.body.quota.blocked.reason, "token_quota");
  assert.equal(spentRes.body.quota.tokens.balance, 0);
  assert.equal(spentRes.body.quota.tokens.debt, 0);
  assert.equal(spentRes.body.quota.recovery.kind, "daily_reset");

  // 3) Global daily request cap reached: 503 ai_global_quota_exceeded, no Retry-After.
  const capRow = db.prepare("SELECT value FROM ai_settings WHERE key = 'daily_requests_global'").get();
  const originalCap = capRow?.value ?? "100000";
  const day = currentDay();
  const usedGlobal = db
    .prepare(
      `SELECT COUNT(*) AS n FROM ai_chat_quota_reservations
        WHERE quota_day = ?
          AND (status IN ('reserved', 'committed', 'failed')
               OR (status = 'released' AND COALESCE(charged_tokens, 0) > 0))`
    )
    .get(day).n;
  // Update through the admin API so the gateway settings cache is invalidated.
  const capUpdate = await owner("PUT", "/api/admin/console/ai/quota/global", {
    daily_requests_global: usedGlobal,
  });
  assert.equal(capUpdate.status, 200, capUpdate.text);
  try {
    const cappedUser = seedUser("http-global-cap", { withSession: true });
    const capRes = await api("POST", "/api/ai/chat", {
      cookie: cappedUser.cookie,
      csrf: cappedUser.csrf,
      body: { conversationId: null, message: "hello" },
    });
    assert.equal(capRes.status, 503, capRes.text);
    assert.equal(capRes.body.error, "ai_global_quota_exceeded");
    assert.equal(capRes.headers.get("retry-after"), null);
    assert.equal(capRes.body.quota.ok, true);
    assert.equal(capRes.body.quota.blocked, null);
    const reservations = db
      .prepare("SELECT COUNT(*) AS n FROM ai_chat_quota_reservations WHERE user_id = ?")
      .get(cappedUser.id).n;
    assert.equal(reservations, 0, "no reservation row inserted when the global cap refuses");
  } finally {
    const capRestore = await owner("PUT", "/api/admin/console/ai/quota/global", {
      daily_requests_global: Number(originalCap),
    });
    assert.equal(capRestore.status, 200, capRestore.text);
  }
});
