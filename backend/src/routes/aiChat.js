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

/**
 * POST /api/ai/chat/stream — one turn over Server-Sent Events (Phase 16).
 * Enabled only when AI_CHAT_STREAM_ENABLED=true. The response uses
 * text/event-stream with the event set: message_start, content_delta,
 * first_delta, message_complete, cancelled, error. Validation failures that
 * happen before any event is sent still answer as plain JSON errors.
 */
router.post("/chat/stream", chatRateLimit, async (req, res, next) => {
  const controller = new AbortController();
  let sseOpened = false;
  const openSse = () => {
    res.status(200).set({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    res.flushHeaders?.();
    sseOpened = true;
  };
  const send = (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  // Client disconnects (stop button, tab close) cancel the upstream call.
  // Regression note (2027-01-01 production finding): on Node >= 15,
  // IncomingMessage "close" fires when the request *body* finishes parsing —
  // NOT only on socket termination — so req.on("close") aborts healthy
  // streams ~immediately. The response "close" event fires on real socket
  // termination (and after we finish, excluded by the writableEnded guard).
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });

  try {
    const result = await aiChat.chatStream({
      user: req.user,
      payload: req.body,
      ipHash: hashIp(req.ip),
      signal: controller.signal,
      onEvent: (event) => {
        if (!sseOpened) openSse();
        send(event.type, event.data);
      },
    });
    if (!sseOpened) openSse();
    send("done", { ok: true, cancelled: result.cancelled === true, truncated: result.truncated === true });
    return res.end();
  } catch (error) {
    if (sseOpened) {
      send("error", {
        code: error.streamDetails?.code ?? error.code ?? "AI_INTERNAL_ERROR",
        message: error.message ?? "An internal AI error occurred.",
        retryable: error.streamDetails?.retryable ?? false,
        ambiguous: error.streamDetails?.ambiguous ?? false,
      });
      return res.end();
    }
    return next(error);
  }
});

/** GET /api/ai/chat/quota — server-authoritative quota for the chat panel. */
router.get("/chat/quota", (req, res, next) => {
  try {
    return res.json(aiChat.getMyQuota({ user: req.user }));
  } catch (error) {
    return next(error);
  }
});

/**
 * GET /api/ai/chat/requests/:requestId/status — recovery lookup (Phase 16).
 * Lets the frontend decide whether a manual retry may resend: completed
 * results are fetched from the conversation, ambiguous (pending) requests
 * must never be resent.
 */
router.get("/chat/requests/:requestId/status", (req, res, next) => {
  try {
    return res.json(
      aiChat.getChatRequestStatus({ userId: req.user.id, requestId: req.params.requestId })
    );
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
