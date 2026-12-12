/**
 * Supported email providers — the single source of truth for the whitelist.
 *
 * Why a whitelist at all: the verification-code endpoints send mail through a
 * paid provider. Without a restriction, anyone can point those endpoints at an
 * arbitrary address and burn the sending quota. Restricting to mainstream
 * providers also keeps deliverability predictable: these are domains whose
 * DKIM/SPF are configured, so codes land in the inbox instead of spam.
 *
 * Rules for editing this file:
 *   - Every entry is a bare domain, lower-case, no "@", no scheme, no path.
 *   - Sub-domains are NOT implied. Adding "gmail.com" does not allow
 *     "mail.gmail.com" — matches are exact (see utils/emailDomain.js).
 *   - Keep the list alphabetical within each group so duplicates are obvious.
 *
 * Entries are validated at import time; a typo fails the boot rather than
 * silently narrowing or widening who can register.
 */

/** International providers. */
const INTERNATIONAL = [
  "aol.com",
  "fastmail.com",
  "gmail.com",
  "gmx.com",
  "gmx.net",
  "googlemail.com",
  "hotmail.com",
  "icloud.com",
  "live.com",
  "mac.com",
  "me.com",
  "msn.com",
  "outlook.com",
  "proton.me",
  "protonmail.com",
  "yahoo.com",
  "yandex.com",
  "ymail.com",
  "zoho.com",
];

/** Chinese providers — QQ, NetEase, Sina, Sohu, Alibaba. */
const CHINA = [
  "126.com",
  "163.com",
  "188.com",
  "aliyun.com",
  "foxmail.com",
  "qq.com",
  "sina.com",
  "sohu.com",
  "vip.126.com",
  "vip.163.com",
  "vip.qq.com",
  "yeah.net",
];

const ALL_DOMAINS = Object.freeze([...INTERNATIONAL, ...CHINA]);

// Guards against a typo turning into a hole: every entry must look like a
// real domain, and no entry may appear twice.
const DOMAIN_SHAPE_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

for (const domain of ALL_DOMAINS) {
  if (!DOMAIN_SHAPE_RE.test(domain)) {
    throw new Error(
      `emailDomains.js: "${domain}" is not a valid bare domain. ` +
        `Expected lower-case labels separated by dots, e.g. "gmail.com".`
    );
  }
}

if (new Set(ALL_DOMAINS).size !== ALL_DOMAINS.length) {
  throw new Error("emailDomains.js: duplicate domain in the whitelist.");
}

/**
 * Frozen array, useful for tests and for the /api/feedback/types-style
 * metadata endpoint that tells the frontend what to accept.
 */
export const SUPPORTED_EMAIL_DOMAINS = ALL_DOMAINS;

/**
 * Set used for O(1) exact lookups. Exported so callers never re-build it.
 * A Set (not Array.includes) is deliberate: it makes the "exact match only"
 * intent explicit and rules out prefix/fuzzy matching by accident.
 */
export const SUPPORTED_EMAIL_DOMAIN_SET = new Set(ALL_DOMAINS);
