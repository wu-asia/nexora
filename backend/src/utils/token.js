import crypto from "node:crypto";
import { config } from "../config/index.js";

/**
 * Anti-bot helpers.
 *
 * formToken  — a signed timestamp. The Contact page requests one when it
 *              mounts and sends it back on submit. A submission that arrives
 *              faster than minSubmitSeconds, or from a token older than
 *              maxFormAgeSeconds, is treated as automated.
 * ipHash     — a salted SHA-256 of the client IP. We never store the IP.
 */

function hmac(payload) {
  return crypto
    .createHmac("sha256", config.formSecret)
    .update(payload)
    .digest("base64url");
}

/**
 * Issues a token embedding the issue time (epoch seconds) and the form it was
 * issued for. The purpose is part of the signed payload, so a token handed to
 * the contact form cannot be replayed against the feedback endpoint.
 */
export function issueFormToken(now = Date.now(), purpose = "contact") {
  const issuedAt = Math.floor(now / 1000);
  const payload = `${issuedAt}.${purpose}`;
  return `${payload}.${hmac(payload)}`;
}

/**
 * Verifies a form token and the elapsed time since it was issued.
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function verifyFormToken(token, now = Date.now(), purpose = "contact") {
  if (typeof token !== "string" || token.length === 0 || token.length > 160) {
    return { ok: false, reason: "missing_token" };
  }

  const parts = token.split(".");
  if (parts.length !== 3) {
    return { ok: false, reason: "malformed_token" };
  }

  const [issuedAtRaw, tokenPurpose, signature] = parts;
  if (!issuedAtRaw || !tokenPurpose || !signature) {
    return { ok: false, reason: "malformed_token" };
  }

  const expected = hmac(`${issuedAtRaw}.${tokenPurpose}`);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: "bad_signature" };
  }

  // A valid signature over the wrong purpose is still a replay.
  if (tokenPurpose !== purpose) {
    return { ok: false, reason: "wrong_purpose" };
  }

  const issuedAt = Number.parseInt(issuedAtRaw, 10);
  if (!Number.isFinite(issuedAt)) {
    return { ok: false, reason: "malformed_token" };
  }

  const elapsed = Math.floor(now / 1000) - issuedAt;

  if (elapsed < config.minSubmitSeconds) {
    return { ok: false, reason: "too_fast" };
  }
  if (elapsed > config.maxFormAgeSeconds) {
    return { ok: false, reason: "expired" };
  }

  return { ok: true };
}

/** Salted hash so the same IP maps to the same bucket without being stored. */
export function hashIp(ip) {
  const value = typeof ip === "string" && ip ? ip : "unknown";
  return crypto
    .createHash("sha256")
    .update(`${config.ipSalt}:${value}`)
    .digest("hex");
}

/** Constant-time comparison for the admin bearer token. */
export function safeTokenEquals(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

// ---------------------------------------------------------------------------
// Email proof tokens
// ---------------------------------------------------------------------------

/**
 * A proof token is the server's assertion that "this address passed a
 * verification-code check, at this time". It exists so that later steps can
 * trust a verified address **without ever trusting a client-supplied boolean**
 * such as `{ emailVerified: true }`.
 *
 * Shape: issuedAt.email-proof.base64url(email).signature
 *   - the address is inside the signed payload, so a proof for one address
 *     cannot be replayed for another;
 *   - the purpose is a fixed literal, not client-controlled, so this token
 *     can never be mistaken for a form token;
 *   - the signature is HMAC-SHA256 under FORM_SECRET.
 *
 * The email is base64url-encoded rather than embedded raw so the token is a
 * single dot-free segment; that keeps splitting unambiguous.
 */
const EMAIL_PROOF_PURPOSE = "email-proof";

function emailProofPayload(email, issuedAt) {
  return `${issuedAt}.${EMAIL_PROOF_PURPOSE}.${Buffer.from(email, "utf8").toString(
    "base64url"
  )}`;
}

/**
 * Issues a proof token for a verified address.
 *
 * @param {string} email    normalised address that was just verified
 * @param {number} [now]    epoch milliseconds
 * @returns {string}
 */
export function issueEmailProofToken(email, now = Date.now()) {
  if (typeof email !== "string" || !email) {
    throw new TypeError("issueEmailProofToken(email) requires a non-empty address");
  }
  const issuedAt = Math.floor(now / 1000);
  const payload = emailProofPayload(email, issuedAt);
  return `${payload}.${hmac(payload)}`;
}

/**
 * Verifies a proof token: signature, purpose, age, and — critically — that it
 * was issued for the address the caller cares about.
 *
 * @param {string} token
 * @param {string} expectedEmail  address the token must be bound to
 * @param {number} [now]
 * @returns {{ ok: true, email: string } | { ok: false, reason: string }}
 */
export function verifyEmailProofToken(token, expectedEmail, now = Date.now()) {
  if (typeof token !== "string" || token.length === 0 || token.length > 512) {
    return { ok: false, reason: "missing_token" };
  }

  const parts = token.split(".");
  if (parts.length !== 4) {
    return { ok: false, reason: "malformed_token" };
  }

  const [issuedAtRaw, purpose, encodedEmail, signature] = parts;
  if (!issuedAtRaw || !purpose || !encodedEmail || !signature) {
    return { ok: false, reason: "malformed_token" };
  }

  const payload = `${issuedAtRaw}.${purpose}.${encodedEmail}`;
  const expected = hmac(payload);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: "bad_signature" };
  }

  // A valid signature over a different purpose is a token from elsewhere.
  if (purpose !== EMAIL_PROOF_PURPOSE) {
    return { ok: false, reason: "wrong_purpose" };
  }

  let email;
  try {
    email = Buffer.from(encodedEmail, "base64url").toString("utf8");
  } catch {
    return { ok: false, reason: "malformed_token" };
  }
  if (!email) return { ok: false, reason: "malformed_token" };

  // Binding check: a proof issued for a@example.com must not unlock
  // b@example.com. Compared after normalisation so case cannot be used to
  // slip a different mailbox past the check.
  const wanted = typeof expectedEmail === "string" ? expectedEmail.trim().toLowerCase() : "";
  if (!wanted || email.trim().toLowerCase() !== wanted) {
    return { ok: false, reason: "email_mismatch" };
  }

  const issuedAt = Number.parseInt(issuedAtRaw, 10);
  if (!Number.isFinite(issuedAt)) {
    return { ok: false, reason: "malformed_token" };
  }

  const elapsed = Math.floor(now / 1000) - issuedAt;
  if (elapsed < 0) {
    // Issued in the future: clock skew or a forged timestamp that happened to
    // carry a valid signature. Either way, not trustworthy.
    return { ok: false, reason: "not_yet_valid" };
  }
  if (elapsed > config.emailProofTtlSeconds) {
    return { ok: false, reason: "expired" };
  }

  return { ok: true, email };
}
