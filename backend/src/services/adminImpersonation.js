/**
 * Secure Owner -> ordinary Admin impersonation.
 *
 * Authority rules enforced here, not in the UI:
 *   - only a real, active Owner session can start an impersonation;
 *   - the Owner must re-enter their current password (no client-supplied identity);
 *   - the target must be an active, non-owner Admin that is not suspended,
     soft-deleted or in forced-password-change state;
 * * the impersonation is a separate short-lived session with its own token and
 *   CSRF digest; the Owner's real session is never replaced or revoked;
 *   - one active impersonation per Owner, enforced in the repository;
 *   - every action taken through it is audited with the REAL Owner as actor
 *     and the target as effective admin.
 */

import crypto from "node:crypto";
import { config } from "../config/index.js";
import { transaction } from "../database/index.js";
import { AppError } from "../utils/errors.js";
import { identitySnapshot, reasonCode, sourceUserAgent } from "../utils/auditIdentity.js";
import { verifyPassword } from "../utils/password.js";
import { verificationHashFor } from "./adminAuth.js";
import * as adminRepo from "../repositories/admins.js";
import * as impRepo from "../repositories/adminImpersonations.js";

function sha256(value) {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function newToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function isoFromNow(seconds) {
  return new Date(Date.now() + seconds * 1000)
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, "");
}

function clampInt(value, fallback, min, max) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
}

function requireLiveOwner(actorId, ownerSessionId) {
  const owner = actorId == null ? null : adminRepo.findAdminById(actorId);
  if (!owner || owner.disabled || owner.deleted_at || owner.role !== "owner") {
    throw new AppError("forbidden", {
      status: 403,
      message: "Only an active owner can impersonate an administrator.",
    });
  }
  if (!ownerSessionId || typeof ownerSessionId !== "string") {
    throw new AppError("unauthorized", { status: 401, message: "Please sign in again." });
  }
  const session = adminRepo.findValidSession(ownerSessionId);
  if (!session || session.admin_id !== owner.id || session.disabled) {
    throw new AppError("unauthorized", { status: 401, message: "Please sign in again." });
  }
  return { owner, session };
}

function findValidTarget(targetId) {
  const target = adminRepo.findAdminById(targetId);
  if (!target || target.deleted_at) {
    throw new AppError("not_found", { status: 404, message: "Administrator not found." });
  }
  if (target.role === "owner") {
    throw new AppError("owner_protected", {
      status: 409,
      message: "Owner accounts cannot be impersonated.",
    });
  }
  if (target.disabled) {
    throw new AppError("admin_disabled", {
      status: 409,
      message: "This administrator account is suspended.",
    });
  }
  if (target.must_change_password === 1) {
    throw new AppError("password_change_required", {
      status: 409,
      message: "This administrator must change their password before they can be impersonated.",
    });
  }
  return target;
}

function validateReason(raw) {
  if (typeof raw !== "string") {
    throw new AppError("validation_failed", {
      status: 400,
      message: "A reason is required to start an impersonation.",
      fields: { reason: "Describe why impersonation is needed." },
    });
  }
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
  if (cleaned.length < 3) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "Provide a reason of at least 3 characters.",
      fields: { reason: "Describe why impersonation is needed." },
    });
  }
  return cleaned;
}

/**
 * Closes any active impersonation whose Owner session or target is no longer
 * valid. Called before a new start so a revoked Owner session cannot leave a
 * stale active row that blocks future impersonation.
 */
function pruneStaleForOwner(ownerId) {
  const active = impRepo.findActiveByOwner(ownerId);
  if (!active) return;
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  let reason = null;
  if (active.expires_at <= now) reason = "expired";
  if (!reason) {
    const session = adminRepo.findValidSession(active.owner_session_id);
    if (!session || session.admin_id !== ownerId) reason = "owner_session_revoked";
  }
  if (!reason) {
    const target = adminRepo.findAdminById(active.target_admin_id);
    if (!target || target.deleted_at) reason = "target_deleted";
    else if (target.disabled) reason = "target_disabled";
    else if (target.must_change_password === 1) reason = "target_password_change";
  }
  if (reason) {
    impRepo.endImpersonation({
      id: active.id,
      endReason: reason,
      voluntary: false,
      endedByAdminId: ownerId,
    });
  }
}

async function verifyOwnerPassword(owner, password) {
  if (typeof password !== "string" || password.length === 0 || password.length > 200) {
    throw new AppError("invalid_reauth", {
      status: 401,
      message: "Your current password is required to impersonate an administrator.",
    });
  }
  const stored = await verificationHashFor(owner);
  const ok = await verifyPassword(password, stored);
  if (!ok) {
    throw new AppError("invalid_reauth", {
      status: 401,
      message: "The password was not correct. Impersonation was not started.",
    });
  }
  return true;
}

/**
 * Starts an impersonation after Owner password re-authentication.
 * Returns the impersonation token/CSRF token once; only their hashes are kept.
 */
export async function startImpersonation({
  actorId,
  ownerSessionId,
  targetId,
  password,
  reason,
  readOnly = false,
  ipHash = null,
  userAgent = null,
}) {
  const { owner, session } = requireLiveOwner(actorId, ownerSessionId);
  pruneStaleForOwner(owner.id);
  const cleanReason = validateReason(reason);

  // Re-authenticate BEFORE any target lookup or row write.
  await verifyOwnerPassword(owner, password);

  const parsedTarget = Number.parseInt(targetId, 10);
  if (!Number.isInteger(parsedTarget) || parsedTarget <= 0) {
    throw new AppError("not_found", { status: 404, message: "Administrator not found." });
  }
  const target = findValidTarget(parsedTarget);

  const token = newToken();
  const ttl = config.adminImpersonationTtlSeconds;
  const expiresAt = isoFromNow(ttl);
  // The CSRF digest matches the Owner's current session so the browser's
  // existing CSRF token keeps working throughout impersonation: no token is
  // swapped, and no target secret is ever generated or returned. The
  // impersonation session itself is still a fully independent authentication.
  if (!session.csrf_hash) {
    throw new AppError("unauthorized", {
      status: 401,
      message: "The owner session cannot be used for impersonation.",
    });
  }
  const csrfHash = session.csrf_hash;

  let row;
  try {
    row = await transaction(() => {
      const created = impRepo.createImpersonation({
        ownerAdminId: owner.id,
        targetAdminId: target.id,
        ownerSessionId: session.session_id,
        tokenHash: sha256(token),
        csrfHash,
        reason: cleanReason,
        readOnly: Boolean(readOnly),
        expiresAt,
        ipHash,
        userAgent: sourceUserAgent(userAgent),
        ownerSnapshot: identitySnapshot(owner),
        targetSnapshot: identitySnapshot(target),
      });
      if (!created) {
        throw new AppError("impersonation_active", {
          status: 409,
          message: "This owner already has an active impersonation. End it before starting another.",
        });
      }
      adminRepo.insertAudit({
        adminId: owner.id,
        action: "impersonation_started",
        targetType: "admin",
        targetId: String(target.id),
        detail: {
          reauth: "password_verified",
          reason: cleanReason,
          readOnly: Boolean(readOnly),
          expiresAt,
        },
        ipHash,
        impersonationId: created.id,
        effectiveAdminId: target.id,
        effectiveAdminSnapshot: identitySnapshot(target),
        sessionId: session.session_id,
      });
      return created;
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw error;
  }

  return {
    ok: true,
    // Cookie-only secret: never serialise this into a JSON body.
    token,
    impersonation: impRepo.publicImpersonation(row),
    admin: {
      id: target.id,
      email: target.email,
      displayName: target.display_name,
      role: target.role,
      mustChangePassword: false,
      auth: "impersonation",
    },
    expiresInSeconds: ttl,
  };
}

/**
 * Ends an impersonation manually. Accepts either the impersonation id from an
 * active impersonation request, or an Owner acting on their own active session.
 */
export function endImpersonation({
  impersonationId = null,
  actorId,
  ownerSessionId = null,
  ipHash = null,
  endReason = "manual",
}) {
  const actor = actorId == null ? null : adminRepo.findAdminById(actorId);
  if (!actor || actor.disabled || actor.deleted_at) {
    throw new AppError("forbidden", { status: 403, message: "Administrator access required." });
  }

  const row =
    impersonationId !== null
      ? impRepo.findById(impersonationId)
      : impRepo.findActiveByOwner(actor.id);

  if (!row) {
    throw new AppError("not_found", { status: 404, message: "Impersonation not found." });
  }
  if (actor.role !== "owner" && row.owner_admin_id !== actor.id) {
    throw new AppError("forbidden", {
      status: 403,
      message: "You cannot end an impersonation started by another administrator.",
    });
  }
  if (row.owner_admin_id !== actor.id) {
    throw new AppError("forbidden", {
      status: 403,
      message: "Only the owner who started an impersonation can end it.",
    });
  }
  if (row.ended_at) {
    return { ok: true, ended: false, impersonation: impRepo.publicImpersonation(row) };
  }

  const voluntary = endReason === "manual";
  const result = transaction(() => {
    const ended = impRepo.endImpersonation({
      id: row.id,
      endReason,
      voluntary,
      endedByAdminId: actor.id,
    });
    adminRepo.insertAudit({
      adminId: actor.id,
      action: "impersonation_ended",
      targetType: "admin",
      targetId: String(row.target_admin_id),
      detail: {
        endReason,
        voluntary,
        impersonatedFor: row.reason,
      },
      ipHash,
      outcome: voluntary ? "success" : "revoked",
      impersonationId: row.id,
      effectiveAdminId: row.target_admin_id,
      effectiveAdminSnapshot: JSON.parse(row.target_snapshot || "null"),
      sessionId: row.owner_session_id,
    });
    return ended;
  });

  return { ok: true, ended: result.changed, impersonation: impRepo.publicImpersonation(result.row) };
}

/**
 * Resolves an impersonation cookie into a request context. Returns null when
 * no cookie is present. Any invalid state ends the impersonation and throws a
 * 401 so the frontend clears its state immediately.
 */
export function resolveImpersonation(token, { ownerSessionId = null } = {}) {
  if (!token) return null;
  const hash = sha256(token);
  const row = impRepo.findActiveByTokenHash(hash);
  if (!row) {
    const error = new AppError("impersonation_expired", {
      status: 401,
      message: "This impersonation session is no longer active.",
    });
    error.clearImpersonationCookie = true;
    throw error;
  }

  let endReason = null;
  const now = new Date().toISOString().slice(0, 19).replace("T", " ");
  if (row.expires_at <= now) endReason = "expired";

  // Token-bound to the exact Owner session that started it: cannot be moved to
  // another browser or inherited through a different login.
  if (!endReason && (!ownerSessionId || row.owner_session_id !== ownerSessionId)) {
    endReason = "owner_session_revoked";
  }
  if (!endReason) {
    const ownerSession = adminRepo.findValidSession(row.owner_session_id);
    if (!ownerSession || ownerSession.admin_id !== row.owner_admin_id) {
      endReason = "owner_session_revoked";
    }
  }
  if (!endReason) {
    const owner = adminRepo.findAdminById(row.owner_admin_id);
    if (!owner || owner.disabled || owner.deleted_at || owner.role !== "owner") {
      endReason = "owner_disabled";
    }
  }
  if (!endReason) {
    const target = adminRepo.findAdminById(row.target_admin_id);
    if (!target || target.deleted_at) endReason = "target_deleted";
    else if (target.disabled) endReason = "target_disabled";
    else if (target.must_change_password === 1) endReason = "target_password_change";
    else if (target.role === "owner") endReason = "target_role_changed";
  }

  if (endReason) {
    try {
      endImpersonation({
        impersonationId: row.id,
        actorId: row.owner_admin_id,
        endReason,
      });
    } catch {
      /* invalidation must not be blocked by a secondary audit failure */
    }
    const error = new AppError("impersonation_expired", {
      status: 401,
      message:
        endReason === "expired"
          ? "This impersonation session has expired."
          : "This impersonation session is no longer valid.",
    });
    error.clearImpersonationCookie = true;
    error.endReason = endReason;
    throw error;
  }

  const target = adminRepo.findAdminById(row.target_admin_id);
  const context = impRepo.publicImpersonation(row);
  return {
    context,
    target,
    csrfHash: row.csrf_hash,
    tokenHash: hash,
    sessionId: row.id ? `imp-${row.id}` : null,
  };
}

/** Owner-facing history, name-scoped and paginated. */
export function listImpersonations(query = {}, actorId = null) {
  const actor = actorId == null ? null : adminRepo.findAdminById(actorId);
  if (!actor || actor.disabled || actor.deleted_at) {
    throw new AppError("forbidden", { status: 403, message: "Administrator access required." });
  }
  const requestedOwner = query.ownerAdminId;
  const requestedTarget = query.targetAdminId;
  if (actor.role !== "owner") {
    // Ordinary Admins have no business reading impersonation history at all.
    throw new AppError("forbidden", {
      status: 403,
      message: "Only an owner can view impersonation history.",
    });
  }
  const ownerFilter =
    requestedOwner === undefined || requestedOwner === null || requestedOwner === ""
      ? null
      : Number.parseInt(requestedOwner, 10);
  const targetFilter =
    requestedTarget === undefined || requestedTarget === null || requestedTarget === ""
      ? null
      : Number.parseInt(requestedTarget, 10);
  const limit = clampInt(query.limit, 50, 1, 100);
  const offset = clampInt(query.offset, 0, 0, 1_000_000);
  const filters = {
    ownerAdminId: Number.isInteger(ownerFilter) && ownerFilter > 0 ? ownerFilter : null,
    targetAdminId: Number.isInteger(targetFilter) && targetFilter > 0 ? targetFilter : null,
  };
  return {
    ok: true,
    total: impRepo.countImpersonations(filters),
    limit,
    offset,
    entries: impRepo.listImpersonations({ ...filters, limit, offset }),
  };
}
