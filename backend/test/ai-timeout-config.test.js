/**
 * Nexora AI Phase 11 — gateway timeout defaults.
 *
 * The 2026-12-31 production incident showed the 30s provider window was too
 * short for legitimate deepseek-flash calls. The default gateway total budget
 * is therefore 90s (provider window 60s via migration 016), and the frontend
 * chat client uses a 120s budget so the structured 504 always reaches the UI.
 * This file intentionally sets NO AI_GATEWAY_TOTAL_TIMEOUT_MS env override.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DB_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "nexora-ai-timeout-cfg-")), "cfg.db");
process.env.IP_SALT = "timeout-cfg-ip-salt-value-long-enough";
process.env.FORM_SECRET = "timeout-cfg-form-secret-value-long-enough";
process.env.LOG_LEVEL = "error";

const { config } = await import("../src/config/index.js");

test("gateway total timeout defaults to 90s", () => {
  assert.equal(config.aiGatewayTotalTimeoutMs, 90000);
  assert.ok(config.aiGatewayTotalTimeoutMs >= 60000, "gateway budget must cover the 60s provider window");
});
