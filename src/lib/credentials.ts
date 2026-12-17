/**
 * Username and password character rules — the browser half of the contract.
 *
 * The server re-validates everything in backend/src/utils/credentials.js; this
 * module exists so the console can warn while the user types instead of waiting
 * for a round trip. The two files must stay identical in behaviour, and
 * src/lib/credentials.test.ts pins each rule so a drift is caught locally.
 *
 * Nothing here rewrites the value. In particular a password is never trimmed,
 * lower-cased or normalised: the only thing inspected is its length and the
 * range of its characters, so the string that reaches the server is the exact
 * string the user typed.
 */

export const USERNAME_LIMITS = { min: 3, max: 40 } as const;
export const PASSWORD_LIMITS = { min: 10, max: 200 } as const;

/** Letters A-Z/a-z, digits 0-9 and underscore. No spaces, hyphens or emoji. */
export const USERNAME_RE = /^[A-Za-z0-9_]+$/;

export const USERNAME_RULE_MESSAGE =
  "Username can only contain English letters, numbers, and underscores.";

export const PASSWORD_RULE_MESSAGE =
  "Password can only contain printable English characters and common symbols.";

export const USERNAME_TAKEN_MESSAGE =
  "This username is already taken. Please choose another one.";

/** Printed ASCII only: space (0x20) through tilde (0x7E). */
const PRINTABLE_ASCII_RE = /^[\x20-\x7E]+$/;

/**
 * @returns an English message for the user, or null when the value is valid.
 */
export function validateUsername(value: string): string | null {
  if (!value) return "Username is required.";
  // The character rule comes first: a value such as "张三" breaks both rules,
  // and the character rule is the one the user has to act on.
  if (!USERNAME_RE.test(value)) return USERNAME_RULE_MESSAGE;
  if (value.length < USERNAME_LIMITS.min) {
    return `Username must be at least ${USERNAME_LIMITS.min} characters.`;
  }
  if (value.length > USERNAME_LIMITS.max) {
    return `Username must be ${USERNAME_LIMITS.max} characters or fewer.`;
  }
  return null;
}

export function validatePassword(value: string): string | null {
  if (!value) return "Password is required.";
  if (!PRINTABLE_ASCII_RE.test(value)) return PASSWORD_RULE_MESSAGE;
  if (value.length < PASSWORD_LIMITS.min) {
    return `Password must be at least ${PASSWORD_LIMITS.min} characters.`;
  }
  if (value.length > PASSWORD_LIMITS.max) {
    return `Password must be ${PASSWORD_LIMITS.max} characters or fewer.`;
  }
  return null;
}

/**
 * Comparison key for uniqueness only. The displayed and stored username keeps
 * its original casing; this helper never feeds a write.
 */
export function usernameKey(value: string): string {
  return value.toLowerCase();
}
