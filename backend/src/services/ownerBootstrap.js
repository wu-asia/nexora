/**
 * Explicit, one-time Owner bootstrap and recovery.
 *
 * Startup NEVER creates or promotes an Owner. This service is the only
 * supported way to create the first Owner, or (with an explicit confirmation)
 * to recover an existing Owner account:
 *
 *   - normal bootstrap refuses if ANY Owner row already exists;
 *   - it never promotes an existing ordinary Admin based on email or order;
 *   - recovery requires the explicit confirmation phrase, resets the existing
 *     Owner's password (scrypt, unchanged algorithm) and revokes all of that
 *     Owner's sessions;
 *   - the action is recorded in admin_audit_log without any password material.
 *
 * It is called by backend/scripts/bootstrap-owner.js (`npm run
 * admin:bootstrap-owner`). Tests call it directly against temporary databases.
 */

import { hashPassword } from "../utils/password.js";
import { validatePassword, validateUsername } from "../utils/credentials.js";
import { isValidEmail, normalizeEmail } from "../utils/validation.js";
import { AppError } from "../utils/errors.js";
import { transaction } from "../database/index.js";
import * as adminRepo from "../repositories/admins.js";
import { recordSecurityEvent } from "./adminSecurity.js";

export const OWNER_RECOVERY_CONFIRMATION = "BOOTSTRAP-OWNER-RECOVERY";

function validationError(message, field) {
  return new AppError("validation_failed", {
    status: 400,
    message,
    fields: field ? { [field]: message } : undefined,
  });
}

export async function bootstrapOwner({
  email,
  password,
  recovery = false,
  recoveryConfirmation = "",
  username = null,
  displayName = "Owner",
}) {
  if (!isValidEmail(email)) {
    throw validationError("A valid email address is required.", "email");
  }
  const normalized = normalizeEmail(email);

  const passwordProblem = validatePassword(password);
  if (passwordProblem) {
    throw validationError(passwordProblem, "password");
  }

  if (recovery && recoveryConfirmation !== OWNER_RECOVERY_CONFIRMATION) {
    throw new AppError("recovery_not_authorized", {
      status: 403,
      message:
        "Owner recovery requires the explicit confirmation phrase " +
        `("${OWNER_RECOVERY_CONFIRMATION}").`,
    });
  }

  const rawUsername = typeof username === "string" ? username.trim() : "";
  if (rawUsername) {
    const problem = validateUsername(rawUsername);
    if (problem) throw validationError(problem, "username");
  }

  const existing = adminRepo.findAdminByEmail(normalized);

  if (existing) {
    if (existing.role !== "owner") {
      throw new AppError("admin_exists", {
        status: 409,
        message:
          "This address already belongs to an ordinary administrator. " +
          "Bootstrap never promotes an existing administrator; choose a different Owner address.",
      });
    }
    if (existing.deleted_at) {
      throw new AppError("owner_deleted", {
        status: 409,
        message:
          "This owner account is soft-deleted. Password recovery cannot make it usable; " +
          "restore the account explicitly first.",
      });
    }
    if (!recovery) {
      throw new AppError("owner_exists", {
        status: 409,
        message:
          "An Owner already exists. Normal bootstrap refuses to run; use the explicit recovery procedure if this is intentional.",
      });
    }

    const passwordHash = await hashPassword(password);
    return transaction(() => {
      adminRepo.setAdminPassword(existing.id, passwordHash);
      const sessionsRevoked = adminRepo.revokeSessionsForAdmin(existing.id);
      adminRepo.insertAudit({
        adminId: null,
        action: "owner_recovered",
        targetType: "admin",
        targetId: String(existing.id),
        detail: {
          email: normalized,
          role: "owner",
          method: "cli",
          recovery: true,
          sessionsRevoked,
        },
      });
      recordSecurityEvent({
        admin: existing,
        event: "password_reset",
        method: "system",
        result: "success",
        reason: "owner_recovery",
        detail: { sessionsRevoked, recovery: true },
      });
      return {
        id: existing.id,
        email: normalized,
        role: "owner",
        created: false,
        recovered: true,
        sessionsRevoked,
      };
    });
  }

  if (adminRepo.countOwnerAccounts() > 0 && !recovery) {
    throw new AppError("owner_exists", {
      status: 409,
      message:
        "An Owner already exists. Normal bootstrap refuses to create another Owner; use the explicit recovery procedure if this is intentional.",
    });
  }

  const passwordHash = await hashPassword(password);
  let id;
  try {
    id = transaction(() => {
      // Re-check inside the write transaction so two concurrent bootstraps
      // cannot both create an Owner.
      if (!recovery && adminRepo.countOwnerAccounts() > 0) {
        throw new AppError("owner_exists", {
          status: 409,
          message:
            "An Owner already exists. Normal bootstrap refuses to create another Owner; use the explicit recovery procedure if this is intentional.",
        });
      }
      if (adminRepo.findAdminByEmail(normalized)) {
        throw new AppError("owner_exists", {
          status: 409,
          message: "An administrator with this address already exists.",
        });
      }
      const newId = adminRepo.insertAdminByEmail({
        email: normalized,
        username: rawUsername || null,
        displayName:
          typeof displayName === "string" ? displayName.trim().slice(0, 80) || "Owner" : "Owner",
        role: "owner",
        passwordHash,
      });
      adminRepo.insertAudit({
        adminId: null,
        action: "owner_bootstrapped",
        targetType: "admin",
        targetId: String(newId),
        detail: {
          email: normalized,
          role: "owner",
          method: "cli",
          recovery: Boolean(recovery),
        },
      });
      return newId;
    });
  } catch (error) {
    if (error instanceof AppError) throw error;
    if (typeof error?.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT")) {
      throw new AppError("owner_exists", {
        status: 409,
        message: "An administrator with this address already exists.",
      });
    }
    throw error;
  }

  return {
    id,
    email: normalized,
    role: "owner",
    created: true,
    recovered: false,
    sessionsRevoked: 0,
  };
}
