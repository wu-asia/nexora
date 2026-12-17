/**
 * Data access for secure administrator impersonation sessions.
 *
 * This is a dedicated session domain: it never reads, writes or mutates
 * admin_sessions. Only token/CSRF digests and non-secret metadata are stored.
 * The partial unique index from migration 011 enforces one active session per
 * Owner even under a race between two concurrent start requests.
 */

import { getDb, transaction } from "../database/index.js";

const COLUMNS = `
  id, owner_admin_id, target_admin_id, owner_session_id, token_hash,
  csrf_hash, reason, read_only, started_at, expires_at, ended_at,
  end_reason, voluntary_end, ended_by_admin_id, ip_hash, user_agent,
  owner_snapshot, target_snapshot
`;

function parse(raw) {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

export function publicImpersonation(row) {
  if (!row) return null;
  return {
    id: row.id,
    ownerAdminId: row.owner_admin_id,
    targetAdminId: row.target_admin_id,
    owner: parse(row.owner_snapshot),
    target: parse(row.target_snapshot),
    reason: row.reason,
    readOnly: row.read_only === 1,
    startedAt: row.started_at,
    expiresAt: row.expires_at,
    endedAt: row.ended_at ?? null,
    endReason: row.end_reason ?? null,
    voluntaryEnd: row.voluntary_end === 1,
    status: row.ended_at
      ? "ended"
      : row.expires_at <= new Date().toISOString().slice(0, 19).replace("T", " ")
        ? "expired"
        : "active",
  };
}

export function findById(id) {
  if (!Number.isInteger(id) || id <= 0) return null;
  return getDb().prepare(`SELECT ${COLUMNS} FROM admin_impersonations WHERE id = ?`).get(id) ?? null;
}

export function findActiveByOwner(ownerAdminId) {
  return (
    getDb()
      .prepare(
        `SELECT ${COLUMNS}
           FROM admin_impersonations
          WHERE owner_admin_id = ? AND ended_at IS NULL
          ORDER BY id DESC LIMIT 1`
      )
      .get(ownerAdminId) ?? null
  );
}

/**
 * Active (not ended) impersonation that has not reached its expiry deadline.
 * Used for gates that must not be blocked forever by a stale row that simply
 * has not been lazily finalised yet.
 */
export function findLiveByOwner(ownerAdminId) {
  return (
    getDb()
      .prepare(
        `SELECT ${COLUMNS}
           FROM admin_impersonations
          WHERE owner_admin_id = ?
            AND ended_at IS NULL
            AND expires_at > datetime('now')
          ORDER BY id DESC LIMIT 1`
      )
      .get(ownerAdminId) ?? null
  );
}

/** Cookie token is a high-entropy random value; only its SHA-256 digest is stored. */
export function findActiveByTokenHash(tokenHash) {
  if (typeof tokenHash !== "string" || !/^[a-f0-9]{64}$/i.test(tokenHash)) return null;
  return (
    getDb()
      .prepare(
        `SELECT ${COLUMNS}
           FROM admin_impersonations
          WHERE token_hash = ? AND ended_at IS NULL`
      )
      .get(tokenHash.toLowerCase()) ?? null
  );
}

/**
 * Creates a new impersonation session. Returns null when the Owner already
 * has an active one (unique-index race), letting the caller map that to 409.
 */
export function createImpersonation({
  ownerAdminId,
  targetAdminId,
  ownerSessionId,
  tokenHash,
  csrfHash,
  reason,
  readOnly,
  expiresAt,
  ipHash,
  userAgent,
  ownerSnapshot,
  targetSnapshot,
}) {
  try {
    const info = getDb()
      .prepare(
        `INSERT INTO admin_impersonations
           (owner_admin_id, target_admin_id, owner_session_id, token_hash,
            csrf_hash, reason, read_only, expires_at, ip_hash, user_agent,
            owner_snapshot, target_snapshot)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ownerAdminId,
        targetAdminId,
        ownerSessionId,
        tokenHash,
        csrfHash,
        reason,
        readOnly ? 1 : 0,
        expiresAt,
        ipHash || null,
        userAgent || null,
        JSON.stringify(ownerSnapshot),
        JSON.stringify(targetSnapshot)
      );
    return findById(Number(info.lastInsertRowid));
  } catch (error) {
    if (typeof error?.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT")) {
      return null;
    }
    throw error;
  }
}

/**
 * Ends an impersonation exactly once. `expectedEndReason` allows the caller to
 * distinguish a manual stop from an automatic invalidation for the audit trail.
 */
export function endImpersonation({ id, endReason, voluntary, endedByAdminId }) {
  return transaction(() => {
    const row = findById(id);
    if (!row || row.ended_at) return { changed: false, row };
    const changed = getDb()
      .prepare(
        `UPDATE admin_impersonations
            SET ended_at = datetime('now'),
                end_reason = ?,
                voluntary_end = ?,
                ended_by_admin_id = ?
          WHERE id = ? AND ended_at IS NULL`
      )
      .run(endReason, voluntary ? 1 : 0, endedByAdminId ?? null, id).changes;
    return { changed: changed > 0, row: findById(id) };
  });
}

/** Owner-visible history with stable ordering and bounded pagination. */
export function listImpersonations({ ownerAdminId = null, targetAdminId = null, limit = 50, offset = 0 } = {}) {
  const where = [];
  const params = [];
  if (ownerAdminId !== null && ownerAdminId !== undefined) {
    where.push("owner_admin_id = ?");
    params.push(ownerAdminId);
  }
  if (targetAdminId !== null && targetAdminId !== undefined) {
    where.push("target_admin_id = ?");
    params.push(targetAdminId);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const rows = getDb()
    .prepare(
      `SELECT ${COLUMNS}
         FROM admin_impersonations
        ${clause}
        ORDER BY started_at DESC, id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);
  return rows.map(publicImpersonation);
}

export function countImpersonations({ ownerAdminId = null, targetAdminId = null } = {}) {
  const where = [];
  const params = [];
  if (ownerAdminId !== null && ownerAdminId !== undefined) {
    where.push("owner_admin_id = ?");
    params.push(ownerAdminId);
  }
  if (targetAdminId !== null && targetAdminId !== undefined) {
    where.push("target_admin_id = ?");
    params.push(targetAdminId);
  }
  const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
  return getDb()
    .prepare(`SELECT COUNT(*) AS n FROM admin_impersonations ${clause}`)
    .get(...params).n;
}
