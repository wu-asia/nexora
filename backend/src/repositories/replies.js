import { getDb } from "../database/index.js";

/**
 * Data access for thread entries (feedback_replies) and status history
 * (feedback_events). Kept separate from repositories/feedback.js so the
 * visibility rule for internal notes is enforced in exactly one place.
 */

/**
 * Appends a message to a ticket thread.
 *
 * @param {object} entry
 * @param {number} entry.feedbackId
 * @param {"visitor"|"admin"|"system"} entry.authorKind
 * @param {number|null} [entry.adminId]        required when visibility=internal
 * @param {"public"|"internal"} entry.visibility
 * @param {string} entry.body
 */
export function insertReply({
  feedbackId,
  authorKind,
  adminId = null,
  visibility = "public",
  body,
}) {
  const info = getDb()
    .prepare(
      `INSERT INTO feedback_replies
         (feedback_id, author_kind, admin_id, visibility, body)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(feedbackId, authorKind, adminId, visibility, body);
  return Number(info.lastInsertRowid);
}

export function insertStatusEvent({
  feedbackId,
  fromStatus,
  toStatus,
  actorKind,
  adminId = null,
  note = null,
}) {
  const info = getDb()
    .prepare(
      `INSERT INTO feedback_events
         (feedback_id, from_status, to_status, actor_kind, admin_id, note)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(feedbackId, fromStatus, toStatus, actorKind, adminId, note);
  return Number(info.lastInsertRowid);
}

export function countPublicReplies(feedbackId) {
  return getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM feedback_replies
        WHERE feedback_id = ? AND author_kind = 'admin' AND visibility = 'public'`
    )
    .get(feedbackId).n;
}

/** Most recent public admin reply — used for "updated at" in the list view. */
export function lastAdminReplyAt(feedbackId) {
  return getDb()
    .prepare(
      `SELECT created_at FROM feedback_replies
        WHERE feedback_id = ? AND author_kind = 'admin' AND visibility = 'public'
        ORDER BY id DESC LIMIT 1`
    )
    .get(feedbackId)?.created_at ?? null;
}
