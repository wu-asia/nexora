/**
 * Username and password character rules.
 *
 * These are the single source of truth on the server. Client-side checks are a
 * convenience; every value that reaches storage is validated here as well, so
 * calling the API directly (bypassing the UI) cannot smuggle in a character the
 * product does not allow.
 *
 * Two invariants worth stating explicitly:
 *
 *   * A username is compared case-insensitively ("Alex_123" and "alex_123" are
 *     the same name) but is always stored exactly as typed. Nothing in this
 *     module rewrites the caller's text.
 *
 *   * A password is never trimmed, case-folded, normalised or echoed. Only its
 *     length and its character range are inspected, and the value is passed on
 *     unchanged so the hash matches what the user actually typed.
 */

import { LIMITS } from "./validation.js";

/**
 * Letters A-Z/a-z, digits 0-9 and underscore. No spaces, no hyphens, no
 * accented or CJK letters, no emoji.
 */
export const USERNAME_RE = /^[A-Za-z0-9_]+$/;

export const USERNAME_RULE_MESSAGE =
  "Username can only contain English letters, numbers, and underscores.";

export const PASSWORD_RULE_MESSAGE =
  "Password can only contain printable English characters and common symbols.";

/** Printed ASCII only: space (0x20) through tilde (0x7E). */
const PRINTABLE_ASCII_RE = /^[\x20-\x7E]+$/;

export const USERNAME_TAKEN_MESSAGE =
  "This username is already taken. Please choose another one.";

function asString(value) {
  return typeof value === "string" ? value : "";
}

/**
 * Validates a username.
 *
 * Leading or trailing whitespace is rejected rather than trimmed: the rule
 * says spaces are not allowed, and silently trimming would accept input the
 * user was told to fix.
 *
 * @returns {string | null} an English, user-facing message, or null when valid
 */
export function validateUsername(value) {
  const raw = asString(value);
  if (!raw) return "Username is required.";
  // The character rule is reported before the length rule: a value such as
  // "张三" violates both, and "only letters, numbers and underscores"
  // is the instruction the user actually needs.
  if (!USERNAME_RE.test(raw)) return USERNAME_RULE_MESSAGE;
  if (raw.length < LIMITS.username.min) {
    return `Username must be at least ${LIMITS.username.min} characters.`;
  }
  if (raw.length > LIMITS.username.max) {
    return `Username must be ${LIMITS.username.max} characters or fewer.`;
  }
  return null;
}

export function isValidUsername(value) {
  return validateUsername(value) === null;
}

/**
 * Validates a password.
 *
 * The existing length and complexity policy is untouched; this only adds the
 * character-range gate. Control characters, non-ASCII letters and emoji are
 * refused because they cannot be typed reliably and are frequently used to
 * make two visibly identical passwords differ.
 *
 * @returns {string | null} an English, user-facing message, or null when valid
 */
export function validatePassword(value) {
  const raw = asString(value);
  if (!raw) return "Password is required.";
  // Same ordering as the username: an unusable character is the more useful
  // complaint, and a 200-character ASCII password still hits the length rule.
  if (!PRINTABLE_ASCII_RE.test(raw)) return PASSWORD_RULE_MESSAGE;
  if (raw.length < LIMITS.password.min) {
    return `Password must be at least ${LIMITS.password.min} characters.`;
  }
  if (raw.length > LIMITS.password.max) {
    return `Password must be ${LIMITS.password.max} characters or fewer.`;
  }
  return null;
}

export function isValidPassword(value) {
  return validatePassword(value) === null;
}

/**
 * Comparison key for uniqueness checks. Lower-cased only — never used for
 * storage or display, so the original casing survives.
 */
export function usernameKey(value) {
  return asString(value).toLowerCase();
}
