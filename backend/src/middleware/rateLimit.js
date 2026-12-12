import { getDb } from "../database/index.js";

/**
 * Fixed-window rate limiting backed by SQLite.
 *
 * Storing counters in the database (rather than in process memory) means a
 * limit still holds after a restart, and works across the contact form, the
 * feedback endpoints and admin login without extra infrastructure.
 *
 * Rows are swept lazily on every check; no timer or background job needed.
 */

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function sweepExpired(database, now) {
  database.prepare("DELETE FROM rate_limits WHERE window_end < ?").run(String(now));
}

/**
 * Counts one hit for `key` inside the current window.
 * @returns {{ allowed: boolean, retryAfterSeconds: number, remaining: number }}
 */
export function hit(key, limit, windowSeconds) {
  const database = getDb();
  const now = nowSeconds();

  sweepExpired(database, now);

  const windowEnd = now + windowSeconds;
  const row = database
    .prepare("SELECT count, window_end FROM rate_limits WHERE key = ?")
    .get(key);

  if (!row) {
    database
      .prepare("INSERT INTO rate_limits (key, count, window_end) VALUES (?, 1, ?)")
      .run(key, String(windowEnd));
    return { allowed: true, retryAfterSeconds: 0, remaining: Math.max(0, limit - 1) };
  }

  // A row from an old window that the sweep missed is treated as fresh.
  if (Number(row.window_end) <= now) {
    database
      .prepare("UPDATE rate_limits SET count = 1, window_end = ? WHERE key = ?")
      .run(String(windowEnd), key);
    return { allowed: true, retryAfterSeconds: 0, remaining: Math.max(0, limit - 1) };
  }

  if (row.count >= limit) {
    const retryAfter = Math.max(1, Number(row.window_end) - now);
    return { allowed: false, retryAfterSeconds: retryAfter, remaining: 0 };
  }

  database.prepare("UPDATE rate_limits SET count = count + 1 WHERE key = ?").run(key);
  return {
    allowed: true,
    retryAfterSeconds: 0,
    remaining: Math.max(0, limit - row.count - 1),
  };
}

/** Clears a counter — used after a successful admin login to reset failures. */
export function reset(key) {
  getDb().prepare("DELETE FROM rate_limits WHERE key = ?").run(key);
}

/**
 * Express middleware factory.
 *
 * The 429 body is written here rather than through the error handler because
 * the Retry-After header and a stable shape matter to the frontend.
 *
 * @param {object} options
 * @param {(req) => string} options.keyOf   builds the limiter key
 * @param {number} options.limit            max hits per window
 * @param {number} options.windowSeconds    window length
 * @param {string} [options.message]        client-facing text
 */
export function rateLimit({ keyOf, limit, windowSeconds, message }) {
  return (req, res, next) => {
    let key;
    try {
      key = keyOf(req);
    } catch {
      // A limiter must never break a request; fail open if keying throws.
      return next();
    }

    const result = hit(key, limit, windowSeconds);
    res.set("X-RateLimit-Limit", String(limit));
    res.set("X-RateLimit-Remaining", String(result.remaining));

    if (!result.allowed) {
      res.set("Retry-After", String(result.retryAfterSeconds));
      return res.status(429).json({
        ok: false,
        error: "rate_limited",
        message: message || "Too many requests. Please wait and try again.",
        retryAfterSeconds: result.retryAfterSeconds,
      });
    }

    return next();
  };
}
