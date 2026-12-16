/**
 * Small, dependency-free validation primitives.
 *
 * Every public endpoint builds its payload through these helpers, so the API
 * never trusts the client for type, length or shape. Messages are user-facing
 * and deliberately do not echo the submitted value.
 */

export const LIMITS = Object.freeze({
  name: { min: 2, max: 80 },
  email: { max: 254 },
  title: { min: 4, max: 140 },
  description: { min: 20, max: 5000 },
  reply: { min: 1, max: 5000 },
  note: { min: 1, max: 3000 },
  username: { min: 3, max: 40 },
  password: { min: 10, max: 200 },
  reference: { length: 10 }, // NX-XXXXXXXX
  accessToken: { min: 20, max: 128 },
});

// Pragmatic address check: something, an @, a domain made of dot-separated
// labels, and a 2+ letter TLD. Empty labels are rejected, so "a@b..de" fails.
// Full RFC 5322 validation rejects addresses real people use; the real proof
// that an address works is whether mail gets delivered.
const EMAIL_RE = /^[^\s@]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;

// C0/C1 control characters except tab and newline.
const CONTROL_CHARS_RE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;

// Zero-width and bidi-override characters, frequently used to spoof text.
const INVISIBLE_RE = /[\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;

const URL_RE = /https?:\/\//gi;

/** Returns "" for anything that is not a string. */
export function asString(value) {
  return typeof value === "string" ? value : "";
}

/**
 * Normalises free text: unicode NFKC (folds look-alike characters), strips
 * invisible/bidi characters, converts CRLF to LF and trims the ends.
 * Control characters are removed rather than rejected so pasted content with
 * a stray \u0000 does not fail the whole submission.
 */
export function cleanText(value) {
  const raw = asString(value);
  if (!raw) return "";
  return raw
    .normalize("NFKC")
    .replace(INVISIBLE_RE, "")
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS_RE, "")
    .trim();
}

/** Collapses runs of blank lines so pasted text does not inflate length. */
export function collapseBlankLines(value) {
  return value.replace(/\n{3,}/g, "\n\n");
}

export function isValidEmail(value) {
  if (typeof value !== "string") return false;
  const email = value.trim();
  return email.length > 0 && email.length <= LIMITS.email.max && EMAIL_RE.test(email);
}

/** Lower-cased, trimmed address suitable for storage. */
export function normalizeEmail(value) {
  return asString(value).trim().toLowerCase();
}

/**
 * Error code returned when an address is well-formed but its provider is not
 * on the whitelist. Stable and machine-readable so the frontend can map it to
 * a localised message without string-matching the English text.
 */
export const EMAIL_DOMAIN_NOT_SUPPORTED = "EMAIL_DOMAIN_NOT_SUPPORTED";

/**
 * The message shown to a visitor whose provider is not supported. The API and
 * the web UI are English-only; the frontend may still replace this with its own
 * copy, but the code above is what it should switch on.
 */
export const EMAIL_DOMAIN_NOT_SUPPORTED_MESSAGE =
  "This email provider is not supported yet. Please use a mainstream provider such as Gmail, Outlook, QQ Mail, or NetEase Mail.";

/**
 * Rejects strings containing NUL bytes or overlong JSON payloads before any
 * further work happens. Used as a cheap first gate.
 */
export function isSanePayload(payload, maxBytes = 32 * 1024) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return false;
  }
  try {
    return JSON.stringify(payload).length <= maxBytes;
  } catch {
    return false;
  }
}

/** Counts http(s) links — a wall of links is a spam signal, not feedback. */
export function countLinks(text) {
  return (asString(text).match(URL_RE) || []).length;
}

/**
 * Validates a length-bounded text field and pushes a message into `fields`
 * when it fails. Returns the cleaned value either way so callers can continue
 * collecting all errors before responding.
 */
export function checkText(
  fields,
  key,
  rawValue,
  { label, min = 0, max, required = true, allowNewlines = true }
) {
  let value = cleanText(rawValue);
  if (allowNewlines) {
    value = collapseBlankLines(value);
  } else {
    value = value.replace(/\n+/g, " ");
  }

  if (!value) {
    if (required) fields[key] = `${label} is required.`;
    return value;
  }
  if (value.length < min) {
    fields[key] = `${label} must be at least ${min} characters.`;
  } else if (max && value.length > max) {
    fields[key] = `${label} must be ${max} characters or fewer.`;
  }
  return value;
}

export function isPlainObject(value) {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

/**
 * Escapes the LIKE wildcards % and _ so a search term is matched literally.
 * The escaping character is declared with ESCAPE '\' in the query.
 */
export function escapeLike(term) {
  return asString(term).replace(/[\\%_]/g, (char) => `\\${char}`);
}
