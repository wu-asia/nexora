/**
 * Encryption for AI provider API keys.
 *
 * Independent AES-256-GCM master key material (AI_KEY_ENCRYPTION_SECRET),
 * never reusing IP_SALT or FORM_SECRET. Each ciphertext stores a random 12-byte
 * IV, the 16-byte GCM authentication tag and the master-key version, so master
 * keys can be rotated without re-encrypting everything at once.
 *
 * Failure is closed: a missing, weak or reused master key throws and no
 * plaintext key is ever written, returned or logged. The public decrypt
 * function requires an explicit `purpose: "provider-call"` so Admin APIs that
 * only render metadata cannot accidentally expose a plaintext credential.
 */
import crypto from "node:crypto";
import { AppError } from "./errors.js";

const ALGORITHM = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;
const MAX_PLAINTEXT_LENGTH = 4096;
const PROVIDER_CALL_PURPOSE = "provider-call";

function encryptionError(message = "AI provider credential cannot be processed.") {
  return new AppError("ai_key_encryption_unavailable", {
    status: 500,
    message,
  });
}

function decryptionError() {
  return new AppError("ai_key_decryption_failed", {
    status: 500,
    message: "Stored AI provider credential cannot be decrypted.",
  });
}

function envSource(env) {
  return env && typeof env === "object" ? env : process.env;
}

function secretNameForVersion(version) {
  return version === 1
    ? "AI_KEY_ENCRYPTION_SECRET"
    : `AI_KEY_ENCRYPTION_SECRET_V${version}`;
}

/**
 * Resolves the master key for a given version. Refuses placeholders, short
 * secrets, and any value that reuses IP_SALT / FORM_SECRET.
 */
function masterKey(version, env) {
  if (!Number.isInteger(version) || version < 1 || version > 64) {
    throw encryptionError("Invalid AI key version.");
  }
  const name = secretNameForVersion(version);
  const value = typeof env[name] === "string" ? env[name].trim() : "";
  if (value.length < 32) {
    throw encryptionError("AI master key is not configured.");
  }
  if (
    value === String(env.IP_SALT || "").trim() ||
    value === String(env.FORM_SECRET || "").trim() ||
    value.startsWith("change-me-to-")
  ) {
    throw encryptionError("AI master key must be independent of other secrets.");
  }
  return crypto.createHash("sha256").update(value, "utf8").digest();
}

function aadFor(version) {
  return Buffer.from(`nexora:ai-provider-key:${ALGORITHM}:v${version}`, "utf8");
}

function isBase64(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 8192 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value)
  );
}

/** Whether the current version-1 master key is configured and independent. */
export function isAiKeyEncryptionConfigured(env = process.env) {
  const source = envSource(env);
  try {
    masterKey(1, source);
    return true;
  } catch {
    return false;
  }
}

/**
 * Encrypts a provider API key. Returns only transport/storage-safe fields;
 * the plaintext is discarded immediately.
 */
export function encryptApiKey(plaintext, { version = 1, env = process.env } = {}) {
  if (
    typeof plaintext !== "string" ||
    plaintext.length === 0 ||
    plaintext.length > MAX_PLAINTEXT_LENGTH
  ) {
    throw encryptionError("Invalid AI provider credential.");
  }
  const key = masterKey(version, envSource(env));
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  cipher.setAAD(aadFor(version));
  const ciphertext = Buffer.concat([
    cipher.update(plaintext, "utf8"),
    cipher.final(),
  ]);
  const authTag = cipher.getAuthTag();

  return {
    ciphertext: ciphertext.toString("base64"),
    iv: iv.toString("base64"),
    authTag: authTag.toString("base64"),
    algorithm: ALGORITHM,
    keyVersion: version,
  };
}

/** Internal decryption shared by provider-call and key-rotation flows. */
function decryptPayload(payload, env) {
  if (!payload || typeof payload !== "object") {
    throw decryptionError();
  }
  const { ciphertext, iv, authTag, algorithm, keyVersion } = payload;
  if (
    algorithm !== ALGORITHM ||
    !Number.isInteger(keyVersion) ||
    keyVersion < 1 ||
    !isBase64(ciphertext) ||
    !isBase64(iv) ||
    !isBase64(authTag)
  ) {
    throw decryptionError();
  }
  const ivBuf = Buffer.from(iv, "base64");
  const tagBuf = Buffer.from(authTag, "base64");
  if (ivBuf.length !== IV_BYTES || tagBuf.length !== TAG_BYTES) {
    throw decryptionError();
  }
  const key = masterKey(keyVersion, envSource(env));
  try {
    const decipher = crypto.createDecipheriv(ALGORITHM, key, ivBuf);
    decipher.setAAD(aadFor(keyVersion));
    decipher.setAuthTag(tagBuf);
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, "base64")),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    // Wrong master key, tampered ciphertext/tag/version, or malformed payload.
    throw decryptionError();
  }
}

/**
 * Decrypts a provider API key for backend Provider calls ONLY.
 * `purpose` must be "provider-call"; Admin APIs must never call this.
 */
export function decryptApiKey(payload, { purpose, env = process.env } = {}) {
  if (purpose !== PROVIDER_CALL_PURPOSE) {
    throw new AppError("ai_key_decryption_forbidden", {
      status: 403,
      message: "AI provider key decryption is restricted to provider calls.",
    });
  }
  return decryptPayload(payload, envSource(env));
}

/**
 * Re-encrypts a stored credential under a newer master-key version so old
 * master keys can be retired gradually. Not exposed to HTTP routes.
 */
export function reencryptApiKey(payload, { toVersion, env = process.env } = {}) {
  const plaintext = decryptPayload(payload, envSource(env));
  return encryptApiKey(plaintext, { version: toVersion, env: envSource(env) });
}

/** Non-reversible display hint (masked tail only) for Admin metadata views. */
export function maskApiKey(plaintext) {
  if (typeof plaintext !== "string" || plaintext.length < 8) return "***";
  return `***${plaintext.slice(-4)}`;
}
