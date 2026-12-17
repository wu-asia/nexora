/**
 * Phase 1 — legacy ADMIN_TOKEN is disabled by default.
 *
 * Even when an ADMIN_TOKEN value is present in the environment, the legacy
 * contact-message bearer channel stays off unless ADMIN_TOKEN_ENABLED=true,
 * and it is never accepted by the console/auth session endpoints.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-tokendefault-"));
process.env.DB_PATH = path.join(tmpDir, "token-default.db");
process.env.IP_SALT = "test-salt-value-long-enough";
process.env.FORM_SECRET = "test-form-secret-long-enough";
process.env.ADMIN_TOKEN = "present-but-not-enabled";
process.env.ADMIN_TOKEN_ENABLED = "";
process.env.LOG_LEVEL = "error";

const { createApp } = await import("../src/app.js");
const { closeDb } = await import("../src/database/index.js");
const { config } = await import("../src/config/index.js");

const app = createApp();
let server;
let baseUrl;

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

test("the legacy token channel is disabled unless explicitly enabled", () => {
  assert.equal(config.legacyAdminTokenEnabled, false);
});

test("the disabled legacy channel answers 503 for contact-message routes", async () => {
  const res = await fetch(`${baseUrl}/api/admin/messages`, {
    headers: { Authorization: "Bearer present-but-not-enabled" },
  });
  assert.equal(res.status, 503);
  assert.equal((await res.json()).error, "admin_disabled");
});

test("the legacy token is never accepted by console or auth endpoints", async () => {
  for (const pathname of ["/api/admin/auth/me", "/api/admin/console/me"]) {
    const res = await fetch(`${baseUrl}${pathname}`, {
      headers: { Authorization: "Bearer present-but-not-enabled" },
    });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error, "unauthorized");
  }
});
