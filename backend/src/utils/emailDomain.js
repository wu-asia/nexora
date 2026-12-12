/**
 * Email domain whitelist matching.
 *
 * The requirement is strict: a domain is supported only if it is an exact,
 * case-insensitive match against config/emailDomains.js. Everything else —
 * sub-domains, suffix-appended hosts, look-alikes — is rejected.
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
 * None of these can pass, because the comparison is `Set.has(exactString)`.
 * There is no regex, no endsWith, no includes — nothing that could ever match
 * a part of a name.
 */

import {
  SUPPORTED_EMAIL_DOMAINS,
  SUPPORTED_EMAIL_DOMAIN_SET,
} from "../config/emailDomains.js";
import { normalizeEmail } from "./validation.js";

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

  const domain = email.slice(at + 1);
  return domain;
}

/**
 * True only when the address's domain is on the whitelist.
 *
 * This is a policy check, not a syntax check: callers run the format check
 * (utils/validation.js isValidEmail) first, so "is this address shaped like
 * an address" is already answered. Here we only care about where it points.
 *
 * @param {string} value
 * @returns {boolean}
 */
export function isSupportedEmailDomain(value) {
  const domain = extractDomain(value);
  if (!domain) return false;

  // Trailing dots make "gmail.com." a distinct string from "gmail.com";
  // strip them so a fully-qualified spelling still works, but nothing else.
  const canonical = domain.replace(/\.+$/, "");

  return SUPPORTED_EMAIL_DOMAIN_SET.has(canonical);
}

/**
 * The address to store and to send to: trimmed, lower-cased, domain checked.
 * Returns null when the domain is not supported, so a caller cannot forget
 * the check and accidentally proceed with an off-list address.
 *
 * @param {string} value
 * @returns {string|null}
 */
export function normalizeSupportedEmail(value) {
  if (!isSupportedEmailDomain(value)) return null;
  return normalizeEmail(value);
}

/** Human-readable list for error messages and metadata endpoints. */
export function supportedDomainList() {
  return SUPPORTED_EMAIL_DOMAINS.join(", ");
}
