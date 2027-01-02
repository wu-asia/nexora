import express from "express";
import { config } from "../config/index.js";
import * as feedbackController from "../controllers/feedback.js";
import { rateLimit } from "../middleware/rateLimit.js";
import { requireTurnstile } from "../middleware/turnstile.js";
import { hashIp } from "../utils/token.js";

const router = express.Router();

/**
 * Visitor-facing support routes. All of them are public — the credential
 * pair (reference + access token) is what protects a ticket, not a login.
 *
 * Three separate limiters, because the costs differ:
 *   - submit: expensive (writes rows, creates tickets) — lowest ceiling
 *   - lookup: cheap but guessable input — medium ceiling
 *   - reply:  requires valid credentials already, so a looser ceiling
 */

const byIp = (prefix, windowSeconds) => (req) =>
  `${prefix}:ip:${hashIp(req.ip)}:${windowSeconds}`;

// --- Metadata -------------------------------------------------------------
router.get("/types", feedbackController.feedbackMeta);

// --- Anti-bot token -------------------------------------------------------
router.get("/token", feedbackController.issueToken);

// --- Submit ---------------------------------------------------------------
router.post(
  "/",
  rateLimit({
    keyOf: byIp("feedback:submit", config.feedbackRateLimitIpWindowSeconds),
    limit: config.feedbackRateLimitPerIp,
    windowSeconds: config.feedbackRateLimitIpWindowSeconds,
    message:
      "You have submitted several requests in a short time. Please wait a few minutes before trying again.",
  }),
  rateLimit({
    keyOf: () => `feedback:submit:global:${config.feedbackRateLimitGlobalWindowSeconds}`,
    limit: config.feedbackRateLimitGlobal,
    windowSeconds: config.feedbackRateLimitGlobalWindowSeconds,
    message: "The support desk is receiving a high volume of requests. Please try again shortly.",
  }),
  requireTurnstile("guest_ticket"),
  feedbackController.submitFeedback
);

// --- Lookup ---------------------------------------------------------------
router.post(
  "/lookup",
  rateLimit({
    keyOf: byIp("feedback:lookup", config.lookupRateLimitIpWindowSeconds),
    limit: config.lookupRateLimitPerIp,
    windowSeconds: config.lookupRateLimitIpWindowSeconds,
    message: "Too many lookup attempts. Please wait a few minutes and try again.",
  }),
  feedbackController.lookupFeedback
);

// --- Visitor reply --------------------------------------------------------
router.post(
  "/reply",
  rateLimit({
    keyOf: byIp("feedback:reply", config.feedbackRateLimitIpWindowSeconds),
    limit: config.feedbackRateLimitPerIp * 4,
    windowSeconds: config.feedbackRateLimitIpWindowSeconds,
    message: "Too many messages in a short time. Please try again in a few minutes.",
  }),
  feedbackController.replyToFeedback
);

export default router;
