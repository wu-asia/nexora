import { forbiddenError } from "../utils/errors.js";

/** Requires an authenticated console principal (session or break-glass token). */
export function requireAdmin(req, _res, next) {
  if (!req.admin) return next(forbiddenError());
  return next();
}

/** Owner-only mutations: whitelist, policy, audit. */
export function requireOwner(req, _res, next) {
  if (req.admin?.role !== "owner") {
    return next(forbiddenError("Only an owner can perform this action."));
  }
  return next();
}
