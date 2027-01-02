/**
 * Express guard factory for Cloudflare Turnstile-protected endpoints.
 *
 * Usage:  router.post("/register", requireTurnstile("signup"), handler)
 *
 * Behaviour:
 *   - non-enforcing deployments (local development, tests that opt out) pass
 *     straight through so existing flows keep working without network access;
 *   - enforcing deployments NEVER skip verification: a missing secret, a
 *     siteverify outage or any ambiguous answer fails closed;
 *   - a client-supplied "verified" flag is meaningless — the only accepted
 *     proof is a token that this backend redeems at siteverify.
 */

import { config } from "../config/index.js";
import { AppError } from "../utils/errors.js";
import {
  verifyTurnstileToken,
  TURNSTILE_ERRORS,
  MAX_TOKEN_LENGTH,
} from "../services/turnstile.js";

const MESSAGES = Object.freeze({
  [TURNSTILE_ERRORS.MISSING_TOKEN]:
    "Please complete the human verification before continuing.",
  [TURNSTILE_ERRORS.FAILED]:
    "Human verification failed or expired. Please try again.",
  [TURNSTILE_ERRORS.UNAVAILABLE]:
    "The verification service is temporarily unavailable. Please try again shortly.",
  [TURNSTILE_ERRORS.UNCONFIGURED]:
    "Human verification is not available right now. Please try again later.",
});

const STATUS = Object.freeze({
  [TURNSTILE_ERRORS.MISSING_TOKEN]: 400,
  [TURNSTILE_ERRORS.FAILED]: 403,
  [TURNSTILE_ERRORS.UNAVAILABLE]: 503,
  [TURNSTILE_ERRORS.UNCONFIGURED]: 503,
});

/**
 * @param {string} action  the per-endpoint action the frontend widget was
 *                         rendered with ("signup", "login", "password_reset",
 *                         "guest_ticket", "ticket_submit")
 */
export function requireTurnstile(action) {
  return async (req, res, next) => {
    if (!config.turnstileEnforced) return next();

    try {
      const body = req.body ?? {};
      // The standard Turnstile field name first, then the SPA's explicit name.
      const token =
        body["cf-turnstile-response"] ?? body.turnstileToken ?? body.turnstile_token;

      const outcome = await verifyTurnstileToken({
        token,
        action,
        remoteip: req.ip || null,
        cfg: config,
      });

      if (outcome.ok) return next();

      if (
        outcome.code === TURNSTILE_ERRORS.MISSING_TOKEN &&
        outcome.reason === "oversized"
      ) {
        return next(
          new AppError(TURNSTILE_ERRORS.MISSING_TOKEN, {
            status: 400,
            message: `The verification token is too long (max ${MAX_TOKEN_LENGTH} characters).`,
          })
        );
      }

      return next(
        new AppError(outcome.code, {
          status: STATUS[outcome.code] ?? 403,
          message: MESSAGES[outcome.code] ?? MESSAGES[TURNSTILE_ERRORS.FAILED],
        })
      );
    } catch (error) {
      return next(error);
    }
  };
}
