/**
 * Data access for the fine-grained administrator permission catalogue and
 * per-Admin grants.
 *
 * The catalogue is defined by migration 009. The constants below are the
 * server-side mirror used to seed defaults and to keep tests independent of
 * a particular database file; the database table remains authoritative for
 * validation and for human-readable descriptions.
 */

import { getDb, transaction } from "../database/index.js";

/** Narrow baseline: the capabilities an ordinary Admin already had in Phase 2. */
export const DEFAULT_ADMIN_PERMISSION_KEYS = Object.freeze([
  "dashboard.view",
  "tickets.view",
  "tickets.reply",
  "tickets.note",
  "tickets.close",
  "users.view",
  "mail.view",
  "email_domains.view",
]);

/** Stable vocabulary used by middleware, services, tests and the console UI. */
export const PERMISSION_DEFINITIONS = Object.freeze([
  { key: "dashboard.view", group: "overview", ownerOnly: false },
  { key: "tickets.view", group: "tickets", ownerOnly: false },
  { key: "tickets.reply", group: "tickets", ownerOnly: false },
  { key: "tickets.note", group: "tickets", ownerOnly: false },
  { key: "tickets.close", group: "tickets", ownerOnly: false },
  { key: "tickets.manage", group: "tickets", ownerOnly: false },
  { key: "users.view", group: "users", ownerOnly: false },
  { key: "mail.view", group: "mail", ownerOnly: false },
  { key: "mail.manage", group: "mail", ownerOnly: true },
  { key: "email_domains.view", group: "email_domains", ownerOnly: false },
  { key: "email_domains.manage", group: "email_domains", ownerOnly: true },
  { key: "admins.view", group: "admins", ownerOnly: false },
  { key: "admins.manage", group: "admins", ownerOnly: true },
  { key: "admins.sessions.revoke", group: "admins", ownerOnly: true },
  { key: "admins.impersonate", group: "admins", ownerOnly: true },
  { key: "audit.view", group: "audit", ownerOnly: false },
  { key: "audit.export", group: "audit", ownerOnly: true },
  // AI module (migration 012): all reserved for the owner role. Ordinary
  // Admin defaults and grants remain unchanged.
  { key: "ai.providers.manage", group: "ai", ownerOnly: true },
  { key: "ai.models.manage", group: "ai", ownerOnly: true },
  { key: "ai.settings.manage", group: "ai", ownerOnly: true },
  { key: "ai.logs.view", group: "ai", ownerOnly: true },
  { key: "ai.usage.view", group: "ai", ownerOnly: true },
  // Support knowledge base, prompt and quota ledger (migration 018). Still
  // reserved for the owner role: ordinary Admins receive no new grants.
  { key: "ai.knowledge.view", group: "ai", ownerOnly: true },
  { key: "ai.knowledge.manage", group: "ai", ownerOnly: true },
  { key: "ai.prompt.manage", group: "ai", ownerOnly: true },
  { key: "ai.quota.view", group: "ai", ownerOnly: true },
  { key: "ai.quota.manage", group: "ai", ownerOnly: true },
  { key: "ai.quota.waive", group: "ai", ownerOnly: true },
]);

export const ALL_PERMISSION_KEYS = Object.freeze(
  PERMISSION_DEFINITIONS.map((definition) => definition.key)
);

export function listDefinitions() {
  return getDb()
    .prepare(
      `SELECT key, group_name AS "group", description, owner_only AS ownerOnly
         FROM admin_permissions
        ORDER BY group_name ASC, key ASC`
    )
    .all()
    .map((row) => ({ ...row, ownerOnly: row.ownerOnly === 1 }));
}

export function findDefinition(key) {
  const row = getDb()
    .prepare(
      `SELECT key, group_name AS "group", description, owner_only AS ownerOnly
         FROM admin_permissions
        WHERE key = ?`
    )
    .get(key);
  return row ? { ...row, ownerOnly: row.ownerOnly === 1 } : null;
}

/** Explicitly stored grants, sorted for stable responses and diffs. */
export function listGrants(adminId) {
  return getDb()
    .prepare(
      `SELECT permission_key
         FROM admin_permission_grants
        WHERE admin_id = ?
        ORDER BY permission_key ASC`
    )
    .all(adminId)
    .map((row) => row.permission_key);
}

export function hasGrant(adminId, key) {
  return Boolean(
    getDb()
      .prepare(
        `SELECT 1 AS present
           FROM admin_permission_grants
          WHERE admin_id = ? AND permission_key = ?`
      )
      .get(adminId, key)
  );
}

/** Idempotent baseline seeding for a newly inserted ordinary Admin. */
export function grantDefaults(adminId) {
  const insert = getDb().prepare(
    `INSERT OR IGNORE INTO admin_permission_grants
       (admin_id, permission_key, granted_by_admin_id)
     VALUES (?, ?, NULL)`
  );
  for (const key of DEFAULT_ADMIN_PERMISSION_KEYS) insert.run(adminId, key);
}

/**
 * Atomically replaces an Admin's explicit grants with `keys`.
 * Owner-only keys are ignored here as a second line of defence; the service
 * rejects them with a clear error before this point.
 */
export function replaceGrants({ adminId, keys, grantedByAdminId = null }) {
  return transaction(() => {
    const before = listGrants(adminId);
    const desired = [...new Set(keys)].sort();
    getDb()
      .prepare("DELETE FROM admin_permission_grants WHERE admin_id = ?")
      .run(adminId);
    const insert = getDb().prepare(
      `INSERT OR IGNORE INTO admin_permission_grants
         (admin_id, permission_key, granted_by_admin_id)
       SELECT ?, p.key, ?
         FROM admin_permissions AS p
        WHERE p.key = ? AND p.owner_only = 0`
    );
    const stored = [];
    for (const key of desired) {
      if (insert.run(adminId, grantedByAdminId, key).changes === 1) stored.push(key);
    }
    const after = listGrants(adminId);
    const beforeSet = new Set(before);
    const afterSet = new Set(after);
    return {
      before,
      after,
      granted: after.filter((key) => !beforeSet.has(key)),
      revoked: before.filter((key) => !afterSet.has(key)),
    };
  });
}
