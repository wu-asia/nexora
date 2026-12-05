import crypto from "node:crypto";
import { config } from "../config.js";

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

/** Issues a token embedding the issue time (epoch seconds). */
export function issueFormToken(now = Date.now()) {
  const issuedAt = Math.floor(now / 1000);
  const payload = String(issuedAt);
  return `${payload}.${hmac(payload)}`;
}

/**
 * Verifies a form token and the elapsed time since it was issued.
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function verifyFormToken(token, now = Date.now()) {
  if (typeof token !== "string" || token.length === 0 || token.length > 128) {
    return { ok: false, reason: "missing_token" };
  }

  const [issuedAtRaw, signature] = token.split(".");
  if (!issuedAtRaw || !signature) {
    return { ok: false, reason: "malformed_token" };
  }

  const expected = hmac(issuedAtRaw);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, reason: "bad_signature" };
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
