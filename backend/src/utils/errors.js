/**
 * Application error types.
 *
 * Route handlers and services throw these; the error middleware turns them
 * into a uniform JSON body. Anything that is not an AppError is treated as an
 * unexpected 500 and its message is never sent to the client.
 */
export class AppError extends Error {
  /**
   * @param {string} code    stable machine-readable code, e.g. "invalid_status"
   * @param {object} options
   * @param {number} [options.status=400]      HTTP status
   * @param {string} [options.message]         safe client-facing message
   * @param {object} [options.fields]          per-field validation messages
   * @param {object} [options.details]         extra non-sensitive context
   */
  constructor(code, { status = 400, message, fields, details } = {}) {
    super(message || code);
    this.name = "AppError";
    this.code = code;
    this.status = status;
    this.fields = fields;
    this.details = details;
    // Marks the error as safe to surface; the handler checks this flag.
    this.isPublic = true;
  }
}

export function validationError(fields, message = "Please correct the highlighted fields.") {
  return new AppError("validation_failed", { status: 400, message, fields });
}

export function notFoundError(message = "Not found.") {
  return new AppError("not_found", { status: 404, message });
}

export function unauthorizedError(message = "Authentication required.") {
  return new AppError("unauthorized", { status: 401, message });
}

export function forbiddenError(message = "You do not have access to this resource.") {
  return new AppError("forbidden", { status: 403, message });
}

export function conflictError(code = "conflict", message = "The request conflicts with the current state.") {
  return new AppError(code, { status: 409, message });
}

export function rateLimitError(retryAfterSeconds) {
  const error = new AppError("rate_limited", {
    status: 429,
    message: "Too many requests. Please wait and try again.",
  });
  error.retryAfterSeconds = retryAfterSeconds;
  return error;
}
