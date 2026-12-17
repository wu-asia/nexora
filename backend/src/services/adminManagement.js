/**
 * Administrator and user management for the console.
 * Owners are protected from accidental removal: the last active owner can
 * never be demoted or deleted.
 */

import { transaction } from "../database/index.js";
import { AppError } from "../utils/errors.js";
import { isValidEmail, normalizeEmail } from "../utils/validation.js";
import { hashPassword } from "../utils/password.js";
import {
  USERNAME_TAKEN_MESSAGE,
  validatePassword,
  validateUsername,
  usernameKey,
} from "../utils/credentials.js";
import * as adminRepo from "../repositories/admins.js";
import * as feedbackRepo from "../repositories/feedback.js";
import { resetAdminPassword } from "./adminAuth.js";
import { hasPermission } from "./adminPermissions.js";
import { recordSecurityEvent, scopedAdminId } from "./adminSecurity.js";

function publicAdmin(row) {
  return {
    id: row.id,
    email: row.email,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    disabled: row.disabled === 1,
    mustChangePassword: row.must_change_password === 1,
    deleted: Boolean(row.deleted_at),
    deletedAt: row.deleted_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastLoginAt: row.last_login_at,
    emailVerifiedAt: row.email_verified_at,
    passwordUpdatedAt: row.password_updated_at ?? null,
  };
}

/** Reading accounts needs an Owner or an explicit `admins.view` grant. */
function requireAdminViewer(actorId) {
  if (actorId == null) {
    throw new AppError("forbidden", { status: 403, message: "Administrator access required." });
  }
  const actor = adminRepo.findAdminById(actorId);
  if (!actor || actor.disabled || actor.deleted_at) {
    throw new AppError("forbidden", { status: 403, message: "Administrator access required." });
  }
  if (actor.role !== "owner" && !hasPermission(actorId, "admins.view")) {
    throw new AppError("forbidden", {
      status: 403,
      message: "This account is not allowed to view administrator accounts.",
    });
  }
  return actor;
}

export function listAdmins({ actorId = null, includeDeleted = false } = {}) {
  requireAdminViewer(actorId);
  return adminRepo.listAdmins({ includeDeleted }).map(publicAdmin);
}

/** Account detail (no password material); includes deleted rows. */
export function getAdminAccount({ id, actorId }) {
  requireAdminViewer(actorId);
  const admin = findAdmin(id);
  return {
    ...publicAdmin(admin),
    activeSessions: adminRepo.countActiveSessions(id),
  };
}

/** Management operations are Owner-only even if a route guard is bypassed. */
function requireActiveOwner(actorId) {
  const actor = actorId == null ? null : adminRepo.findAdminById(actorId);
  if (!actor || actor.disabled || actor.deleted_at || actor.role !== "owner") {
    throw new AppError("forbidden", {
      status: 403,
      message: "Only an owner can manage administrator accounts.",
    });
  }
  return actor;
}

/**
 * Adds an administrator.
 *
 * Only an owner can reach this (route guard). The address becomes the login
 * identity; the username is a human-readable handle, optional and — when
 * supplied — restricted to letters, digits and underscores.
 *
 * Uniqueness is case-insensitive and is guaranteed by the database, not by the
 * query below: the pre-check exists to produce a friendly message, while
 * idx_admin_username_nocase is what makes two simultaneous inserts impossible.
 * The stored value keeps the casing the owner typed.
 */
/**
 * Creates an ordinary Admin account with an Owner-chosen initial password.
 *
 * Only the role "admin" is ever accepted here — an ordinary creation request
 * cannot create or promote an Owner (the legacy `role` field is rejected
 * rather than silently coerced). The password is validated, stored only as a
 * scrypt hash, and returned once in the caller's response (`initialPassword`)
 * for the Owner to hand over. The new Admin must change it on first sign-in:
 * `must_change_password = 1` gates every console endpoint until then.
 */
export async function addAdmin({
  email,
  username = null,
  displayName = null,
  role = "admin",
  password,
  actorId,
}) {
  requireActiveOwner(actorId);
  if (!isValidEmail(email)) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "A valid email address is required.",
      fields: { email: "Enter a valid email address." },
    });
  }
  const normalized = normalizeEmail(email);
  if (role !== undefined && role !== null && role !== "admin") {
    throw new AppError("forbidden", {
      status: 403,
      message: "New administrator accounts can only be created as ordinary Admin accounts.",
    });
  }

  const rawUsername = typeof username === "string" ? username : "";
  const chosenUsername = rawUsername === "" ? null : rawUsername;

  if (chosenUsername !== null) {
    const usernameError = validateUsername(chosenUsername);
    if (usernameError) {
      throw new AppError("validation_failed", {
        status: 400,
        message: usernameError,
        fields: { username: usernameError },
      });
    }
  }

  if (adminRepo.findAdminByEmail(normalized)) {
    throw new AppError("admin_exists", {
      status: 409,
      message: "This address is already an administrator.",
    });
  }

  // Email-derived names contain "@" and "." and therefore cannot collide with a
  // user-chosen username, but the check is applied to the effective value so
  // the invariant holds regardless of how the name was produced.
  const effectiveUsername = chosenUsername ?? normalized;
  const existing = adminRepo.findAdminByUsername(effectiveUsername);
  if (existing && usernameKey(existing.username) === usernameKey(effectiveUsername)) {
    throw new AppError("username_taken", {
      status: 409,
      message: USERNAME_TAKEN_MESSAGE,
      fields: { username: USERNAME_TAKEN_MESSAGE },
    });
  }

  const passwordProblem = validatePassword(password);
  if (passwordProblem) {
    throw new AppError("validation_failed", {
      status: 400,
      message: passwordProblem,
      fields: { password: passwordProblem },
    });
  }
  const passwordHash = await hashPassword(password);

  let id;
  try {
    id = adminRepo.insertAdminByEmail({
      email: normalized,
      username: effectiveUsername,
      displayName: typeof displayName === "string" ? displayName.trim().slice(0, 80) || null : null,
      role: "admin",
      passwordHash,
      mustChangePassword: true,
    });
  } catch (error) {
    // Lost a race against a concurrent insert: the unique index rejected it.
    // The other unique column (email) is reported as admin_exists instead.
    if (typeof error?.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT")) {
      if (/username/i.test(error.message || "")) {
        throw new AppError("username_taken", {
          status: 409,
          message: USERNAME_TAKEN_MESSAGE,
          fields: { username: USERNAME_TAKEN_MESSAGE },
        });
      }
      if (/email/i.test(error.message || "")) {
        throw new AppError("admin_exists", {
          status: 409,
          message: "This address is already an administrator.",
        });
      }
    }
    throw error;
  }
  return {
    admin: publicAdmin(adminRepo.findAdminById(id)),
    initialPassword: password,
  };
}

function findAdmin(id) {
  const admin =
    Number.isInteger(id) && id > 0 ? adminRepo.findAdminById(id) : null;
  if (!admin) {
    throw new AppError("not_found", { status: 404, message: "Administrator not found." });
  }
  return admin;
}

export function changeAdminRole({ id, role, actorId }) {
  if (role !== "admin" && role !== "owner") {
    throw new AppError("validation_failed", {
      status: 400,
      message: "Role must be admin or owner.",
      fields: { role: "Choose admin or owner." },
    });
  }
  const admin = findAdmin(id);
  if (admin.deleted_at) {
    throw new AppError("not_found", { status: 404, message: "Administrator not found." });
  }
  if (admin.role === "owner" && role !== "owner" && adminRepo.countOwners() <= 1) {
    throw new AppError("last_owner", {
      status: 409,
      message: "The last owner cannot be demoted.",
    });
  }
  if (admin.id === actorId && role !== admin.role) {
    throw new AppError("cannot_change_self", {
      status: 409,
      message: "You cannot change your own role.",
    });
  }
  requireActiveOwner(actorId);
  const sessionsRevoked = transaction(() => {
    adminRepo.updateAdminRole(id, role);
    // Soft-revoke instead of deleting rows: the change applies immediately and
    // the revocation trail remains visible for audit. Both writes commit
    // together so a promoted account can never keep an un-revoked session.
    return adminRepo.revokeSessionsForAdmin(id);
  });
  recordSecurityEvent({
    admin,
    event: "session_revoked",
    method: "system",
    result: "revoked",
    reason: "role_change",
    detail: { sessionsRevoked, role },
  });
  return publicAdmin(adminRepo.findAdminById(id));
}

/**
 * Suspends or restores an administrator account. Only an active Owner may do
 * this, and Owner accounts are never suspendable through this operation (so
 * an ordinary Admin can never disable a higher-privileged account). Suspension
 * revokes every existing session in the repository layer; restoring the
 * account never revives those revoked sessions.
 */
export function setAdministratorDisabled({ id, disabled, actorId }) {
  requireActiveOwner(actorId);
  const admin = findAdmin(id);
  if (admin.deleted_at) {
    throw new AppError("not_found", { status: 404, message: "Administrator not found." });
  }
  if (admin.role === "owner") {
    throw new AppError("owner_protected", {
      status: 409,
      message: "Owner accounts cannot be disabled.",
    });
  }
  adminRepo.setAdminDisabled(id, Boolean(disabled));
  recordSecurityEvent({
    admin,
    event: disabled ? "account_suspended" : "account_restored",
    method: "system",
    result: "success",
    reason: "owner_action",
    detail: { disabled: Boolean(disabled) },
  });
  return publicAdmin(adminRepo.findAdminById(id));
}

/** Revokes every live session for an ordinary Admin account. */
export function revokeAdministratorSessions({ id, actorId }) {
  requireActiveOwner(actorId);
  const admin = findAdmin(id);
  if (admin.deleted_at) {
    throw new AppError("not_found", { status: 404, message: "Administrator not found." });
  }
  if (admin.role === "owner") {
    throw new AppError("owner_protected", {
      status: 409,
      message: "Owner account sessions cannot be revoked through this operation.",
    });
  }
  const sessionsRevoked = adminRepo.revokeSessionsForAdmin(id);
  recordSecurityEvent({
    admin,
    event: "session_revoked",
    method: "system",
    result: "revoked",
    reason: "owner_bulk_revoke",
    detail: { sessionsRevoked },
  });
  return { id, sessionsRevoked };
}

/**
 * Owner resets an ordinary Admin's password to a new temporary password.
 * The new password is hashed with scrypt, must be changed at next sign-in
 * (`must_change_password = 1`), and every existing session is revoked.
 * The plaintext is returned once to the Owner for hand-over and never stored
 * or logged.
 */
export async function resetAdministratorPassword({ id, password, actorId }) {
  requireActiveOwner(actorId);
  const admin = findAdmin(id);
  if (admin.deleted_at) {
    throw new AppError("not_found", { status: 404, message: "Administrator not found." });
  }
  if (admin.role === "owner") {
    throw new AppError("owner_protected", {
      status: 409,
      message: "Owner accounts cannot be reset through administrator management.",
    });
  }
  const result = await resetAdminPassword({
    adminId: id,
    password,
    source: "owner",
    actorId,
    requireChange: true,
  });
  return {
    admin: publicAdmin(adminRepo.findAdminById(id)),
    temporaryPassword: password,
    sessionsRevoked: result.sessionsRevoked,
  };
}

/**
 * Soft-deletes an ordinary Admin account.
 *
 * The row is retained (deleted_at set) so historical ticket replies, status
 * events and audit log entries keep their author identity; all sessions are
 * revoked in the same transaction. Owner accounts are never deleted through
 * this lifecycle operation.
 */
export function removeAdmin({ id, actorId }) {
  const admin = findAdmin(id);
  if (admin.deleted_at) {
    throw new AppError("not_found", { status: 404, message: "Administrator not found." });
  }
  if (admin.role === "owner" && adminRepo.countOwners() <= 1) {
    throw new AppError("last_owner", {
      status: 409,
      message: "The last owner cannot be deleted.",
    });
  }
  if (admin.id === actorId) {
    throw new AppError("cannot_delete_self", {
      status: 409,
      message: "You cannot delete your own account.",
    });
  }
  requireActiveOwner(actorId);
  if (admin.role === "owner") {
    throw new AppError("owner_protected", {
      status: 409,
      message: "Owner accounts cannot be deleted through administrator management.",
    });
  }
  return transaction(() => {
    const removed = adminRepo.softDeleteAdmin(id) > 0;
    const sessionsRevoked = removed ? adminRepo.revokeSessionsForAdmin(id) : 0;
    return { removed, softDeleted: true, id, sessionsRevoked };
  });
}

function clampInt(value, { min, max, fallback }) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function listUsers(query = {}) {
  const limit = clampInt(query.limit, { min: 1, max: 100, fallback: 50 });
  const offset = clampInt(query.offset, { min: 0, max: 1_000_000, fallback: 0 });
  const email = typeof query.email === "string" && query.email.trim()
    ? query.email.trim().slice(0, 120)
    : null;
  const result = feedbackRepo.listUsers({ limit, offset, email });
  return {
    ok: true,
    total: result.total,
    limit,
    offset,
    users: result.rows.map((row) => ({
      email: row.email,
      ticketCount: row.ticketCount,
      lastSubmittedAt: row.lastSubmittedAt,
    })),
  };
}

export function userHistory(email) {
  if (!isValidEmail(email)) {
    throw new AppError("validation_failed", { status: 400, message: "Invalid email address." });
  }
  const normalized = normalizeEmail(email);
  const summary = feedbackRepo.listUsers({ email: normalized, limit: 1 }).rows[0] ?? null;
  return {
    ok: true,
    email: normalized,
    ticketCount: summary?.ticketCount ?? 0,
    lastSubmittedAt: summary?.lastSubmittedAt ?? null,
    tickets: feedbackRepo.listTicketsForEmail(normalized),
  };
}

function parseJson(value) {
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

/**
 * Audit reads are role-scoped. `audit.view` may be granted to an ordinary
 * Admin, but that key never unlocks other administrators' activity: the
 * service forces the query to the caller's own id before touching the DB.
 */
export function listAudit(query = {}, actorId = null) {
  const adminId = scopedAdminId(actorId, query.adminId);
  const requestedTarget = query.targetId;
  if (actorId != null) {
    const actor = adminRepo.findAdminById(actorId);
    if (
      actor?.role !== "owner" &&
      requestedTarget !== null &&
      requestedTarget !== undefined &&
      requestedTarget !== "" &&
      String(requestedTarget) !== String(actorId)
    ) {
      throw new AppError("forbidden", {
        status: 403,
        message: "You can only view your own audit trail.",
      });
    }
  }
  const targetId = requestedTarget === null || requestedTarget === undefined || requestedTarget === ""
    ? null
    : String(requestedTarget).slice(0, 80);
  const limit = clampInt(query.limit, { min: 1, max: 100, fallback: 50 });
  const offset = clampInt(query.offset, { min: 0, max: 1_000_000, fallback: 0 });
  const action = typeof query.action === "string" && /^[a-z_]{1,60}$/.test(query.action)
    ? query.action
    : null;
  const outcome = ["success", "failure", "revoked"].includes(query.outcome) ? query.outcome : null;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(query.from || "") ? `${query.from} 00:00:00` : null;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(query.to || "") ? `${query.to} 23:59:59` : null;
  const rows = adminRepo.listAudit({ limit, offset, action, adminId, targetId, outcome, from, to });
  const total = adminRepo.countAudit({ action, adminId, targetId, outcome, from, to });
  const actor = actorId == null ? null : adminRepo.findAdminById(actorId);
  return {
    ok: true,
    total,
    limit,
    offset,
    scope: actor?.role === "owner" ? "all" : "self",
    entries: rows.map((entry) => ({
      id: entry.id,
      actor: entry.username || entry.admin_email || "Unknown",
      actorId: entry.admin_id,
      actorSnapshot: parseJson(entry.actor_snapshot),
      targetSnapshot: parseJson(entry.target_snapshot),
      action: entry.action,
      targetType: entry.target_type,
      targetId: entry.target_id,
      outcome: entry.outcome,
      detail: parseJson(entry.detail),
      changeSummary: parseJson(entry.change_summary),
      at: entry.created_at,
    })),
  };
}
