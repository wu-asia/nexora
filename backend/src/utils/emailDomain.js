/**
 * Email domain parsing and validation helpers.
 *
 * Policy (which domains are permitted) lives in the database and is enforced
 * by services/emailAllowlist.js. This module only handles the safe, stateless
 * parts: extracting a domain from an address and validating/normalising raw
 * administrator input.
 *
 * The classic bypasses this module is written to survive:
 *
 *   a@gmail.com.evil.com   attacker appends a look-alike suffix
 *   a@gmail.co             near-miss TLD (no "m")
 *   a@sub.gmail.com        a sub-domain of a whitelisted domain
 *   a@gmail.com@evil.com   parser confusion — the domain is everything after
 *                          the LAST "@", so evil.com, not gmail.com
 *   a@xn--fiqs8s.example   punycode host that renders as something friendly
 *
 * None of these can pass an exact match against the allowlist, because the
 * comparison is equality (case-insensitive) with no suffix/prefix matching.
 */

import { normalizeEmail } from "./validation.js";

const MAX_DOMAIN_LENGTH = 253;
const MAX_LABEL_LENGTH = 63;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

/**
 * Extracts the domain from an address, or "" when there is not exactly one
 * usable "@" separator.
 *
 * lastIndexOf, not indexOf: the local part may legally contain a quoted "@"
 * (`"a@b"@gmail.com`), and taking the last separator is the only reading that
 * cannot be tricked by an "@" planted in the local part.
 *
 * @param {string} value
 * @returns {string} lower-cased, trimmed domain, or "" if none
 */
export function extractDomain(value) {
  const email = normalizeEmail(value); // trims and lower-cases
  if (!email) return "";

  const at = email.lastIndexOf("@");
  if (at < 1) return ""; // no "@", or nothing before it

  return email.slice(at + 1);
}

/**
 * Canonical form used for allowlist matching.
 *
 * Trailing dots make "gmail.com." a distinct string from "gmail.com"; strip
 * them so a fully-qualified spelling still matches, but nothing else.
 *
 * @param {string} domain
 * @returns {string}
 */
export function canonicalDomain(domain) {
  // No trimming here: the address was already trimmed as a whole, so any
  // whitespace inside the domain part is part of the value and must not be
  // silently erased into a matching domain.
  return String(domain).toLowerCase().replace(/\.+$/, "");
}

/**
 * Validates administrator-supplied domain input and returns its canonical
 * lower-case form, or null when the value is not a bare hostname (labels of
 * letters/digits/hyphens separated by dots, at least two labels).
 *
 * Rejects scheme/path/"@"/whitespace/port, leading or trailing dots, empty
 * labels, over-long labels/domains, and all-numeric TLDs.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function normalizeDomainInput(value) {
  if (typeof value !== "string") return null;
  const domain = value.trim().toLowerCase();
  if (!domain || domain.length > MAX_DOMAIN_LENGTH) return null;
  if (domain.includes("@") || domain.includes("/") || domain.includes(":") || /\s/.test(domain)) {
    return null;
  }
  if (domain.startsWith(".") || domain.endsWith(".")) return null;

  const labels = domain.split(".");
  if (labels.length < 2) return null;
  for (const label of labels) {
    if (!label || label.length > MAX_LABEL_LENGTH) return null;
    if (!LABEL_RE.test(label)) return null;
  }

  // A hostname's final label must not be purely numeric (e.g. "example.123").
  const tld = labels[labels.length - 1];
  if (!/[a-z]/.test(tld)) return null;

  return domain;
}
