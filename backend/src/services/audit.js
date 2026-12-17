import * as adminRepo from "../repositories/admins.js";
import { hashIp } from "../utils/token.js";
import { identitySnapshot } from "../utils/auditIdentity.js";

/**
 * Appends an audit entry. Only small, non-secret metadata is accepted:
 * callers must never pass codes, tokens or provider text here.
 *
 * During an impersonation the REAL actor is the Owner: `req.admin` holds the
 * impersonation identity (the target Admin) for permission evaluation, while
 * `req.actor` retains the authenticated Owner. Both identities are written so
 * an impersonated action can never be attributed to the target as a real
 * sign-in of that account.
 */
export function audit(
  req,
  action,
  {
    targetType = null,
    targetId = null,
    detail = null,
    outcome = "success",
    actorSnapshot,
    targetSnapshot,
  } = {}
) {
  const realActor = req.actor || req.admin || null;
  const imp = req.impersonation || null;
  const enriched =
    imp && detail && typeof detail === "object"
      ? { ...detail, impersonated: true, impersonationId: imp.id }
      : detail;

  adminRepo.insertAudit({
    adminId: realActor?.id ?? null,
    action,
    targetType,
    targetId: targetId === null || targetId === undefined ? null : String(targetId),
    detail: enriched,
    ipHash: hashIp(req.ip),
    outcome,
    // Snapshot the real actor explicitly; never let the impersonation identity
    // leak into the actor column through the auto-derived snapshot.
    actorSnapshot:
      actorSnapshot === undefined
        ? identitySnapshot(realActor) ?? undefined
        : actorSnapshot,
    targetSnapshot,
    impersonationId: imp?.id ?? null,
    effectiveAdminId: imp ? imp.targetAdminId : null,
    effectiveAdminSnapshot: imp ? imp.target : undefined,
    sessionId: req.impersonationSessionId ?? req.adminSession?.session_id ?? null,
  });
}
