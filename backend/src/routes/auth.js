import express from "express";
import { config } from "../config/index.js";
import * as authController from "../controllers/auth.js";
import { rateLimit } from "../middleware/rateLimit.js";
import { hashIp } from "../utils/token.js";
import { getPolicy } from "../repositories/emailPolicy.js";

/**
 * Email verification routes.
 *
 * Two independent limiters, because the abuse shapes differ:
 *
 *   send   — each call spends money at the provider. Keyed by IP, capped well
 *            below the per-address daily quota so one host cannot walk through
 *            a list of addresses. The per-address daily quota and the resend
 *            cooldown live in the service layer, because they must hold even
 *            when the caller changes IP.
 *
 *   verify — cheap, but a 6-digit space is finite. Keyed by IP to cap a
 *            systematic sweep; the per-code attempt budget (5) is enforced in
 *            the service layer, which is what actually stops a targeted guess.
 *
 * Both are mounted before the controllers, so a throttled request never
 * reaches the database or the provider.
 */

const byIp = (prefix, windowSeconds) => (req) =>
  `${prefix}:ip:${hashIp(req.ip)}:${windowSeconds}`;

const router = express.Router();

/**
 * The IP throttle is read from the database on every request so an owner's
 * policy change takes effect without a restart. Per-address rules stay in the
 * service layer because IP alone cannot bound a distributed attacker.
 */
function dynamicSendIpLimit(req, res, next) {
  const policy = getPolicy();
  return rateLimit({
    keyOf: byIp("email:send", policy.ip_window_seconds),
    limit: policy.ip_send_limit,
    windowSeconds: policy.ip_window_seconds,
    message:
      "Too many verification emails requested from this connection. Please wait and try again.",
  })(req, res, next);
}

router.post("/email/send-code", dynamicSendIpLimit, authController.sendCode);

router.post(
  "/email/verify-code",
  rateLimit({
    keyOf: byIp("email:verify", config.emailVerifyRateLimitIpWindowSeconds),
    limit: config.emailVerifyRateLimitPerIp,
    windowSeconds: config.emailVerifyRateLimitIpWindowSeconds,
    message: "Too many verification attempts. Please wait and try again.",
  }),
  authController.verifyCodeHandler
);

export default router;
