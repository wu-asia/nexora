/**
 * Phase 4 — dashboard aggregates.
 */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-dashboard-"));
process.env.DB_PATH = path.join(tmpDir, "dashboard.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ADMIN_OWNER_EMAIL = "owner@example.test";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const adminRepo = await import("../src/repositories/admins.js");

const app = createApp();
let server;
let baseUrl;
const sha256 = (value) => crypto.createHash("sha256").update(value).digest("hex");

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const db = getDb();
  db.prepare(
    `INSERT INTO feedback (reference, type, title, description, status, access_token_hash, created_at)
     VALUES ('NX-DASH001','bug','Today','Enough description for the row','open','h',datetime('now'))`
  ).run();
  db.prepare(
    `INSERT INTO feedback (reference, type, title, description, status, access_token_hash, created_at)
     VALUES ('NX-DASH002','question','Older','Enough description for the row','resolved','h',datetime('now','-2 days'))`
  ).run();
  db.prepare(
    `INSERT INTO email_send_log (email, quota_day, outcome, created_at)
     VALUES ('a@example.test', date('now'), 'sent', datetime('now')),
            ('b@example.test', date('now'), 'failed', datetime('now'))`
  ).run();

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
  const token = crypto.randomBytes(24).toString("base64url");
  const future = new Date(Date.now() + 3600_000).toISOString().replace("T", " ").slice(0, 19);
  adminRepo.insertSession({
    id: sha256(token),
    adminId: owner.id,
    expiresAt: future,
    maxExpiresAt: future,
    csrfHash: sha256("csrf"),
  });
  globalThis.__adminCookie = `nexora_admin=${token}`;
  adminRepo.insertAudit({ adminId: owner.id, action: "admin_login", detail: { role: "owner" } });
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("dashboard reports ticket and mail aggregates plus recent activity", async () => {
  const res = await fetch(`${baseUrl}/api/admin/console/dashboard`, {
    headers: { Cookie: globalThis.__adminCookie },
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.tickets.total, 2);
  assert.equal(body.tickets.open, 1);
  assert.equal(body.tickets.resolved, 1);
  assert.equal(body.tickets.today, 1);
  assert.equal(body.mail.total, 2);
  assert.equal(body.mail.sent, 1);
  assert.equal(body.mail.failed, 1);
  assert.ok(body.recentActivity.some((entry) => entry.action === "admin_login"));
});

test("dashboard is not available anonymously", async () => {
  const res = await fetch(`${baseUrl}/api/admin/console/dashboard`);
  assert.equal(res.status, 401);
});
