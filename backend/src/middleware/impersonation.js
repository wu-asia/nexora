/**
 * Applies an impersonation session on top of a validated Owner session.
 *
 * Must run AFTER requireAdminSession (Owner identity established) and before
 * the permission/CSRF guards. It replaces the request identity with the target
 * Admin for permission evaluation while preserving the real Owner in
 * `req.actor` for auditing and in `req.ownerAdmin` for lifecycle checks.
 *
 * Owner-only guards still work: the target is always an ordinary Admin, so
 * `requireOwner` denies every privileged route during impersonation.
 */

import { AppError } from "../utils/errors.js";
import { config } from "../config/index.js";
import { parseCookies } from "./adminSession.js";
import { resolveImpersonation } from "../services/adminImpersonation.js";

/**
 * Resolves the optional impersonation cookie. When absent, the request stays a
 * normal Owner (or Admin) console request. When present but invalid, the
 * service ends it and throws a 401 that clears the cookie centrally.
 */
export function applyImpersonation(req, _res, next) {
  const token = parseCookies(req.get("cookie") || "")[config.adminImpersonationCookieName];
  if (!token) return next();
  try {
    const resolved = resolveImpersonation(token, {
      ownerSessionId: req.adminSession?.session_id ?? null,
    });
    if (!resolved) return next();

    // Keep the authenticated principal for audit attribution; the effective
    // identity becomes the target for permission evaluation.
    req.actor = req.admin;
    req.ownerAdmin = req.admin;
    req.impersonation = resolved.context;
    req.impersonationTarget = resolved.target;
    req.impersonationCsrfHash = resolved.csrfHash;
    req.impersonationSessionId = resolved.tokenHash;

    req.admin = {
      id: resolved.target.id,
      email: resolved.target.email,
      displayName: resolved.target.display_name,
      role: resolved.target.role,
      mustChangePassword: false,
      auth: "impersonation",
    };
    // The Owner's real session stays authoritative for liveness/CSRF origin;
    // use the impersonation's CSRF digest for write verification.
    req.adminSession = {
      ...(req.adminSession || {}),
      csrf_hash: resolved.csrfHash,
      session_id: req.adminSession?.session_id ?? null,
    };
    return next();
  } catch (error) {
    return next(error);
  }
}

/**
 * Read-only impersonations cannot perform ANY state-changing request, with
 * one exception: ending the impersonation itself. Ending only terminates this
 * session and never touches target data, so the Owner must always be able to
 * leave a read-only impersonation immediately instead of waiting for expiry.
 */
export function requireImpersonationWritable(req, _res, next) {
  const isEndRequest =
    req.method === "POST" &&
    (req.path === "/impersonation/end" || req.path === "/impersonation/end/");
  if (
    req.impersonation?.readOnly &&
    !isEndRequest &&
    !["GET", "HEAD", "OPTIONS"].includes(req.method)
  ) {
    return next(
      new AppError("impersonation_read_only", {
        status: 403,
        message: "This impersonation session is read-only.",
      })
    );
  }
  return next();
}

/** Requires that the request is currently inside an impersonation. */
export function requireImpersonation(req, _res, next) {
  if (!req.impersonation) {
    return next(
      new AppError("impersonation_not_active", {
        status: 409,
        message: "No impersonation session is active.",
      })
    );
  }
  return next();
}
