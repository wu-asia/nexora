/**
 * Admin guard behaviour when no admin secret is configured.
 *
 * Runs in its own process because config is read once at module load:
 * with ADMIN_TOKEN empty, every legacy admin route must answer 503 and
 * none may return data.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-noadmin-"));
process.env.DB_PATH = path.join(tmpDir, "noadmin.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "";
process.env.ADMIN_TOKEN_ENABLED = "true";
process.env.ALLOWED_ORIGINS = "http://localhost:5173";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { getDb, closeDb } = await import("../src/database/index.js");
const { config } = await import("../src/config/index.js");

const app = createApp();
let server;
let baseUrl;

test.before(async () => {
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  getDb()
    .prepare(
      `INSERT INTO contact_messages (name, email, service, subject, message)
       VALUES ('Seed', 'seed@example.com', 'Other', 'seeded row', 'body for the test')`
    )
    .run();
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("an empty admin token disables the legacy guard", () => {
  assert.equal(config.legacyAdminTokenEnabled, false);
});

test("admin list answers 503, not 200 or 401, when admin is unconfigured", async () => {
  const res = await fetch(`${baseUrl}/api/admin/messages`);
  assert.equal(res.status, 503);

  const body = await res.json();
  assert.equal(body.error, "admin_disabled");
  assert.equal(body.messages, undefined);
});

test("a guessed bearer token still gets 503, never data", async () => {
  const res = await fetch(`${baseUrl}/api/admin/messages`, {
    headers: { Authorization: "Bearer anything-at-all" },
  });
  assert.equal(res.status, 503);

  const text = await res.text();
  assert.ok(!text.includes("seeded row"));
});

test("admin detail is equally disabled", async () => {
  const res = await fetch(`${baseUrl}/api/admin/messages/1`);
  assert.equal(res.status, 503);
});
