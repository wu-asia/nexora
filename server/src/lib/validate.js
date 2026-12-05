/**
 * Server-side validation. Mirrors the rules already enforced in
 * src/pages/Contact.tsx so the API never accepts what the UI rejects,
 * and rejects a few things the UI cannot (types, hidden-field abuse).
 *
 * Every limit is enforced here regardless of what the client sends.
 */

export const LIMITS = {
  name: { min: 2, max: 100 },
  email: { max: 254 },
  service: { max: 64 },
  subject: { max: 120 },
  message: { min: 10, max: 5000 },
};

// The service values the Contact page can submit. Anything else is rejected
// so the column cannot be used as free storage.
export const ALLOWED_SERVICES = [
  "IT Consulting",
  "Software Development",
  "Technical Support",
  "Technology Solutions",
  "Other",
];

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Reject control characters (except tab/newline in the message body).
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const URL_RE = /https?:\/\//gi;

function asString(value) {
  return typeof value === "string" ? value : "";
}

/**
 * Validates and normalizes a contact submission.
 * @returns {{ ok: true, value: object } | { ok: false, fields: object }}
 */
export function validateContact(payload) {
  const fields = {};

  const raw = payload && typeof payload === "object" ? payload : {};

  const name = asString(raw.name).trim();
  const email = asString(raw.email).trim().toLowerCase();
  const service = asString(raw.service).trim();
  const subject = asString(raw.subject).trim();
  const message = asString(raw.message).trim();

  // --- name ---
  if (!name) {
    fields.name = "Name is required.";
  } else if (name.length < LIMITS.name.min) {
    fields.name = `Name must be at least ${LIMITS.name.min} characters.`;
  } else if (name.length > LIMITS.name.max) {
    fields.name = `Name must be ${LIMITS.name.max} characters or fewer.`;
  } else if (CONTROL_CHARS_RE.test(name)) {
    fields.name = "Name contains invalid characters.";
  }

  // --- email ---
  if (!email) {
    fields.email = "Email is required.";
  } else if (email.length > LIMITS.email.max) {
    fields.email = `Email must be ${LIMITS.email.max} characters or fewer.`;
  } else if (!EMAIL_RE.test(email)) {
    fields.email = "Please enter a valid email address.";
  }

  // --- service ---
  if (!service) {
    fields.service = "Please select a service.";
  } else if (service.length > LIMITS.service.max) {
    fields.service = "Selected service is too long.";
  } else if (!ALLOWED_SERVICES.includes(service)) {
    fields.service = "Please select a valid service.";
  }

  // --- subject (optional) ---
  if (subject.length > LIMITS.subject.max) {
    fields.subject = `Subject must be ${LIMITS.subject.max} characters or fewer.`;
  } else if (CONTROL_CHARS_RE.test(subject)) {
    fields.subject = "Subject contains invalid characters.";
  }

  // --- message ---
  if (!message) {
    fields.message = "Message is required.";
  } else if (message.length < LIMITS.message.min) {
    fields.message = `Message must be at least ${LIMITS.message.min} characters.`;
  } else if (message.length > LIMITS.message.max) {
    fields.message = `Message must be ${LIMITS.message.max} characters or fewer.`;
  } else if (CONTROL_CHARS_RE.test(message)) {
    fields.message = "Message contains invalid characters.";
  } else {
    // Cheap spam signal: a wall of links is not a real inquiry.
    const linkCount = (message.match(URL_RE) || []).length;
    if (linkCount > 3) {
      fields.message = "Message contains too many links.";
    }
  }

  if (Object.keys(fields).length > 0) {
    return { ok: false, fields };
  }

  return {
    ok: true,
    value: {
      name,
      email,
      service,
      subject: subject || null,
      message,
    },
  };
}
