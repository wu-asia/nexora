import express from "express";
import { config } from "../config.js";
import { getDb } from "../db/index.js";
import { validateContact } from "../lib/validate.js";
import { verifyFormToken, hashIp, issueFormToken } from "../lib/token.js";
import { rateLimit } from "../middleware/rateLimit.js";

const router = express.Router();

/**
 * GET /api/contact/token
 * Hands the form a signed timestamp so the server can tell a real
 * human-paced submission from an instant bot POST.
 */
router.get("/token", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, token: issueFormToken() });
});

/**
 * POST /api/contact
 *
 * Layered defences, cheapest first:
 *  1. rate limit per client IP (and a global ceiling)
 *  2. honeypot field — filled means automated; answer 201 and discard
 *  3. signed form token — rejects instant or stale submissions
 *  4. strict validation of every field
 */
router.post(
  "/",
  rateLimit({
    keyOf: (req) => `contact:ip:${hashIp(req.ip)}:${config.rateLimitIpWindowSeconds}`,
    limit: config.rateLimitPerIp,
    windowSeconds: config.rateLimitIpWindowSeconds,
  }),
  rateLimit({
    keyOf: () => `contact:global:${config.rateLimitGlobalWindowSeconds}`,
    limit: config.rateLimitGlobal,
    windowSeconds: config.rateLimitGlobalWindowSeconds,
  }),
  (req, res, next) => {
    try {
      const body = req.body && typeof req.body === "object" ? req.body : {};

      // 1. Honeypot. Real users never see this field.
      if (typeof body.website === "string" && body.website.trim() !== "") {
        return res.status(201).json({ ok: true });
      }

      // 2. Submission timing.
      const tokenCheck = verifyFormToken(body.formToken);
      if (!tokenCheck.ok) {
        const message =
          tokenCheck.reason === "expired"
            ? "Your session expired. Please reload the page and try again."
            : "Submission rejected. Please reload the page and try again.";
        return res.status(400).json({
          ok: false,
          error: "invalid_submission",
          message,
        });
      }

      // 3. Field validation.
      const result = validateContact(body);
      if (!result.ok) {
        return res.status(400).json({
          ok: false,
          error: "validation_failed",
          fields: result.fields,
        });
      }

      // 4. Persist. The IP is stored only as a salted hash.
      const userAgent = (req.get("user-agent") || "").slice(0, 512);

      const info = getDb()
        .prepare(
          `INSERT INTO contact_messages
             (name, email, service, subject, message, ip_hash, user_agent)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          result.value.name,
          result.value.email,
          result.value.service,
          result.value.subject,
          result.value.message,
          hashIp(req.ip),
          userAgent || null
        );

      return res.status(201).json({ ok: true, id: Number(info.lastInsertRowid) });
    } catch (error) {
      return next(error);
    }
  }
);

export default router;
