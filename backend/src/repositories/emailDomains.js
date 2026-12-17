import { getDb } from "../database/index.js";

/**
 * Data access for the email domain allowlist.
 *
 * Every lookup is parameterised and compares `domain` with COLLATE NOCASE so
 * uniqueness and matching are case-insensitive even if a row was inserted by
 * another path. The database unique index is the final guard against races.
 */

const COLUMNS = "id, domain, created_at, updated_at, created_by_admin_id, updated_by_admin_id";

export function listAllowedDomains() {
  return getDb()
    .prepare(
      `SELECT ${COLUMNS}
         FROM email_domain_allowlist
        ORDER BY domain COLLATE NOCASE ASC`
    )
    .all();
}

export function findAllowedDomain(domain) {
  return getDb()
    .prepare(
      `SELECT ${COLUMNS}
         FROM email_domain_allowlist
        WHERE domain = ? COLLATE NOCASE`
    )
    .get(domain);
}

export function findAllowedDomainById(id) {
  return getDb()
    .prepare(`SELECT ${COLUMNS} FROM email_domain_allowlist WHERE id = ?`)
    .get(id);
}

export function isAllowedDomain(domain) {
  return Boolean(
    getDb()
      .prepare(
        `SELECT 1 AS ok
           FROM email_domain_allowlist
          WHERE domain = ? COLLATE NOCASE
          LIMIT 1`
      )
      .get(domain)
  );
}

export function insertAllowedDomain({ domain, adminId = null }) {
  const info = getDb()
    .prepare(
      `INSERT INTO email_domain_allowlist
         (domain, created_by_admin_id, updated_by_admin_id)
       VALUES (?, ?, ?)`
    )
    .run(domain, adminId, adminId);
  return Number(info.lastInsertRowid);
}

export function deleteAllowedDomain(domain) {
  return getDb()
    .prepare(
      `DELETE FROM email_domain_allowlist
        WHERE domain = ? COLLATE NOCASE`
    )
    .run(domain).changes;
}
