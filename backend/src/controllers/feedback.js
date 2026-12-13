import { config } from "../config/index.js";
import * as support from "../services/support.js";
import { hashIp, issueFormToken, verifyFormToken } from "../utils/token.js";

/**
 * Visitor-facing feedback endpoints.
 *
 * Controllers do four things and nothing else: read the request, call one
 * service function, pick a status code, format JSON. All decisions about what
 * is allowed live in the service layer.
 */

/**
 * GET /api/feedback/token
 * Issues a signed timestamp bound to the "feedback" purpose. The form sends
 * it back on submit so an instant bot POST is rejected.
 */
export function issueToken(_req, res) {
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, token: issueFormToken(Date.now(), "feedback") });
}

/**
 * POST /api/feedback
 *
 * Body: { type, title, description, name?, email?, website?, formToken, emailProofToken? }
 *
 * Responses:
 *   201 { ok, reference, accessToken, ticket }   ticket created
 *   201 { ok, reference: null }                  honeypot hit (silently dropped)
 *   400 { ok:false, error, fields }              validation failure
 *   429                                          rate limited
 */
export function submitFeedback(req, res, next) {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};

    // Layer 1 — honeypot. Checked before the token so a bot that fills every
    // field still gets the same 201 it would get from a real submission.
    const honeypot = typeof body.website === "string" ? body.website.trim() : "";

    const tokenCheck = verifyFormToken(body.formToken, Date.now(), "feedback");
    if (!tokenCheck.ok) {
      const expired = tokenCheck.reason === "expired";
      return res.status(400).json({
        ok: false,
        error: "invalid_submission",
        message: expired
          ? "This form has expired. Please reload the page and try again."
          : "Submission rejected. Please reload the page and try again.",
      });
    }

    const result = support.createFeedback(
      { ...body, website: honeypot },
      {
        ipHash: hashIp(req.ip),
        userAgent: (req.get("user-agent") || "").slice(0, 512) || null,
      }
    );

    if (!result.stored) {
      // Honeypot: indistinguishable from success, nothing written.
      return res.status(201).json({ ok: true });
    }

    return res.status(201).json({
      ok: true,
      reference: result.reference,
      // Shown once. The server keeps only a SHA-256 digest of this value.
      accessToken: result.accessToken,
      ticket: result.ticket,
    });
  } catch (error) {
    return next(error);
  }
}

/**
 * POST /api/feedback/lookup
 *
 * Body: { reference, accessToken }
 *
 * The credential travels in the body rather than the URL so it never lands in
 * access logs, proxy caches, browser history or a Referer header.
 *
 * A wrong reference and a wrong token both answer the same 404.
 */
export function lookupFeedback(req, res, next) {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};

    const ticket = support.lookupFeedback({
      reference: body.reference,
      accessToken: body.accessToken,
    });

    return res.json({ ok: true, ticket });
  } catch (error) {
    return next(error);
  }
}

/**
 * POST /api/feedback/reply
 *
 * Body: { reference, accessToken, body }
 * Adds a visitor message to their own thread.
 */
export function replyToFeedback(req, res, next) {
  try {
    const body = req.body && typeof req.body === "object" ? req.body : {};

    const result = support.addVisitorReply({
      reference: body.reference,
      accessToken: body.accessToken,
      payload: body,
    });

    return res.status(201).json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
}

/**
 * Metadata for the form: the type vocabulary and the field limits.
 * The frontend uses this to render labels and counters, and to mirror the
 * server limits exactly instead of duplicating magic numbers.
 */
export function feedbackMeta(_req, res) {
  res.json({
    ok: true,
    types: [
      { value: "bug", label: "Bug report", description: "Something is broken or behaves incorrectly." },
      { value: "feature", label: "Feature request", description: "An idea for something new or improved." },
      { value: "question", label: "Question", description: "You need information or help." },
      { value: "other", label: "Something else", description: "Anything that does not fit above." },
    ],
    limits: {
      title: { min: 4, max: 140 },
      description: { min: 20, max: 5000 },
      reply: { min: 1, max: 5000 },
      name: { min: 2, max: 80 },
    },
    site: { publicOrigin: config.publicOrigin },
  });
}
