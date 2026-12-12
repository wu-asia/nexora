import { TICKET_STATUS, VISIBILITY } from "../config/constants.js";
import { transaction } from "../database/index.js";
import * as feedbackRepo from "../repositories/feedback.js";
import * as replyRepo from "../repositories/replies.js";
import { AppError } from "../utils/errors.js";
import {
  createUniqueReference,
  generateAccessToken,
  hashAccessToken,
  isValidAccessTokenShape,
  normalizeReference,
} from "../utils/ticketRef.js";
import { verifyEmailProofToken } from "../utils/token.js";
import { isSanePayload } from "../utils/validation.js";
import {
  validateFeedbackSubmission,
  validateVisitorReply,
} from "./feedback.js";

/**
 * Feedback use cases.
 *
 * Orchestrates validation, repositories and token handling. Controllers stay
 * thin: they parse the request, call one function here, and format the reply.
 *
 * Security properties enforced at this layer:
 *   - the client cannot choose the status, the reference or the token;
 *   - a lookup needs both halves of the credential pair, in constant time;
 *   - a wrong reference and a wrong token are indistinguishable to the caller
 *     (same 404, same message, similar latency class);
 *   - internal notes never enter a visitor-facing result.
 */

/** Reference/token failures deliberately collapse into one response. */
function invalidCredential() {
  return new AppError("invalid_credentials", {
    status: 404,
    message:
      "We could not find a request with that reference and access code. " +
      "Please check both values and try again.",
  });
}

/**
 * A ticket carrying an email address must present the same kind of signed
 * proof the contact form requires. Anonymous tickets remain supported by the
 * API, so no proof is needed when no address was supplied. The frontend always
 * supplies one and verifies the address first.
 *
 * Errors deliberately match /api/contact so one client-side handler covers
 * both forms. The token itself is never echoed or logged.
 */
function assertEmailProof(payload, contactEmail) {
  if (!contactEmail) return;

  const raw = payload?.emailProofToken;
  if (typeof raw !== "string" || !raw.trim()) {
    throw new AppError("email_verification_required", {
      status: 400,
      message: "Please verify your email address before submitting a ticket.",
    });
  }

  const proof = verifyEmailProofToken(raw.trim(), contactEmail);
  if (!proof.ok) {
    const expired = proof.reason === "expired";
    throw new AppError(
      expired ? "email_verification_expired" : "email_verification_invalid",
      {
        status: 400,
        message: expired
          ? "Email verification has expired. Please verify your email again."
          : "Email verification is invalid. Please verify your email again.",
      }
    );
  }
}

/**
 * Creates a ticket and returns the credential pair exactly once.
 *
 * The plaintext access token is never stored — only its SHA-256 digest — so
 * this response is the only place the visitor can obtain it. The frontend
 * must show it and let the visitor save it.
 */
export function createFeedback(payload, { ipHash, userAgent } = {}) {
  if (!isSanePayload(payload)) {
    throw new AppError("invalid_payload", {
      status: 400,
      message: "Malformed request body.",
    });
  }

  const result = validateFeedbackSubmission(payload);
  if (!result.ok) {
    const error = new AppError("validation_failed", {
      status: 400,
      message: "Please correct the highlighted fields.",
      fields: result.fields,
    });
    throw error;
  }

  const input = result.value;

  // Honeypot hit: behave exactly like success so a bot cannot distinguish a
  // discarded submission from a stored one, but write nothing.
  // The controller passes the honeypot result explicitly; the raw field is
  // never trusted here because it has already been consumed.
  if (input.honeypotTriggered) {
    return { stored: false };
  }

  // The proof is checked against the validated, normalised address — never
  // against a raw client field or a client-supplied `verified` boolean.
  assertEmailProof(payload, input.contactEmail);

  const reference = createUniqueReference(feedbackRepo.referenceExists);
  const accessToken = generateAccessToken();

  // The transaction returns the formatted result; the outer function must
  // hand it to the controller or the request would complete with no body.
  const created = transaction(() => {
    const id = feedbackRepo.insertFeedback({
      reference,
      type: input.type,
      title: input.title,
      description: input.description,
      status: TICKET_STATUS.NEW,
      submitterName: input.submitterName,
      contactEmail: input.contactEmail,
      isAnonymous: input.isAnonymous,
      accessTokenHash: hashAccessToken(accessToken),
      ipHash,
      userAgent,
    });

    // Record the opening message in the thread and the initial status event,
    // so the admin view and the visitor timeline share one source of truth.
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
      stored: true,
      reference,
      accessToken,
      ticket: {
        reference: row.reference,
        type: row.type,
        title: row.title,
        status: row.status,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        isAnonymous: row.is_anonymous === 1,
      },
    };
  });

  return created;
}

/**
 * Verifies the credential pair and returns the ticket with its public thread.
 *
 * Both the reference format and the token shape are checked before any query
 * runs, so malformed input costs no database work. A well-formed but unknown
 * pair takes the same path as a wrong token.
 */
export function lookupFeedback({ reference, accessToken }) {
  const normalized = normalizeReference(reference);
  if (!normalized || !isValidAccessTokenShape(accessToken)) {
    throw invalidCredential();
  }

  const tokenDigest = hashAccessToken(accessToken);
  const ticket = feedbackRepo.findForVisitor(normalized, tokenDigest);

  if (!ticket) throw invalidCredential();

  // Count the successful visit — useful for "has the visitor seen my reply?"
  // and it cannot be abused because it requires valid credentials.
  feedbackRepo.incrementVisit(ticket.id);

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
    // The visitor sees that something happened, but not who did it or why.
    history: events.map((event) => ({
      from: event.from_status,
      to: event.to_status,
      at: event.created_at,
    })),
  };
}

/** Strips an admin reply down to what a visitor may see. */
function toPublicEntry(entry) {
  return {
    id: entry.id,
    author: entry.author_kind,
    authorName: entry.author_name,
    body: entry.body,
    createdAt: entry.created_at,
  };
}

/**
 * Visitor follow-up on their own ticket.
 *
 * Requires the same credential pair. A reply moves the ticket out of
 * "waiting" (they answered) and back into "open" (needs an admin), and flags
 * it unread. A closed ticket is reopened the same way — a visitor writing in
 * is by definition new work.
 */
export function addVisitorReply({ reference, accessToken, payload }) {
  const normalized = normalizeReference(reference);
  if (!normalized || !isValidAccessTokenShape(accessToken)) {
    throw invalidCredential();
  }

  const validation = validateVisitorReply(payload);
  if (!validation.ok) {
    throw new AppError("validation_failed", {
      status: 400,
      message: "Please correct the highlighted fields.",
      fields: validation.fields,
    });
  }

  const tokenDigest = hashAccessToken(accessToken);

  return transaction(() => {
    const ticket = feedbackRepo.findForVisitor(normalized, tokenDigest);
    if (!ticket) throw invalidCredential();

    // A resolved ticket that gets a new message is genuinely open again.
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
      feedbackRepo.updateStatus({
        id: ticket.id,
        status: nextStatus,
        closedAt: null,
      });
      replyRepo.insertStatusEvent({
        feedbackId: ticket.id,
        fromStatus: ticket.status,
        toStatus: nextStatus,
        actorKind: "visitor",
        note: null,
      });
    } else {
      // Touch updated_at so the list ordering reflects the new message.
      feedbackRepo.updateStatus({
        id: ticket.id,
        status: ticket.status,
        closedAt: ticket.status === TICKET_STATUS.CLOSED ? ticket.closed_at : null,
      });
    }

    feedbackRepo.setAdminUnread(ticket.id, true);

    const fresh = feedbackRepo.findById(ticket.id);
    return {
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
