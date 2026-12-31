import express from "express";
import { config } from "../config/index.js";
import { rateLimit } from "../middleware/rateLimit.js";
import {
  requireUserSession,
  requireUserCsrf,
  userOriginAllowed,
} from "../middleware/userSession.js";
import * as users from "../repositories/users.js";
import * as aiChat from "../services/aiChat.js";
import { hashIp } from "../utils/token.js";

/**
 * Registered-user AI chat API, mounted at /api/ai (Phase 4).
 *
 * Authentication is entirely inherited from the existing user account system:
 *   requireUserSession  -> nexora_user cookie + live session validity
 *   userOriginAllowed   -> Origin allow-list (also on GETs)
 *   eligibility guard  -> fresh users row: status active + email verified
 *   requireUserCsrf     -> CSRF token + Origin on every write
 *
 * No guest path, no hidden-UI permission, and no separate auth mechanism.
 * Ownership of every conversation is enforced inside the service/repository
 * SQL; the router never trusts a conversation id from the client.
 */

const router = express.Router();

router.use(requireUserSession);

router.use((req, res, next) => {
  if (!userOriginAllowed(req.get("origin"))) {
    return res.status(403).json({
      ok: false,
      error: "csrf_failed",
      message: "The request origin is not allowed.",
    });
  }
  return next();
});

/** Explicit, live account-state check rather than relying on the login snapshot. */
function requireAiChatEligibleUser(req, res, next) {
  const row = users.findUserById(req.user.id);
  if (!row || row.status !== "active" || !row.email_verified_at) {
    return res.status(403).json({
      ok: false,
      error: "ai_chat_not_allowed",
      message: "A signed-in account with a verified email address is required to use AI chat.",
    });
  }
  return next();
}

router.use(requireAiChatEligibleUser);

router.use((req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  return requireUserCsrf(req, res, next);
});

const chatRateLimit = rateLimit({
  keyOf: (req) => `ai-chat:${req.user.id}`,
  limit: config.aiChatRateLimitPerUser,
  windowSeconds: config.aiChatRateLimitWindowSeconds,
  message: "You are sending messages too quickly. Please wait a moment and try again.",
});

/** POST /api/ai/chat — one turn (plain JSON, no SSE in this version). */
router.post("/chat", chatRateLimit, async (req, res, next) => {
  try {
    const result = await aiChat.chat({
      user: req.user,
      payload: req.body,
      ipHash: hashIp(req.ip),
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

/** GET /api/ai/conversations — the caller's own conversations only. */
router.get("/conversations", (req, res, next) => {
  try {
    return res.json(aiChat.listConversations({ userId: req.user.id, query: req.query }));
  } catch (error) {
    return next(error);
  }
});

/** GET /api/ai/conversations/:id */
router.get("/conversations/:id", (req, res, next) => {
  try {
    return res.json(
      aiChat.getConversation({ userId: req.user.id, publicId: req.params.id })
    );
  } catch (error) {
    return next(error);
  }
});

/** DELETE /api/ai/conversations/:id — transactional delete, ownership in SQL. */
router.delete("/conversations/:id", (req, res, next) => {
  try {
    return res.json(
      aiChat.deleteConversation({ userId: req.user.id, publicId: req.params.id })
    );
  } catch (error) {
    return next(error);
  }
});

/** GET /api/ai/conversations/:id/messages */
router.get("/conversations/:id/messages", (req, res, next) => {
  try {
    return res.json(
      aiChat.listMessages({
        userId: req.user.id,
        publicId: req.params.id,
        query: req.query,
      })
    );
  } catch (error) {
    return next(error);
  }
});

export default router;
