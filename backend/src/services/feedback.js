import {
  ALLOWED_TRANSITIONS,
  FEEDBACK_TYPE_VALUES,
  TICKET_STATUS,
  TICKET_STATUS_VALUES,
} from "../config/constants.js";
import { AppError } from "../utils/errors.js";
import {
  LIMITS,
  checkText,
  countLinks,
  isPlainObject,
  isValidEmail,
  normalizeEmail,
} from "../utils/validation.js";

/**
 * Feedback domain rules.
 *
 * This module knows nothing about HTTP. It takes a plain object, decides
 * whether it is a valid ticket, and returns either a normalised value or the
 * list of field errors. Controllers only translate that into a response.
 *
 * Rules that matter for security:
 *   - `status` is never read from the client. New tickets always start at
 *     "new"; transitions go through assertTransition().
 *   - Type must be one of the four declared values.
 *   - At least one contact channel is encouraged but not required: a fully
 *     anonymous ticket is allowed and is flagged as such, which tells the
 *     admin not to expect a reply by email.
 */

const MAX_LINKS_IN_DESCRIPTION = 5;
const MAX_LINKS_IN_REPLY = 3;

/**
 * Validates a new feedback submission.
 * @param {unknown} payload
 * @returns {{ ok: true, value: object } | { ok: false, fields: object }}
 */
export function validateFeedbackSubmission(payload) {
  const fields = {};
  const raw = isPlainObject(payload) ? payload : {};

  const type = typeof raw.type === "string" ? raw.type.trim().toLowerCase() : "";
  if (!type) {
    fields.type = "Please choose a feedback type.";
  } else if (!FEEDBACK_TYPE_VALUES.includes(type)) {
    fields.type = "Please choose a valid feedback type.";
  }

  const title = checkText(fields, "title", raw.title, {
    label: "Title",
    min: LIMITS.title.min,
    max: LIMITS.title.max,
    allowNewlines: false,
  });

  const description = checkText(fields, "description", raw.description, {
    label: "Description",
    min: LIMITS.description.min,
    max: LIMITS.description.max,
  });

  if (description && countLinks(description) > MAX_LINKS_IN_DESCRIPTION) {
    fields.description = `Description contains too many links (max ${MAX_LINKS_IN_DESCRIPTION}).`;
  }

  // Name is optional; if given it still has a minimum length so a single
  // stray character is not stored as a "name".
  let submitterName = "";
  const rawName = typeof raw.name === "string" ? raw.name : "";
  if (rawName.trim()) {
    submitterName = checkText(fields, "name", rawName, {
      label: "Name",
      min: LIMITS.name.min,
      max: LIMITS.name.max,
      required: false,
      allowNewlines: false,
    });
  }

  // Email is optional, but must be well-formed when provided.
  const rawEmail = typeof raw.email === "string" ? raw.email.trim() : "";
  let contactEmail = null;
  if (rawEmail) {
    contactEmail = normalizeEmail(rawEmail);
    if (!isValidEmail(contactEmail)) {
      fields.email = "Please enter a valid email address.";
    }
  }

  // Honeypot: a real browser leaves this empty. It is accepted silently —
  // the controller answers 201 so a bot cannot tell it was caught.
  const honeypot = typeof raw.website === "string" ? raw.website.trim() : "";

  if (Object.keys(fields).length > 0) {
    return { ok: false, fields };
  }

  return {
    ok: true,
    value: {
      type,
      title,
      description,
      submitterName: submitterName || null,
      contactEmail,
      isAnonymous: !contactEmail && !submitterName,
      honeypotTriggered: honeypot.length > 0,
    },
  };
}

/**
 * Validates a visitor follow-up message.
 * The visitor has already proven ownership of the ticket with the lookup
 * token, so only the body needs checking.
 */
export function validateVisitorReply(payload) {
  const fields = {};
  const raw = isPlainObject(payload) ? payload : {};

  const body = checkText(fields, "body", raw.body, {
    label: "Message",
    min: LIMITS.reply.min,
    max: LIMITS.reply.max,
  });

  if (body && countLinks(body) > MAX_LINKS_IN_REPLY) {
    fields.body = `Message contains too many links (max ${MAX_LINKS_IN_REPLY}).`;
  }

  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return { ok: true, value: { body } };
}

/** Validates an admin's public reply or internal note. */
export function validateAdminMessage(payload, { maxLength }) {
  const fields = {};
  const raw = isPlainObject(payload) ? payload : {};

  const body = checkText(fields, "body", raw.body, {
    label: "Message",
    min: 1,
    max: maxLength,
  });

  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return { ok: true, value: { body } };
}

export function isTicketStatus(value) {
  return TICKET_STATUS_VALUES.includes(value);
}

export function isFeedbackType(value) {
  return FEEDBACK_TYPE_VALUES.includes(value);
}

/**
 * Guards a status change. Throws a 400 with a precise code so the UI can say
 * "that transition is not allowed" instead of a generic failure.
 */
export function assertTransition(from, to) {
  if (!isTicketStatus(to)) {
    throw new AppError("invalid_status", {
      status: 400,
      message: "Unknown status.",
      fields: { status: "Unknown status." },
    });
  }
  if (from === to) {
    throw new AppError("no_change", {
      status: 400,
      message: "The ticket already has that status.",
    });
  }
  const allowed = ALLOWED_TRANSITIONS[from] || [];
  if (!allowed.includes(to)) {
    throw new AppError("invalid_transition", {
      status: 409,
      message: `A ticket cannot move from "${from}" to "${to}".`,
      details: { from, to, allowed },
    });
  }
  return true;
}

/** closed_at is set when entering "closed" and cleared when leaving it. */
export function closedAtFor(status) {
  return status === TICKET_STATUS.CLOSED ? new Date().toISOString() : null;
}
