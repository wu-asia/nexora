import express from "express";
import { config } from "../config/index.js";
import { rateLimit } from "../middleware/rateLimit.js";
import { requireUserSession, requireUserCsrf } from "../middleware/userSession.js";
import { requireTurnstile } from "../middleware/turnstile.js";
import * as userAuth from "../services/userAuth.js";
import * as userTickets from "../services/userTickets.js";
import { hashIp } from "../utils/token.js";

/**
 * Registered user account + personal tickets API, mounted at /api/user.
 * Every route requires a valid user session; writes additionally require CSRF.
 * Ownership is enforced inside the ticket service SQL, never on the client.
 */

const router = express.Router();

router.use(requireUserSession);
router.use((req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  return requireUserCsrf(req, res, next);
});

const ipOf = (req) => hashIp(req.ip);

const ticketCreateLimit = rateLimit({
  keyOf: (req) =>
    `user-ticket-create:${req.user.id}:${config.userTicketRateLimitWindowSeconds}`,
  limit: config.userTicketRateLimitPerUser,
  windowSeconds: config.userTicketRateLimitWindowSeconds,
  message: "You have submitted several tickets in a short time. Please wait before trying again.",
});

/** GET /api/user/profile */
router.get("/profile", (req, res, next) => {
  try {
    return res.json({ ok: true, user: userAuth.getProfile(req.user.id) });
  } catch (error) {
    return next(error);
  }
});

/** PATCH /api/user/profile — display name only; email is not client-changeable. */
router.patch("/profile", (req, res, next) => {
  try {
    const user = userAuth.updateProfile({
      userId: req.user.id,
      displayName: req.body?.displayName,
      ipHash: ipOf(req),
    });
    return res.json({ ok: true, user });
  } catch (error) {
    return next(error);
  }
});

/** GET /api/user/tickets — the caller's own ticket history. */
router.get("/tickets", (req, res, next) => {
  try {
    return res.json(userTickets.listUserTickets({ user: req.user, query: req.query }));
  } catch (error) {
    return next(error);
  }
});

/** POST /api/user/tickets — submit a ticket owned by the signed-in account. */
router.post("/tickets", ticketCreateLimit, requireTurnstile("ticket_submit"), (req, res, next) => {
  try {
    const result = userTickets.createUserTicket({
      user: req.user,
      payload: req.body,
      ipHash: ipOf(req),
      userAgent: (req.get("user-agent") || "").slice(0, 512) || null,
    });
    return res.status(201).json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
});

/** GET /api/user/tickets/:id — reference or numeric id, ownership in SQL. */
router.get("/tickets/:id", (req, res, next) => {
  try {
    return res.json(userTickets.getUserTicket({ user: req.user, id: req.params.id }));
  } catch (error) {
    return next(error);
  }
});

/** POST /api/user/tickets/:id/replies — reply to an owned ticket. */
router.post("/tickets/:id/replies", (req, res, next) => {
  try {
    const result = userTickets.replyToUserTicket({
      user: req.user,
      id: req.params.id,
      payload: req.body,
    });
    return res.status(201).json(result);
  } catch (error) {
    return next(error);
  }
});

export default router;
