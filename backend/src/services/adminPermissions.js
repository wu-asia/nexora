/**
 * Fine-grained administrator permissions.
 *
 * Authority is always derived from the live database row: Owner is authorised
 * by its immutable role, ordinary Admins only by explicit grants. Requests,
 * cookies and the frontend never supply a permission list that is trusted
 * here. Because grants are read on every request, changes take effect without
 * a re-login or session revocation.
 */

import { AppError } from "../utils/errors.js";
import * as adminRepo from "../repositories/admins.js";
import * as permissionRepo from "../repositories/adminPermissions.js";

export const PERMISSION_DEFINITIONS = permissionRepo.PERMISSION_DEFINITIONS;
export const DEFAULT_ADMIN_PERMISSION_KEYS = permissionRepo.DEFAULT_ADMIN_PERMISSION_KEYS;

export function listDefinitions() {
  return permissionRepo.listDefinitions();
}

/** Owner: every key. Ordinary Admin: explicit grants plus implied ticket keys. */
export function effectivePermissionsForAdmin(adminId) {
  const admin = adminRepo.findAdminById(adminId);
  if (!admin || admin.disabled || admin.deleted_at) return [];
  if (admin.role === "owner") return [...permissionRepo.ALL_PERMISSION_KEYS].sort();

  const allowed = new Set(
    permissionRepo.listGrants(adminId).filter((key) => {
      const definition = permissionRepo.PERMISSION_DEFINITIONS.find((item) => item.key === key);
      return Boolean(definition && !definition.ownerOnly);
    })
  );
  if (allowed.has("tickets.manage")) {
    for (const definition of permissionRepo.PERMISSION_DEFINITIONS) {
      if (definition.key.startsWith("tickets.") && !definition.ownerOnly) {
        allowed.add(definition.key);
      }
    }
  }
  return [...allowed].sort();
}

export function hasPermission(adminId, key) {
  if (typeof key !== "string" || !key) return false;
  return effectivePermissionsForAdmin(adminId).includes(key);
}

function requireOwnerActor(actorId) {
  const actor = actorId == null ? null : adminRepo.findAdminById(actorId);
  if (!actor || actor.disabled || actor.deleted_at || actor.role !== "owner") {
    throw new AppError("forbidden", {
      status: 403,
      message: "Only an owner can manage administrator permissions.",
    });
  }
  return actor;
}

function findGrantTarget(adminId) {
  const admin = adminRepo.findAdminById(adminId);
  if (!admin || admin.deleted_at) {
    throw new AppError("not_found", { status: 404, message: "Administrator not found." });
  }
  if (admin.role === "owner") {
    throw new AppError("owner_protected", {
      status: 409,
      message: "Owner permissions come from the owner role and cannot be edited.",
    });
  }
  return admin;
}

/** Owner view of one ordinary Admin's grants, with the full catalogue. */
export function getAdminPermissions({ adminId, actorId }) {
  requireOwnerActor(actorId);
  findGrantTarget(adminId);
  return {
    adminId,
    permissions: permissionRepo.listGrants(adminId),
    effective: effectivePermissionsForAdmin(adminId),
    definitions: listDefinitions(),
  };
}

/**
 * Replaces an ordinary Admin's explicit permission set in one transaction.
 * Unknown keys and owner-only keys are rejected instead of being silently
 * stored, so request tampering can never create a hidden privilege.
 */
export function replaceAdminPermissions({ adminId, keys, actorId }) {
  const actor = requireOwnerActor(actorId);
  findGrantTarget(adminId);
  if (!Array.isArray(keys) || keys.some((key) => typeof key !== "string" || !key)) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "A list of permission keys is required.",
      fields: { permissions: "Provide a list of valid permission keys." },
    });
  }
  const requested = [...new Set(keys)];
  for (const key of requested) {
    const definition = permissionRepo.findDefinition(key);
    if (!definition) {
      throw new AppError("permission_unknown", {
        status: 400,
        message: `Unknown permission key: ${key}`,
        fields: { permissions: "One or more permission keys are not recognised." },
      });
    }
    if (definition.ownerOnly) {
      throw new AppError("permission_not_grantable", {
        status: 400,
        message: "This permission is reserved for the owner role.",
        fields: { permissions: "Owner-only permissions cannot be granted." },
      });
    }
  }
  const result = permissionRepo.replaceGrants({
    adminId,
    keys: requested,
    grantedByAdminId: actor.id,
  });
  return {
    adminId,
    ...result,
    effective: effectivePermissionsForAdmin(adminId),
  };
}
