/**
 * Administrator and user management for the console.
 * Owners are protected from accidental removal: the last active owner can
 * never be demoted or deleted.
 */

import crypto from "node:crypto";
import { AppError } from "../utils/errors.js";
import { isValidEmail, normalizeEmail } from "../utils/validation.js";
import * as adminRepo from "../repositories/admins.js";
import * as feedbackRepo from "../repositories/feedback.js";

function publicAdmin(row) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    role: row.role,
    disabled: row.disabled === 1,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
    emailVerifiedAt: row.email_verified_at,
  };
}

export function listAdmins() {
  return adminRepo.listAdmins().map(publicAdmin);
}

function requireRole(role) {
  if (role !== "admin" && role !== "owner") {
    throw new AppError("validation_failed", {
      status: 400,
      message: "Role must be admin or owner.",
      fields: { role: "Choose admin or owner." },
    });
  }
  return role;
}

export function addAdmin({ email, displayName = null, role = "admin" }) {
  if (!isValidEmail(email)) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "A valid email address is required.",
      fields: { email: "Enter a valid email address." },
    });
  }
  const normalized = normalizeEmail(email);
  requireRole(role);
  if (adminRepo.findAdminByEmail(normalized)) {
    throw new AppError("admin_exists", {
      status: 409,
      message: "This address is already an administrator.",
    });
  }

  const id = adminRepo.insertAdminByEmail({
    email: normalized,
    displayName: typeof displayName === "string" ? displayName.trim().slice(0, 80) || null : null,
    role,
    passwordHash: `random$${crypto.randomBytes(32).toString("hex")}`,
  });
  return publicAdmin(adminRepo.findAdminById(id));
}

function findAdmin(id) {
  const admin = adminRepo.findAdminById(id);
  if (!admin) {
    throw new AppError("not_found", { status: 404, message: "Administrator not found." });
  }
  return admin;
}

export function changeAdminRole({ id, role, actorId }) {
  requireRole(role);
  const admin = findAdmin(id);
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
  adminRepo.updateAdminRole(id, role);
  adminRepo.deleteSessionsForAdmin(id);
  return publicAdmin(adminRepo.findAdminById(id));
}

export function removeAdmin({ id, actorId }) {
  const admin = findAdmin(id);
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
  const removed = adminRepo.deleteAdmin(id) > 0;
  return { removed, id };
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

export function listAudit(query = {}) {
  const limit = clampInt(query.limit, { min: 1, max: 100, fallback: 50 });
  const offset = clampInt(query.offset, { min: 0, max: 1_000_000, fallback: 0 });
  const action = typeof query.action === "string" && /^[a-z_]{1,60}$/.test(query.action)
    ? query.action
    : null;
  const from = /^\d{4}-\d{2}-\d{2}$/.test(query.from || "") ? `${query.from} 00:00:00` : null;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(query.to || "") ? `${query.to} 23:59:59` : null;
  return {
    ok: true,
    limit,
    offset,
    entries: adminRepo.listAudit({ limit, offset, action, from, to }).map((entry) => {
      let detail = null;
      try {
        detail = entry.detail ? JSON.parse(entry.detail) : null;
      } catch {
        detail = null;
      }
      return {
        id: entry.id,
        actor: entry.username || entry.admin_email || "Unknown",
        action: entry.action,
        targetType: entry.target_type,
        targetId: entry.target_id,
        detail,
        at: entry.created_at,
      };
    }),
  };
}
