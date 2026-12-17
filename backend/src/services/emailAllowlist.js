/**
 * Database-backed email domain allowlist.
 *
 * The table `email_domain_allowlist` is the single source of truth for which
 * email domains may receive registration / verification codes. It is read on
 * every request — there is no in-memory cache or hardcoded fallback, so an
 * administrator's add or delete takes effect on the very next registration.
 *
 * Removing a domain only affects future registrations/verifications: existing
 * accounts, sessions and tickets are separate tables and are never touched.
 */

import { AppError } from "../utils/errors.js";
import {
  extractDomain,
  canonicalDomain,
  normalizeDomainInput,
} from "../utils/emailDomain.js";
import * as domainRepo from "../repositories/emailDomains.js";

function publicEntry(row) {
  return {
    domain: row.domain,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function duplicateError() {
  return new AppError("domain_exists", {
    status: 409,
    message: "This email domain is already on the allowlist.",
    fields: { domain: "This email domain is already on the allowlist." },
  });
}

function invalidDomainError(raw) {
  if (typeof raw !== "string" || raw.trim() === "") {
    return new AppError("validation_failed", {
      status: 400,
      message: "Enter an email domain.",
      fields: { domain: "Enter an email domain." },
    });
  }
  return new AppError("validation_failed", {
    status: 400,
    message: "Enter a valid email domain, for example gmail.com.",
    fields: { domain: "Enter a valid email domain, for example gmail.com." },
  });
}

/** True when the address's exact domain is currently on the allowlist. */
export function isEmailDomainAllowed(value) {
  const extracted = extractDomain(value);
  if (!extracted) return false;
  return domainRepo.isAllowedDomain(canonicalDomain(extracted));
}

export function listAllowedDomains() {
  return {
    ok: true,
    domains: domainRepo.listAllowedDomains().map(publicEntry),
  };
}

export function addAllowedDomain({ domain: rawDomain, adminId = null }) {
  const domain = normalizeDomainInput(rawDomain);
  if (!domain) throw invalidDomainError(rawDomain);

  if (domainRepo.findAllowedDomain(domain)) throw duplicateError();

  try {
    const id = domainRepo.insertAllowedDomain({ domain, adminId });
    return publicEntry(domainRepo.findAllowedDomainById(id));
  } catch (error) {
    // Concurrent insert lost the race against the NOCASE unique index.
    if (typeof error?.code === "string" && error.code.startsWith("SQLITE_CONSTRAINT")) {
      throw duplicateError();
    }
    throw error;
  }
}

export function removeAllowedDomain({ domain: rawDomain }) {
  const domain = normalizeDomainInput(rawDomain);
  if (!domain) throw invalidDomainError(rawDomain);

  const removed = domainRepo.deleteAllowedDomain(domain);
  if (removed === 0) {
    throw new AppError("not_found", {
      status: 404,
      message: "Email domain not found.",
    });
  }
  return { ok: true, removed: true, domain };
}
