import * as adminRepo from "../repositories/admins.js";
import { hashIp } from "../utils/token.js";

/**
 * Appends an audit entry. Only small, non-secret metadata is accepted:
 * callers must never pass codes, tokens or provider text here.
 */
export function audit(req, action, { targetType = null, targetId = null, detail = null } = {}) {
  adminRepo.insertAudit({
    adminId: req.admin?.id ?? null,
    action,
    targetType,
    targetId: targetId === null || targetId === undefined ? null : String(targetId),
    detail: detail ?? null,
    ipHash: hashIp(req.ip),
  });
}
