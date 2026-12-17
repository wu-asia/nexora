import { getDb } from "../database/index.js";
import { escapeLike } from "../utils/validation.js";

/**
 * Data access for feedback tickets.
 *
 * Two hard rules live in this file:
 *
 *  1. Every statement is prepared with bound parameters — no string
 *     concatenation of user input, ever.
 *  2. The visitor-facing reads (findPublicByReference, listPublicReplies)
 *     filter `visibility = 'public'`. Internal notes only appear in
 *     findAdminDetail, which is reachable only through the admin API.
 */

// Columns safe to return in a list view. The description is truncated so a
// single list response stays small; the full text comes with the detail call.
const LIST_COLUMNS = `
  f.id, f.reference, f.type, f.title, f.status,
  substr(f.description, 1, 180) AS description_preview,
  length(f.description)         AS description_length,
  f.submitter_name, f.contact_email, f.is_anonymous, f.user_id,
  u.display_name AS user_display_name,
  f.admin_unread, f.created_at, f.updated_at
`;

const DETAIL_COLUMNS = `
  f.id, f.reference, f.type, f.title, f.description, f.status,
  f.submitter_name, f.contact_email, f.is_anonymous, f.user_id,
  u.display_name AS user_display_name,
  f.admin_unread, f.visit_count, f.created_at, f.updated_at, f.closed_at,
  f.token_issued_at
`;

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export function insertFeedback(ticket) {
  const info = getDb()
    .prepare(
      `INSERT INTO feedback
         (reference, type, title, description, status,
          submitter_name, contact_email, is_anonymous,
          access_token_hash, ip_hash, user_agent, user_id, claimed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      ticket.reference,
      ticket.type,
      ticket.title,
      ticket.description,
      ticket.status,
      ticket.submitterName,
      ticket.contactEmail,
      ticket.isAnonymous ? 1 : 0,
      ticket.accessTokenHash,
      ticket.ipHash,
      ticket.userAgent,
      ticket.userId ?? null,
      ticket.claimedAt ?? null
    );
  return Number(info.lastInsertRowid);
}

export function referenceExists(reference) {
  return Boolean(
    getDb().prepare("SELECT 1 FROM feedback WHERE reference = ?").get(reference)
  );
}

export function updateStatus({ id, status, closedAt = null }) {
  return getDb()
    .prepare(
      `UPDATE feedback
          SET status = ?, closed_at = ?, updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(status, closedAt, id).changes;
}

export function setAdminUnread(id, unread) {
  getDb()
    .prepare("UPDATE feedback SET admin_unread = ? WHERE id = ?")
    .run(unread ? 1 : 0, id);
}

export function incrementVisit(id) {
  getDb()
    .prepare(
      `UPDATE feedback
          SET visit_count = visit_count + 1
        WHERE id = ?`
    )
    .run(id);
}

export function rotateAccessToken({ id, accessTokenHash }) {
  return getDb()
    .prepare(
      `UPDATE feedback
          SET access_token_hash = ?, token_issued_at = datetime('now'),
              updated_at = datetime('now')
        WHERE id = ?`
    )
    .run(accessTokenHash, id).changes;
}

// ---------------------------------------------------------------------------
// Reads — admin
// ---------------------------------------------------------------------------

/**
 * Paginated, filtered list for the admin dashboard.
 * Every filter is optional; unknown values are ignored by the caller, so the
 * SQL only ever receives values that passed the service-layer whitelist.
 */
export function listForAdmin({
  status = null,
  type = null,
  search = null,
  from = null,
  to = null,
  sort = "updated_desc",
  limit = 20,
  offset = 0,
} = {}) {
  const database = getDb();
  const where = [];
  const params = [];

  if (from) {
    where.push("f.created_at >= ?");
    params.push(from);
  }
  if (to) {
    where.push("f.created_at <= ?");
    params.push(to);
  }

  if (status) {
    where.push("f.status = ?");
    params.push(status);
  }
  if (type) {
    where.push("f.type = ?");
    params.push(type);
  }
  if (search) {
    // One bound parameter reused for both columns; wildcards escaped so the
    // term is matched literally.  name/email are included so the admin can
    // find a ticket by the person who filed it.
    where.push(
      `(f.title LIKE ? ESCAPE '\\' OR f.description LIKE ? ESCAPE '\\'
        OR f.reference LIKE ? ESCAPE '\\' OR f.submitter_name LIKE ? ESCAPE '\\'
        OR f.contact_email LIKE ? ESCAPE '\\')`
    );
    const like = `%${escapeLike(search)}%`;
    params.push(like, like, like, like, like);
  }

  const orderBy =
    {
      updated_desc: "f.updated_at DESC, f.id DESC",
      created_desc: "f.created_at DESC, f.id DESC",
      created_asc: "f.created_at ASC, f.id ASC",
      unread_first: "f.admin_unread DESC, f.updated_at DESC, f.id DESC",
    }[sort] || "f.updated_at DESC, f.id DESC";

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  const total = database
    .prepare(`SELECT COUNT(*) AS n FROM feedback f ${whereSql}`)
    .get(...params).n;

  const unread = database
    .prepare(
      `SELECT COUNT(*) AS n FROM feedback f ${whereSql ? `${whereSql} AND` : "WHERE"} f.admin_unread = 1`
    )
    .get(...params).n;

  const rows = database
    .prepare(
      `SELECT ${LIST_COLUMNS}
         FROM feedback f
         LEFT JOIN users u ON u.id = f.user_id
         ${whereSql}
        ORDER BY ${orderBy}
        LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);

  return { total, unread, rows };
}

// ---------------------------------------------------------------------------
// Reads — registered user (ownership enforced in SQL: user_id = ?)
// ---------------------------------------------------------------------------

const USER_DETAIL_COLUMNS = `
  f.id, f.reference, f.type, f.title, f.description, f.status,
  f.submitter_name, f.contact_email, f.is_anonymous,
  f.visit_count, f.created_at, f.updated_at, f.closed_at,
  f.token_issued_at, f.user_id, f.claimed_at
`;

function clampLimit(limit, fallback = 20, max = 50) {
  const value = Number.parseInt(limit, 10);
  if (!Number.isFinite(value) || value < 1) return fallback;
  return Math.min(value, max);
}

function clampOffset(offset) {
  const value = Number.parseInt(offset, 10);
  return Number.isFinite(value) && value > 0 ? value : 0;
}

/** Paginated tickets owned by one user. The user_id predicate is mandatory. */
export function listForUser(userId, { status = null, limit = 20, offset = 0 } = {}) {
  const database = getDb();
  const safeLimit = clampLimit(limit);
  const safeOffset = clampOffset(offset);
  const where = ["f.user_id = ?"];
  const params = [userId];
  if (status) {
    where.push("f.status = ?");
    params.push(status);
  }
  const whereSql = `WHERE ${where.join(" AND ")}`;
  const total = database
    .prepare(`SELECT COUNT(*) AS n FROM feedback f ${whereSql}`)
    .get(...params).n;
  const rows = database
    .prepare(
      `SELECT f.id, f.reference, f.type, f.title, f.status,
              substr(f.description, 1, 180) AS description_preview,
              f.created_at, f.updated_at
         FROM feedback f
         ${whereSql}
        ORDER BY f.created_at DESC, f.id DESC
        LIMIT ? OFFSET ?`
    )
    .all(...params, safeLimit, safeOffset);
  return { total, rows };
}

/** One owned ticket by reference; a non-owner gets undefined, never a row. */
export function findForUserByReference(userId, reference) {
  return getDb()
    .prepare(
      `SELECT ${USER_DETAIL_COLUMNS}
         FROM feedback f
        WHERE f.user_id = ? AND f.reference = ?`
    )
    .get(userId, reference);
}

/** One owned ticket by numeric id (also enforced by user_id). */
export function findForUserById(userId, id) {
  return getDb()
    .prepare(
      `SELECT ${USER_DETAIL_COLUMNS}
         FROM feedback f
        WHERE f.user_id = ? AND f.id = ?`
    )
    .get(userId, id);
}

/** Full ticket for the admin view — includes contact details. */
export function findByReference(reference) {
  return getDb()
    .prepare(
      `SELECT ${DETAIL_COLUMNS}
         FROM feedback f
         LEFT JOIN users u ON u.id = f.user_id
        WHERE f.reference = ?`
    )
    .get(reference);
}

export function findById(id) {
  return getDb()
    .prepare(
      `SELECT ${DETAIL_COLUMNS}
         FROM feedback f
         LEFT JOIN users u ON u.id = f.user_id
        WHERE f.id = ?`
    )
    .get(id);
}

/**
 * Counts per status and per type, plus 7-day intake. Used by the dashboard
 * header. One query per grouping keeps it readable.
 */
export function getStats() {
  const database = getDb();

  const byStatus = Object.fromEntries(
    ["new", "open", "waiting", "resolved", "closed"].map((status) => [status, 0])
  );
  for (const row of database
    .prepare("SELECT status, COUNT(*) AS n FROM feedback GROUP BY status")
    .all()) {
    byStatus[row.status] = row.n;
  }

  const byType = Object.fromEntries(
    ["bug", "feature", "question", "other"].map((type) => [type, 0])
  );
  for (const row of database
    .prepare("SELECT type, COUNT(*) AS n FROM feedback GROUP BY type")
    .all()) {
    byType[row.type] = row.n;
  }

  const total = database.prepare("SELECT COUNT(*) AS n FROM feedback").get().n;
  const unread = database
    .prepare("SELECT COUNT(*) AS n FROM feedback WHERE admin_unread = 1")
    .get().n;
  const last7Days = database
    .prepare(
      "SELECT COUNT(*) AS n FROM feedback WHERE created_at >= datetime('now', '-7 days')"
    )
    .get().n;

  return { total, unread, last7Days, byStatus, byType };
}

/**
 * Minimal user view for the console: an address, its ticket count and the
 * most recent submission. Never returns access tokens or verification data.
 */
export function listUsers({ limit = 50, offset = 0, email = null } = {}) {
  const params = email ? [`%${escapeLike(email)}%`] : [];
  const database = getDb();
  const total = database
    .prepare(
      `SELECT COUNT(DISTINCT contact_email) AS n FROM feedback
        WHERE contact_email IS NOT NULL AND contact_email <> ''`
    )
    .get().n;
  const rows = database
    .prepare(
      `SELECT contact_email AS email,
              COUNT(*) AS ticketCount,
              MAX(created_at) AS lastSubmittedAt
         FROM feedback
        WHERE contact_email IS NOT NULL AND contact_email <> ''
          ${email ? "AND contact_email LIKE ? ESCAPE '\\'" : ""}
        GROUP BY contact_email
        ORDER BY lastSubmittedAt DESC
        LIMIT ? OFFSET ?`
    )
    .all(...params, limit, offset);
  return { total, rows };
}

/** Ticket history for one address, newest first. */
export function listTicketsForEmail(email, limit = 50) {
  return getDb()
    .prepare(
      `SELECT reference, type, title, status, created_at, updated_at
         FROM feedback
        WHERE contact_email = ?
        ORDER BY created_at DESC LIMIT ?`
    )
    .all(email, limit);
}

/** Status history for a ticket, oldest first. */
export function listStatusEvents(feedbackId) {
  return getDb()
    .prepare(
      `SELECT e.id, e.from_status, e.to_status, e.actor_kind, e.note,
              e.created_at, a.username AS admin_username
         FROM feedback_events e
         LEFT JOIN administrators a ON a.id = e.admin_id
        WHERE e.feedback_id = ?
        ORDER BY e.id ASC`
    )
    .all(feedbackId);
}

// ---------------------------------------------------------------------------
// Reads — visitor
// ---------------------------------------------------------------------------

/**
 * Visitor lookup. Requires the reference *and* the token hash to line up.
 * A wrong reference and a wrong token produce the same empty result, so the
 * endpoint cannot be used to discover which references exist.
 */
export function findForVisitor(reference, accessTokenHash) {
  return getDb()
    .prepare(
      `SELECT f.id, f.reference, f.type, f.title, f.description, f.status,
              f.submitter_name, f.is_anonymous, f.created_at, f.updated_at,
              f.closed_at
         FROM feedback f
        WHERE f.reference = ?
          AND f.access_token_hash = ?`
    )
    .get(reference, accessTokenHash);
}

/**
 * Thread visible to the visitor: visitor messages and admin public replies.
 * Internal notes are excluded in SQL, not filtered in JavaScript, so they
 * cannot leak through a later refactor of the response mapping.
 */
export function listPublicReplies(feedbackId) {
  return getDb()
    .prepare(
      `SELECT r.id, r.author_kind, r.visibility, r.body, r.created_at,
              CASE WHEN r.author_kind = 'admin' THEN COALESCE(a.display_name, 'Nexora Support')
                   WHEN r.author_kind = 'visitor' THEN 'You'
                   ELSE 'System' END AS author_name
         FROM feedback_replies r
         LEFT JOIN administrators a ON a.id = r.admin_id
        WHERE r.feedback_id = ?
          AND r.visibility = 'public'
        ORDER BY r.id ASC`
    )
    .all(feedbackId);
}

/** Internal notes only — never reachable from a visitor route. */
export function listInternalNotes(feedbackId) {
  return getDb()
    .prepare(
      `SELECT r.id, r.author_kind, r.visibility, r.body, r.created_at,
              COALESCE(a.display_name, a.username, 'Admin') AS author_name
         FROM feedback_replies r
         LEFT JOIN administrators a ON a.id = r.admin_id
        WHERE r.feedback_id = ?
          AND r.visibility = 'internal'
        ORDER BY r.id ASC`
    )
    .all(feedbackId);
}

/** Public thread for the admin detail view, with the author's name. */
export function listAllReplies(feedbackId) {
  return getDb()
    .prepare(
      `SELECT r.id, r.author_kind, r.visibility, r.body, r.created_at,
              r.admin_id,
              CASE WHEN r.author_kind = 'admin' THEN COALESCE(a.display_name, a.username, 'Admin')
                   WHEN r.author_kind = 'visitor' THEN COALESCE(f.submitter_name, 'Visitor')
                   ELSE 'System' END AS author_name
         FROM feedback_replies r
         LEFT JOIN administrators a ON a.id = r.admin_id
         LEFT JOIN feedback f ON f.id = r.feedback_id
        WHERE r.feedback_id = ?
        ORDER BY r.id ASC`
    )
    .all(feedbackId);
}
