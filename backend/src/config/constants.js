/**
 * Fixed vocabularies for the feedback system.
 *
 * These are the only values the API will ever store or return, so they live
 * in one place instead of being repeated in validators, services and tests.
 * Every CHECK constraint in the database mirrors these lists.
 */

/** What the visitor is reporting. */
export const FEEDBACK_TYPES = Object.freeze({
  BUG: "bug",
  FEATURE: "feature",
  QUESTION: "question",
  OTHER: "other",
});

export const FEEDBACK_TYPE_VALUES = Object.freeze(Object.values(FEEDBACK_TYPES));

export const FEEDBACK_TYPE_LABELS = Object.freeze({
  bug: "Bug report",
  feature: "Feature request",
  question: "Question",
  other: "Other",
});

/** Where a ticket sits in the support workflow. */
export const TICKET_STATUS = Object.freeze({
  NEW: "new",
  OPEN: "open",
  WAITING: "waiting",
  RESOLVED: "resolved",
  CLOSED: "closed",
});

export const TICKET_STATUS_VALUES = Object.freeze(Object.values(TICKET_STATUS));

export const TICKET_STATUS_LABELS = Object.freeze({
  new: "New",
  open: "In progress",
  waiting: "Waiting for visitor",
  resolved: "Resolved",
  closed: "Closed",
});

/**
 * Allowed status transitions. Anything not listed is a 400.
 *
 * `waiting` means "the admin replied and we need the visitor". A ticket with
 * no contact email and no way for the visitor to reply is moved straight to
 * `open` or `resolved`, never `waiting`.
 */
export const ALLOWED_TRANSITIONS = Object.freeze({
  new: ["open", "waiting", "resolved", "closed"],
  open: ["waiting", "resolved", "closed"],
  waiting: ["open", "resolved", "closed"],
  resolved: ["open", "closed"],
  // A closed ticket can be reopened if the visitor writes in again.
  closed: ["open"],
});

/** Terminal states never receive automated transitions. */
export const TERMINAL_STATUSES = Object.freeze(["closed"]);

/** Entries of the conversation thread attached to a ticket. */
export const EVENT_KIND = Object.freeze({
  SUBMISSION: "submission",
  REPLY: "reply",
  NOTE: "note",
  STATUS_CHANGE: "status_change",
});

export const EVENT_KIND_VALUES = Object.freeze(Object.values(EVENT_KIND));

/** Who wrote a thread entry. */
export const AUTHOR_KIND = Object.freeze({
  VISITOR: "visitor",
  ADMIN: "admin",
  SYSTEM: "system",
});

export const AUTHOR_KIND_VALUES = Object.freeze(Object.values(AUTHOR_KIND));

/**
 * Audience of a thread entry.
 * Only `public` is ever returned by the visitor-facing endpoints.
 */
export const VISIBILITY = Object.freeze({
  PUBLIC: "public",
  INTERNAL: "internal",
});

export const VISIBILITY_VALUES = Object.freeze(Object.values(VISIBILITY));
