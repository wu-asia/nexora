import express from "express";
import { config } from "../config/index.js";
import { getDb } from "../database/index.js";
import { validateContact } from "../utils/validate.js";
import {
  verifyFormToken,
  verifyEmailProofToken,
  hashIp,
  issueFormToken,
} from "../utils/token.js";
import { rateLimit } from "../middleware/rateLimit.js";

const router = express.Router();

/**
 * GET /api/contact/token
 * Hands the form a signed timestamp so the server can tell a real
 * human-paced submission from an instant bot POST.
 */
router.get("/token", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, token: issueFormToken(Date.now(), "contact") });
});

/**
 * POST /api/contact
 *
 * Layered defences, cheapest first:
 *  1. rate limit per client IP (and a global ceiling)
 *  2. honeypot field — filled means automated; answer 201 and discard
 *  3. signed form token — rejects instant or stale submissions
 *  4. strict validation of every field
 *  5. signed email proof — the address must have passed verification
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
      const tokenCheck = verifyFormToken(body.formToken, Date.now(), "contact");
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

      // 3. Field validation. Validation also normalises the address so the
      //    proof is checked against exactly the value that will be stored.
      const result = validateContact(body);
      if (!result.ok) {
        return res.status(400).json({
          ok: false,
          error: "validation_failed",
          fields: result.fields,
        });
      }

      // 4. Server-side email proof. The client's UI state is never trusted:
      //    the only accepted evidence is a signed token bound to this address.
      const rawProof = body.emailProofToken;
      if (typeof rawProof !== "string" || !rawProof.trim()) {
        return res.status(400).json({
          ok: false,
          error: "email_verification_required",
          message: "Please verify your email address before sending a message.",
        });
      }

      const proof = verifyEmailProofToken(rawProof.trim(), result.value.email);
      if (!proof.ok) {
        const expired = proof.reason === "expired";
        return res.status(400).json({
          ok: false,
          error: expired ? "email_verification_expired" : "email_verification_invalid",
          message: expired
            ? "Email verification has expired. Please verify your email again."
            : "Email verification is invalid. Please verify your email again.",
        });
      }

      // 5. Persist. The IP is stored only as a salted hash.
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
