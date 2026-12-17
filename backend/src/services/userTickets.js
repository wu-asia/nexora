/**
 * Registered-user ticket use cases.
 *
 * Ownership is enforced in SQL (`WHERE user_id = ?`), so a non-owner cannot
 * distinguish "someone else's ticket" from "no such ticket": both answer the
 * same 404 not_found. Guest ticket APIs and the credential-pair lookup are
 * untouched and continue to work alongside this module.
 */

import { TICKET_STATUS, VISIBILITY } from "../config/constants.js";
import { transaction } from "../database/index.js";
import * as feedbackRepo from "../repositories/feedback.js";
import * as replyRepo from "../repositories/replies.js";
import { AppError, validationError } from "../utils/errors.js";
import {
  createUniqueReference,
  generateAccessToken,
  hashAccessToken,
  normalizeReference,
} from "../utils/ticketRef.js";
import { isSanePayload, LIMITS } from "../utils/validation.js";
import {
  validateFeedbackSubmission,
  validateVisitorReply,
  isTicketStatus,
} from "./feedback.js";

function ticketNotFound() {
  return new AppError("not_found", {
    status: 404,
    message: "Ticket not found.",
  });
}

/** Resolves `:id` as either a canonical reference or a numeric row id. */
function findOwnedTicket(userId, idParam) {
  const raw = String(idParam ?? "").trim();
  if (/^\d+$/.test(raw)) {
    const byId = feedbackRepo.findForUserById(userId, Number(raw));
    if (byId) return byId;
  }
  const reference = normalizeReference(raw);
  if (!reference) return undefined;
  return feedbackRepo.findForUserByReference(userId, reference);
}

function toPublicEntry(entry) {
  return {
    id: entry.id,
    author: entry.author_kind,
    authorName: entry.author_name,
    body: entry.body,
    createdAt: entry.created_at,
  };
}

function buildDetail(ticket) {
  const thread = feedbackRepo.listPublicReplies(ticket.id);
  const events = feedbackRepo.listStatusEvents(ticket.id);
  return {
    reference: ticket.reference,
    type: ticket.type,
    title: ticket.title,
    description: ticket.description,
    status: ticket.status,
    createdAt: ticket.created_at,
    updatedAt: ticket.updated_at,
    closedAt: ticket.closed_at,
    isAnonymous: ticket.is_anonymous === 1,
    submitterName: ticket.submitter_name,
    thread: thread.map(toPublicEntry),
    history: events.map((event) => ({
      from: event.from_status,
      to: event.to_status,
      at: event.created_at,
    })),
  };
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export function createUserTicket({ user, payload, ipHash = null, userAgent = null }) {
  const body = payload && typeof payload === "object" ? payload : {};
  if (!isSanePayload(body)) {
    throw new AppError("invalid_payload", {
      status: 400,
      message: "Malformed request body.",
    });
  }

  // The account's verified email and identity are authoritative — the client
  // cannot substitute a different contact address.
  const submission = {
    ...body,
    email: user.email,
    name: body.name ?? user.displayName ?? undefined,
    website: "",
  };
  const result = validateFeedbackSubmission(submission);
  if (!result.ok) throw validationError(result.fields);

  const input = result.value;
  const reference = createUniqueReference(feedbackRepo.referenceExists);
  const accessToken = generateAccessToken();
  const claimedAt = new Date()
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d{3}Z$/, "");

  return transaction(() => {
    const id = feedbackRepo.insertFeedback({
      reference,
      type: input.type,
      title: input.title,
      description: input.description,
      status: TICKET_STATUS.NEW,
      submitterName: input.submitterName,
      contactEmail: user.email,
      isAnonymous: false,
      accessTokenHash: hashAccessToken(accessToken),
      ipHash,
      userAgent,
      userId: user.id,
      claimedAt,
    });

    replyRepo.insertReply({
      feedbackId: id,
      authorKind: "visitor",
      visibility: VISIBILITY.PUBLIC,
      body: input.description,
    });
    replyRepo.insertStatusEvent({
      feedbackId: id,
      fromStatus: null,
      toStatus: TICKET_STATUS.NEW,
      actorKind: "visitor",
    });
    feedbackRepo.setAdminUnread(id, true);

    const row = feedbackRepo.findById(id);
    return {
      reference,
      accessToken,
      ticket: {
        reference: row.reference,
        type: row.type,
        title: row.title,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        isAnonymous: false,
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export function listUserTickets({ user, query = {} }) {
  const status =
    typeof query.status === "string" && query.status.trim()
      ? query.status.trim().toLowerCase()
      : null;
  if (status && !isTicketStatus(status)) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "Unknown ticket status filter.",
      fields: { status: "Choose a valid status." },
    });
  }
  const { total, rows } = feedbackRepo.listForUser(user.id, {
    status,
    limit: query.limit,
    offset: query.offset,
  });
  return {
    ok: true,
    total,
    tickets: rows.map((row) => ({
      id: row.id,
      reference: row.reference,
      type: row.type,
      title: row.title,
      status: row.status,
      descriptionPreview: row.description_preview,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  };
}

export function getUserTicket({ user, id }) {
  const ticket = findOwnedTicket(user.id, id);
  if (!ticket) throw ticketNotFound();
  return { ok: true, ticket: buildDetail(ticket) };
}

// ---------------------------------------------------------------------------
// Reply
// ---------------------------------------------------------------------------

export function replyToUserTicket({ user, id, payload }) {
  const validation = validateVisitorReply(payload);
  if (!validation.ok) throw validationError(validation.fields);

  return transaction(() => {
    const ticket = findOwnedTicket(user.id, id);
    if (!ticket) throw ticketNotFound();

    const nextStatus =
      ticket.status === TICKET_STATUS.WAITING ||
      ticket.status === TICKET_STATUS.RESOLVED ||
      ticket.status === TICKET_STATUS.CLOSED
        ? TICKET_STATUS.OPEN
        : ticket.status;

    const replyId = replyRepo.insertReply({
      feedbackId: ticket.id,
      authorKind: "visitor",
      visibility: VISIBILITY.PUBLIC,
      body: validation.value.body,
    });

    if (nextStatus !== ticket.status) {
      feedbackRepo.updateStatus({ id: ticket.id, status: nextStatus, closedAt: null });
      replyRepo.insertStatusEvent({
        feedbackId: ticket.id,
        fromStatus: ticket.status,
        toStatus: nextStatus,
        actorKind: "visitor",
        note: null,
      });
    } else {
      feedbackRepo.updateStatus({
        id: ticket.id,
        status: ticket.status,
        closedAt:
          ticket.status === TICKET_STATUS.CLOSED ? ticket.closed_at : null,
      });
    }

    feedbackRepo.setAdminUnread(ticket.id, true);
    const fresh = feedbackRepo.findById(ticket.id);
    return {
      ok: true,
      reply: {
        id: replyId,
        author: "visitor",
        authorName: "You",
        body: validation.value.body,
      },
      status: fresh.status,
      updatedAt: fresh.updated_at,
    };
  });
}

export { LIMITS };
