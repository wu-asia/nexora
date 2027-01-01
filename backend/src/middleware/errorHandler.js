import { config } from "../config/index.js";
import { AppError } from "../utils/errors.js";
import { clearImpersonationCookie } from "./adminSession.js";

/**
 * Single error exit.
 *
 * Anything thrown from a route handler ends up here. Two cases:
 *   1. AppError — a deliberate, safe-to-surface error. Its code, message and
 *      per-field details are returned as-is.
 *   2. Anything else — an unexpected failure. The client gets a generic
 *      message; the real error and stack are logged server-side only.
 *
 * The response body never contains stack traces, SQL text, file paths or
 * environment values.
 *
 * The handler always produces a response: a failure inside it must not leave
 * a request hanging.
 */
export function errorHandler(err, req, res, _next) {
  try {
    handle(err, req, res);
  } catch (handlerError) {
    console.error("[error] error handler crashed", handlerError);
    if (!res.headersSent) {
      res.status(500).json({
        ok: false,
        error: "server_error",
        message: "Something went wrong. Please try again later.",
      });
    }
  }
}

function handle(err, req, res) {
  // Body-parser errors arrive with a `type` but no AppError wrapper.
  if (err?.type === "entity.too.large") {
    return res.status(413).json({
      ok: false,
      error: "payload_too_large",
      message: `Your message is too large (limit ${config.bodyLimit}).`,
    });
  }

  if (err?.type === "entity.parse.failed") {
    return res.status(400).json({
      ok: false,
      error: "invalid_json",
      message: "Malformed request body.",
    });
  }

  // SQLite constraint violations are a programming error, but they are common
  // enough (unique reference collision) to deserve a clean generic answer.
  if (typeof err?.code === "string" && err.code.startsWith("SQLITE_")) {
    console.error(
      `[error] ${req.method} ${req.originalUrl} -> sqlite ${err.code}: ${err.message}`
    );
    return res.status(500).json({
      ok: false,
      error: "server_error",
      message: "Something went wrong. Please try again later.",
    });
  }

  if (err instanceof AppError) {
    if (err.retryAfterSeconds) {
      res.set("Retry-After", String(err.retryAfterSeconds));
    }
    // An expired/invalid impersonation must drop its cookie centrally so every
    // route (including GET) cleans up the browser state, not just the end route.
    if (err.clearImpersonationCookie) {
      try {
        res.set("Set-Cookie", clearImpersonationCookie());
      } catch {
        /* cookie cleanup must never replace the original error */
      }
    }

    // 4xx are expected traffic; log them at a low volume, without the body.
    if (err.status >= 500) {
      console.error(
        `[error] ${req.method} ${req.originalUrl} -> ${err.status} ${err.code}`,
        err.stack || err.message
      );
    }

    const body = { ok: false, error: err.code, message: err.message };
    if (err.fields) body.fields = err.fields;
    // Rate limiting needs the wait time in the body, not only in the header:
    // the browser-side code reads the body, and a header alone would leave the
    // UI showing "try again" with no useful countdown.
    if (err.retryAfterSeconds) body.retryAfterSeconds = err.retryAfterSeconds;
    // Public quota state (counts/limits/recovery estimate) so the client can
    // render the exact block reason without guessing or trusting local state.
    if (err.quota) body.quota = err.quota;
    if (err.debtRecovery) body.debtRecovery = err.debtRecovery;
    if (err.details && !config.isProduction) body.details = err.details;
    return res.status(err.status).json(body);
  }

  const status = Number.isInteger(err?.status) ? err.status : 500;
  console.error(
    `[error] ${req.method} ${req.originalUrl} -> ${status}`,
    err?.stack || err?.message || String(err)
  );

  return res.status(status >= 400 ? status : 500).json({
    ok: false,
    error: "server_error",
    message: "Something went wrong. Please try again later.",
  });
}

/**
 * 404 for unmatched routes. Echoes nothing about the requested path and
 * carries no stack, so probing endpoints reveals little.
 */
export function notFoundHandler(_req, res) {
  res.status(404).json({ ok: false, error: "not_found", message: "Not found." });
}
