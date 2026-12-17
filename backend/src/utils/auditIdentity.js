/**
 * Shared helpers for privacy-safe audit and login-history records.
 *
 * These functions are allow-lists, not filters: only explicitly recognised
 * identity fields and reason codes are kept, and anything that looks like a
 * credential is removed from optional detail metadata.
 */

const SENSITIVE_KEY = /(password|passcode|code|token|secret|hash|csrf|authorization|cookie)/i;

/** A readable identity snapshot that survives hard deletion of the admin row. */
export function identitySnapshot(admin) {
  if (!admin) return null;
  return {
    id: admin.id ?? null,
    username: admin.username ?? null,
    displayName: admin.display_name ?? admin.displayName ?? null,
    email: admin.email ?? null,
    role: admin.role ?? null,
  };
}

/** User-Agent is useful for device identification; cap it and drop control chars. */
export function sourceUserAgent(value) {
  if (typeof value !== "string" || !value) return null;
  return value.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 300) || null;
}

/** Only server-defined error codes are stored as a failure reason. */
export function reasonCode(value) {
  return typeof value === "string" && /^[a-z][a-z0-9_]{0,49}$/.test(value) ? value : "unknown";
}

/** Remove credential-shaped keys from optional audit/login metadata. */
export function redactSecrets(value, depth = 0) {
  if (depth > 4) return "[redacted]";
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, depth + 1));
  if (value && typeof value === "object") {
    const clean = {};
    for (const [key, item] of Object.entries(value)) {
      if (SENSITIVE_KEY.test(key)) continue;
      clean[key] = redactSecrets(item, depth + 1);
    }
    return clean;
  }
  return value;
}
