import { config } from "../config.js";

/**
 * Single error exit. Callers pass a safe, client-facing message via
 * `err.publicMessage`; everything else is logged server-side only.
 *
 * The response body never contains stack traces, SQL, file paths or
 * environment values.
 */
export function errorHandler(err, req, res, _next) {
  const status = Number.isInteger(err.status) ? err.status : 500;

  // Body-parser errors carry a `type`; translate them without echoing input.
  let code = "server_error";
  let message = "Something went wrong. Please try again later.";

  if (err.type === "entity.too.large") {
    code = "payload_too_large";
    message = "Your message is too large.";
    return res.status(413).json({ ok: false, error: code, message });
  }

  if (err.type === "entity.parse.failed") {
    code = "invalid_json";
    message = "Malformed request body.";
    return res.status(400).json({ ok: false, error: code, message });
  }

  if (err.publicCode) {
    code = err.publicCode;
    message = err.publicMessage || message;
  }

  // Log the real error for operators. It stays on the server.
  const detail =
    config.isProduction && status >= 500
      ? err.message
      : err.stack || err.message;
  console.error(`[error] ${req.method} ${req.path} -> ${status}`, detail);

  return res.status(status).json({ ok: false, error: code, message });
}

/** 404 for unmatched routes — no path echo, no stack. */
export function notFoundHandler(_req, res) {
  res.status(404).json({ ok: false, error: "not_found" });
}
