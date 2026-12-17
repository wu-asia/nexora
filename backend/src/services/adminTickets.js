/**
 * Admin-side ticket use cases.
 *
 * Reuses the existing repositories and status vocabulary. Internal notes and
 * public replies are separate values all the way down to the CHECK constraint
 * in feedback_replies; a note can never be delivered to a visitor.
 */

import { ALLOWED_TRANSITIONS, TICKET_STATUS, VISIBILITY } from "../config/constants.js";
import { transaction } from "../database/index.js";
import * as feedbackRepo from "../repositories/feedback.js";
import * as replyRepo from "../repositories/replies.js";
import { AppError } from "../utils/errors.js";
import { normalizeReference } from "../utils/ticketRef.js";
import { isFeedbackType, isTicketStatus, validateAdminMessage } from "./feedback.js";

const SORTS = new Set(["updated_desc", "created_desc", "created_asc", "unread_first"]);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function clampInt(value, { min, max, fallback }) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

export function normalizeListQuery(query = {}) {
  const status = isTicketStatus(query.status) ? query.status : null;
  const type = isFeedbackType(query.type) ? query.type : null;
  const sort = SORTS.has(query.sort) ? query.sort : "updated_desc";
  const search = typeof query.search === "string" ? query.search.trim().slice(0, 120) : "";
  const from = DATE_RE.test(query.from || "") ? `${query.from} 00:00:00` : null;
  const to = DATE_RE.test(query.to || "") ? `${query.to} 23:59:59` : null;
  return {
    status,
    type,
    sort,
    search: search || null,
    from,
    to,
    limit: clampInt(query.limit, { min: 1, max: 100, fallback: 20 }),
    offset: clampInt(query.offset, { min: 0, max: 1_000_000, fallback: 0 }),
  };
}

function toListItem(row) {
  return {
    ...row,
    isAnonymous: row.is_anonymous === 1,
    adminUnread: row.admin_unread === 1,
    userId: row.user_id ?? null,
    isRegisteredUser: row.user_id != null,
    userDisplayName: row.user_display_name ?? null,
  };
}

export function listTickets(query) {
  const filters = normalizeListQuery(query);
  const result = feedbackRepo.listForAdmin(filters);
  return {
    total: result.total,
    unread: result.unread,
    limit: filters.limit,
    offset: filters.offset,
    tickets: result.rows.map(toListItem),
  };
}

function findTicket(reference) {
  const normalized = normalizeReference(reference);
  const ticket = normalized ? feedbackRepo.findByReference(normalized) : null;
  if (!ticket) {
    throw new AppError("not_found", {
      status: 404,
      message: "No ticket with that reference was found.",
    });
  }
  return ticket;
}

function toDetail(ticket, thread, events) {
  return {
    reference: ticket.reference,
    type: ticket.type,
    title: ticket.title,
    description: ticket.description,
    status: ticket.status,
    submitterName: ticket.submitter_name,
    contactEmail: ticket.contact_email,
    isAnonymous: ticket.is_anonymous === 1,
    userId: ticket.user_id ?? null,
    isRegisteredUser: ticket.user_id != null,
    userDisplayName: ticket.user_display_name ?? null,
    visitCount: ticket.visit_count,
    createdAt: ticket.created_at,
    updatedAt: ticket.updated_at,
    closedAt: ticket.closed_at,
    thread: thread.map((entry) => ({
      id: entry.id,
      author: entry.author_kind,
      visibility: entry.visibility,
      authorName: entry.author_name,
      body: entry.body,
      createdAt: entry.created_at,
    })),
    history: events.map((event) => ({
      from: event.from_status,
      to: event.to_status,
      actor: event.actor_kind,
      actorName: event.admin_username || null,
      note: event.note,
      at: event.created_at,
    })),
  };
}

export function getTicket(reference) {
  const ticket = findTicket(reference);
  feedbackRepo.setAdminUnread(ticket.id, false);
  return toDetail(
    feedbackRepo.findByReference(ticket.reference),
    feedbackRepo.listAllReplies(ticket.id),
    feedbackRepo.listStatusEvents(ticket.id)
  );
}

/**
 * Appends a public reply or an internal note. Both are validated and stored
 * with an explicit visibility; only 'public' can ever reach a visitor.
 */
export function addTicketMessage({ reference, adminId, body, visibility }) {
  const target = visibility === VISIBILITY.INTERNAL ? VISIBILITY.INTERNAL : VISIBILITY.PUBLIC;
  const validation = validateAdminMessage({ body }, { maxLength: 5000 });
  if (!validation.ok) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "Please correct the highlighted fields.",
      fields: validation.fields,
    });
  }

  return transaction(() => {
    const ticket = findTicket(reference);
    if (ticket.status === TICKET_STATUS.CLOSED && target === VISIBILITY.PUBLIC) {
      throw new AppError("ticket_closed", {
        status: 409,
        message: "Reopen this ticket before replying to the visitor.",
      });
    }

    const replyId = replyRepo.insertReply({
      feedbackId: ticket.id,
      authorKind: "admin",
      adminId,
      visibility: target,
      body: validation.value.body,
    });

    let status = ticket.status;
    if (target === VISIBILITY.PUBLIC && [TICKET_STATUS.NEW, TICKET_STATUS.OPEN].includes(status)) {
      status = ticket.contact_email ? TICKET_STATUS.WAITING : TICKET_STATUS.RESOLVED;
      feedbackRepo.updateStatus({ id: ticket.id, status, closedAt: null });
      replyRepo.insertStatusEvent({
        feedbackId: ticket.id,
        fromStatus: ticket.status,
        toStatus: status,
        actorKind: "admin",
        adminId,
      });
    } else {
      feedbackRepo.setAdminUnread(ticket.id, false);
      // Touch the ticket so a note still affects list ordering.
      getDbTouch(ticket.id);
    }

    const fresh = feedbackRepo.findByReference(ticket.reference);
    return {
      reply: {
        id: replyId,
        visibility: target,
        body: validation.value.body,
        createdAt: feedbackRepo
          .listAllReplies(ticket.id)
          .find((entry) => entry.id === replyId)?.created_at ?? null,
      },
      status: fresh.status,
      updatedAt: fresh.updated_at,
    };
  });
}

function getDbTouch(id) {
  // Keep updated_at current without changing status or closed_at.
  const current = feedbackRepo.findById(id);
  feedbackRepo.updateStatus({ id, status: current.status, closedAt: current.closed_at });
}

/** Enforces the declared transition graph; clients cannot jump to any status. */
export function changeTicketStatus({ reference, status, adminId, note = null }) {
  if (!isTicketStatus(status)) {
    throw new AppError("invalid_status", {
      status: 400,
      message: "Unknown ticket status.",
    });
  }

  return transaction(() => {
    const ticket = findTicket(reference);
    if (ticket.status === status) {
      return { reference: ticket.reference, status: ticket.status, changed: false };
    }
    if (!ALLOWED_TRANSITIONS[ticket.status]?.includes(status)) {
      throw new AppError("invalid_transition", {
        status: 409,
        message: `Cannot move a ticket from ${ticket.status} to ${status}.`,
      });
    }

    const closedAt = status === TICKET_STATUS.CLOSED
      ? new Date().toISOString().replace("T", " ").slice(0, 19)
      : null;
    feedbackRepo.updateStatus({ id: ticket.id, status, closedAt });
    replyRepo.insertStatusEvent({
      feedbackId: ticket.id,
      fromStatus: ticket.status,
      toStatus: status,
      actorKind: "admin",
      adminId,
      note: typeof note === "string" ? note.slice(0, 300) : null,
    });
    const fresh = feedbackRepo.findByReference(ticket.reference);
    return { reference: fresh.reference, status: fresh.status, changed: true };
  });
}
