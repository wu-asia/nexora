/**
 * Phase 4 security-history service.
 *
 * A single place for the privacy boundary used by login history and session
 * management: Owner may query across ordinary administrators, while an
 * ordinary Admin is always confined to their own rows even if a forged
 * `adminId`/`actorId` is supplied in the query string.
 */

import { AppError } from "../utils/errors.js";
import { identitySnapshot, reasonCode, sourceUserAgent } from "../utils/auditIdentity.js";
import * as adminRepo from "../repositories/admins.js";
import * as historyRepo from "../repositories/adminLoginHistory.js";

const LOGIN_EVENTS = new Set([
  "login_success", "login_failure", "logout", "session_revoked",
  "password_changed", "password_reset", "account_suspended", "account_restored",
]);
const METHODS = new Set(["password", "email_code", "session", "system"]);
const RESULTS = new Set(["success", "failure", "revoked"]);

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function dateBound(value) {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

function actorOf(actorId) {
  const actor = actorId == null ? null : adminRepo.findAdminById(actorId);
  if (!actor || actor.disabled || actor.deleted_at) {
    throw new AppError("forbidden", { status: 403, message: "Administrator access required." });
  }
  return actor;
}

/**
 * Resolves the only admin id a query is allowed to touch. An ordinary Admin
 * who explicitly requests somebody else gets a 403 rather than a silently
 * narrowed result: the attempt itself is unambiguous and auditable.
 */
export function scopedAdminId(actorId, requested = null) {
  const actor = actorOf(actorId);
  if (actor.role === "owner") {
    if (requested === null || requested === undefined || requested === "") return null;
    const id = Number.parseInt(requested, 10);
    if (!Number.isInteger(id) || id <= 0) {
      throw new AppError("validation_failed", {
        status: 400,
        message: "A valid administrator id is required.",
        fields: { adminId: "Enter a valid administrator id." },
      });
    }
    return id;
  }
  if (requested !== null && requested !== undefined && requested !== "" && String(requested) !== String(actor.id)) {
    throw new AppError("forbidden", {
      status: 403,
      message: "You can only view your own security history.",
    });
  }
  return actor.id;
}

function parseSnapshot(raw) {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function parseDetail(raw) {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function recordSecurityEvent({
  admin = null,
  adminId = null,
  emailAttempt = null,
  event,
  method = null,
  result = "success",
  reason = null,
  sessionId = null,
  ipHash = null,
  userAgent = null,
  detail = null,
}) {
  if (!LOGIN_EVENTS.has(event)) throw new Error(`Unknown security event: ${event}`);
  if (method !== null && !METHODS.has(method)) throw new Error(`Unknown security method: ${method}`);
  if (!RESULTS.has(result)) throw new Error(`Unknown security result: ${result}`);

  const account = admin ?? (adminId == null ? null : adminRepo.findAdminById(adminId));
  const snapshot = identitySnapshot(account) ?? {
    id: null,
    username: null,
    displayName: null,
    email: typeof emailAttempt === "string" ? emailAttempt : null,
    role: null,
  };

  historyRepo.insertLoginEvent({
    adminId: account?.id ?? (Number.isInteger(adminId) ? adminId : null),
    adminSnapshot: snapshot,
    event,
    method,
    result,
    reason: reasonCode(reason),
    emailAttempt: typeof emailAttempt === "string" ? emailAttempt.slice(0, 320) : null,
    sessionId: typeof sessionId === "string" ? sessionId.slice(0, 128) : null,
    ipHash,
    userAgent: sourceUserAgent(userAgent),
    detail,
  });
}

/** Self-scoped for ordinary Admins; Owner can filter any account. */
export function listLoginHistory(query = {}, actorId = null) {
  const adminId = scopedAdminId(actorId, query.adminId);
  const event = LOGIN_EVENTS.has(query.event) ? query.event : null;
  const result = RESULTS.has(query.result) ? query.result : null;
  const from = dateBound(query.from);
  const to = dateBound(query.to);
  const limit = clampInt(query.limit, 50, 1, 100);
  const offset = clampInt(query.offset, 0, 0, 1_000_000);
  const params = {
    adminId,
    event,
    result,
    from: from ? `${from} 00:00:00` : null,
    to: to ? `${to} 23:59:59` : null,
  };
  const rows = historyRepo.listLoginHistory({ ...params, limit, offset });
  const total = historyRepo.countLoginHistory(params);
  const actor = actorOf(actorId);
  return {
    ok: true,
    total,
    limit,
    offset,
    scope: actor.role === "owner" ? "all" : "self",
    entries: rows.map((row) => ({
      id: row.id,
      adminId: row.admin_id,
      admin: parseSnapshot(row.admin_snapshot),
      event: row.event,
      method: row.method,
      result: row.result,
      reason: row.reason,
      emailAttempt: row.email_attempt,
      sessionId: row.session_id,
      ipHash: row.ip_hash,
      userAgent: row.user_agent,
      detail: parseDetail(row.detail),
      at: row.created_at,
    })),
  };
}
