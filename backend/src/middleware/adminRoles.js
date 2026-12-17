import { forbiddenError } from "../utils/errors.js";
import { hasPermission } from "../services/adminPermissions.js";

/** Requires an authenticated console principal (real admin session only). */
export function requireAdmin(req, _res, next) {
  if (!req.admin) return next(forbiddenError());
  return next();
}

/** Owner-only mutations: whitelist, policy, audit. */
export function requireOwner(req, _res, next) {
  // An impersonation is always an ordinary Admin workspace. Even if a target's
  // role were changed mid-session, no Owner-only action may run through it.
  if (req.impersonation || req.admin?.auth === "impersonation") {
    return next(forbiddenError("Owner-only actions are not available during impersonation."));
  }
  if (req.admin?.role !== "owner") {
    return next(forbiddenError("Only an owner can perform this action."));
  }
  return next();
}

/**
 * Uniform server-side capability guard. The key is a fixed string chosen by
 * the route — never taken from the request. The real admin id comes from the
 * validated session, and the live database row decides whether the account is
 * active and has the grant. Denials are always 403 `forbidden`.
 */
export function requirePermission(key) {
  return (req, _res, next) => {
    if (!req.admin?.id || !hasPermission(req.admin.id, key)) {
      return next(forbiddenError("This account is not allowed to perform that action."));
    }
    return next();
  };
}
