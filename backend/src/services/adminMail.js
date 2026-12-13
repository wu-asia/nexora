/**
 * Owner-facing email policy management.
 *
 * Defaults in migration 004 are the product limits (3/day, 5 minutes). Every
 * change is validated here and audited by the caller. Unknown keys are
 * rejected rather than silently ignored, so a typo in an admin client cannot
 * appear to have applied.
 */

import { AppError } from "../utils/errors.js";
import { isValidEmail, normalizeEmail } from "../utils/validation.js";
import * as policyRepo from "../repositories/emailPolicy.js";
import * as codeRepo from "../repositories/verificationCodes.js";

const RANGES = {
  daily_limit_per_email: [1, 1000],
  cooldown_seconds: [0, 86400],
  ip_send_limit: [1, 10000],
  ip_window_seconds: [60, 86400],
  global_daily_limit: [0, 100000],
  paused: [0, 1],
};

function clampInt(value, { min, max, fallback }) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function validatePolicyUpdate(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new AppError("validation_failed", { status: 400, message: "Invalid policy body." });
  }
  const unknown = Object.keys(body).filter((key) => !(key in RANGES));
  if (unknown.length) {
    throw new AppError("validation_failed", {
      status: 400,
      message: `Unknown policy fields: ${unknown.join(", ")}.`,
    });
  }
  const fields = {};
  for (const [key, raw] of Object.entries(body)) {
    const [min, max] = RANGES[key];
    const value = typeof raw === "boolean" ? Number(raw) : raw;
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new AppError("validation_failed", {
        status: 400,
        message: `${key} must be an integer between ${min} and ${max}.`,
        fields: { [key]: `Must be between ${min} and ${max}.` },
      });
    }
    fields[key] = value;
  }
  if (!Object.keys(fields).length) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "No policy fields were supplied.",
    });
  }
  return fields;
}

export function updatePolicy(body, adminId) {
  const fields = validatePolicyUpdate(body);
  const before = policyRepo.getPolicy();
  const after = policyRepo.updatePolicy(fields, adminId);
  return { before, after };
}

export function validateOverride(body) {
  if (!body || typeof body !== "object") {
    throw new AppError("validation_failed", { status: 400, message: "Invalid override body." });
  }
  if (!isValidEmail(body.email)) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "A valid email address is required.",
      fields: { email: "Enter a valid email address." },
    });
  }
  const rawDaily = body.dailyLimit;
  const rawCooldown = body.cooldownSeconds;
  if (rawDaily !== null && rawDaily !== undefined) {
    const value = Number(rawDaily);
    if (!Number.isInteger(value) || value < 1 || value > 1000) {
      throw new AppError("validation_failed", {
        status: 400,
        message: "dailyLimit must be 1-1000, or null for unlimited.",
      });
    }
  }
  if (rawCooldown !== null && rawCooldown !== undefined) {
    const value = Number(rawCooldown);
    if (!Number.isInteger(value) || value < 0 || value > 86400) {
      throw new AppError("validation_failed", {
        status: 400,
        message: "cooldownSeconds must be 0-86400, or null to use the global value.",
      });
    }
  }
  return {
    email: normalizeEmail(body.email),
    dailyLimit: rawDaily === null || rawDaily === undefined ? null : Number(rawDaily),
    cooldownSeconds:
      rawCooldown === null || rawCooldown === undefined ? null : Number(rawCooldown),
    note: typeof body.note === "string" ? body.note.slice(0, 300) : null,
  };
}

export function setOverride(body, adminId) {
  const value = validateOverride(body);
  policyRepo.upsertOverride({ ...value, adminId });
  return policyRepo.getOverride(value.email);
}

export function removeOverride(email) {
  if (!isValidEmail(email)) {
    throw new AppError("validation_failed", { status: 400, message: "Invalid email address." });
  }
  return policyRepo.deleteOverride(normalizeEmail(email));
}

export function mailOverview(query = {}) {
  const policy = policyRepo.getPolicy();
  const limit = clampInt(query.limit, { min: 1, max: 100, fallback: 50 });
  const offset = clampInt(query.offset, { min: 0, max: 1_000_000, fallback: 0 });
  const outcome = ["sent", "failed"].includes(query.outcome) ? query.outcome : null;
  const search = typeof query.email === "string" && query.email.trim() ? query.email.trim().slice(0, 120) : null;

  const addresses = codeRepo.sendLogByAddress({ limit, offset, email: search });
  const logs = codeRepo.listSendLog({ limit, offset, outcome, email: search });
  const cooldown = policy.cooldown_seconds;

  return {
    ok: true,
    policy,
    overrides: policyRepo.listOverrides(),
    stats: codeRepo.sendLogStats(),
    addresses: {
      total: addresses.total,
      limit,
      offset,
      items: addresses.rows.map((row) => ({
        ...row,
        cooldownRemainingSeconds:
          cooldown > 0 && row.lastSentAt
            ? Math.max(0, Math.floor(cooldown - (Date.now() - Date.parse(`${row.lastSentAt.replace(" ", "T")}Z`)) / 1000))
            : 0,
      })),
    },
    logs: { limit, offset, items: logs },
  };
}
