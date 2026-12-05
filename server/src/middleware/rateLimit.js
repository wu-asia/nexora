import { getDb } from "../db/index.js";

/**
 * Fixed-window rate limiting backed by SQLite so limits survive restarts.
 * Rows are swept lazily whenever a check runs; no timer needed.
 */

function nowSeconds() {
  return Math.floor(Date.now() / 1000);
}

function sweepExpired(database, now) {
  database
    .prepare("DELETE FROM rate_limits WHERE window_end < ?")
    .run(String(now));
}

/**
 * Counts one hit for `key` inside the current window.
 * @returns {{ allowed: boolean, retryAfterSeconds: number }}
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
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (row.count >= limit) {
    const retryAfter = Math.max(1, Number(row.window_end) - now);
    return { allowed: false, retryAfterSeconds: retryAfter };
  }

  database
    .prepare("UPDATE rate_limits SET count = count + 1 WHERE key = ?")
    .run(key);
  return { allowed: true, retryAfterSeconds: 0 };
}

/**
 * Express middleware factory.
 * @param {object} options
 * @param {(req) => string} options.keyOf   builds the limiter key
 * @param {number} options.limit            max hits per window
 * @param {number} options.windowSeconds    window length
 */
export function rateLimit({ keyOf, limit, windowSeconds }) {
  return (req, res, next) => {
    let key;
    try {
      key = keyOf(req);
    } catch {
      return next();
    }

    const result = hit(key, limit, windowSeconds);

    if (!result.allowed) {
      res.set("Retry-After", String(result.retryAfterSeconds));
      return res.status(429).json({
        ok: false,
        error: "rate_limited",
        retryAfterSeconds: result.retryAfterSeconds,
      });
    }

    return next();
  };
}
