/**
 * Session management with an explicit actor scope.
 *
 * Owner can list and revoke ordinary-admin sessions. Ordinary Admin can only
 * list/revoke their own sessions. Owner accounts are never revocable through
 * this management surface (logout remains the Owner's own action).
 */

import { AppError } from "../utils/errors.js";
import { transaction } from "../database/index.js";
import { audit } from "./audit.js";
import { recordSecurityEvent, scopedAdminId } from "./adminSecurity.js";
import * as adminRepo from "../repositories/admins.js";

const STATUSES = new Set(["active", "revoked", "expired", "all"]);

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function actorOf(actorId) {
  const actor = actorId == null ? null : adminRepo.findAdminById(actorId);
  if (!actor || actor.disabled || actor.deleted_at) {
    throw new AppError("forbidden", { status: 403, message: "Administrator access required." });
  }
  return actor;
}

function publicSession(row) {
  return {
    id: row.id,
    adminId: row.admin_id,
    admin: {
      id: row.admin_id,
      username: row.username,
      displayName: row.display_name,
      email: row.email,
      role: row.role,
    },
    status: row.status,
    createdAt: row.created_at,
    lastSeenAt: row.last_seen_at,
    expiresAt: row.expires_at,
    maxExpiresAt: row.max_expires_at,
    revokedAt: row.revoked_at,
    ipHash: row.ip_hash,
    userAgent: row.user_agent,
  };
}

export function listSessions(query = {}, actorId = null, request = null) {
  const adminId = scopedAdminId(actorId, query.adminId);
  const status = STATUSES.has(query.status) ? query.status : "active";
  const limit = clampInt(query.limit, 50, 1, 100);
  const offset = clampInt(query.offset, 0, 0, 1_000_000);
  const rows = adminRepo.listSessions({ adminId, status, limit, offset });
  const total = adminRepo.countSessions({ adminId, status });
  const actor = actorOf(actorId);
  return {
    ok: true,
    total,
    limit,
    offset,
    status,
    scope: actor.role === "owner" ? "all" : "self",
    sessions: rows.map(publicSession),
  };
}

/**
 * Revokes exactly one session. `sessionId` is the stored SHA-256 digest, not a
 * usable token. Every decision is made again inside a transaction so a
 * concurrent role/status change cannot widen the actor's authority.
 */
export function revokeSessionById({ sessionId, actorId, request = null, reason = "manual" }) {
  const actor = actorOf(actorId);
  return transaction(() => {
    const session = adminRepo.findSessionRecord(sessionId);
    if (!session) {
      throw new AppError("not_found", { status: 404, message: "Session not found." });
    }
    if (actor.role !== "owner" && session.admin_id !== actor.id) {
      throw new AppError("forbidden", {
        status: 403,
        message: "You can only revoke your own sessions.",
      });
    }
    if (session.role === "owner") {
      throw new AppError("owner_protected", {
        status: 409,
        message: "Owner sessions cannot be revoked through session management.",
      });
    }
    if (session.revoked_at) {
      return { ok: true, revoked: false, session: publicSession(session) };
    }
    const changed = adminRepo.revokeSession(session.id);
    const target = adminRepo.findAdminById(session.admin_id);
    if (request) {
      audit(request, "admin_session_revoked", {
        targetType: "admin",
        targetId: session.admin_id,
        outcome: "revoked",
        detail: { scope: actor.role === "owner" ? "owner" : "self", reason, sessionsRevoked: changed },
      });
    }
    recordSecurityEvent({
      admin: target,
      event: "session_revoked",
      method: "session",
      result: "revoked",
      reason,
      sessionId: session.id,
      ipHash: session.ip_hash,
      userAgent: session.user_agent,
      detail: { scope: actor.role === "owner" ? "owner" : "self", sessionsRevoked: changed },
    });
    const updated = adminRepo.findSessionRecord(session.id);
    return { ok: true, revoked: changed > 0, session: publicSession(updated) };
  });
}
