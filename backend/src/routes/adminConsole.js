/**
 * Admin console API.
 *
 * Every route under /api/admin/console requires a real server-side admin
 * session (the legacy static ADMIN_TOKEN is never accepted here). Cookie-
 * authenticated writes additionally require CSRF/Origin protection. Role
 * checks are per route, not left to the frontend.
 */

import express from "express";
import {
  requireAdminSession,
  requireAdminCsrf,
  requirePasswordCurrent,
} from "../middleware/adminSession.js";
import {
  requireOwner,
  requirePermission,
} from "../middleware/adminRoles.js";
import * as adminPermissions from "../services/adminPermissions.js";
import { sessionCsrfToken } from "../services/adminAuth.js";
import * as tickets from "../services/adminTickets.js";
import { audit } from "../services/audit.js";
import { dashboard } from "../services/adminDashboard.js";
import * as adminMail from "../services/adminMail.js";
import * as adminManagement from "../services/adminManagement.js";
import * as adminSecurity from "../services/adminSecurity.js";
import * as adminSessions from "../services/adminSessions.js";
import * as adminImpersonation from "../services/adminImpersonation.js";
import * as emailAllowlist from "../services/emailAllowlist.js";
import aiAdminRoutes from "./aiAdmin.js";
import {
  applyImpersonation,
  requireImpersonation,
  requireImpersonationWritable,
} from "../middleware/impersonation.js";
import {
  impersonationCookie,
  clearImpersonationCookie,
} from "../middleware/adminSession.js";
import { hashIp } from "../utils/token.js";
import { AppError } from "../utils/errors.js";

const router = express.Router();

router.use(requireAdminSession);
// While an initial or Owner-reset password has not been changed, every
// console endpoint is closed — only /api/admin/auth/me, /change-password and
// /logout remain reachable for that restricted session.
router.use(requirePasswordCurrent);
// Resolve an optional impersonation cookie after the Owner session is proven
// valid, but before permission and CSRF checks so the target's grants and the
// impersonation CSRF digest are used for the rest of the request.
router.use(applyImpersonation);
router.use(requireImpersonationWritable);
router.use((req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  return requireAdminCsrf(req, res, next);
});

/**
 * Capabilities come from the live database via the permission service.
 * The UI receives a flat, stable key list; it never decides its own authority.
 */
router.get("/me", (req, res) => {
  return res.json({
    ok: true,
    admin: req.admin,
    // During impersonation the UI needs both identities: what is being shown
    // (target) and who really owns the session (actor).
    actor: req.actor ? req.actor : null,
    impersonation: req.impersonation ? req.impersonation : null,
    permissions: adminPermissions.effectivePermissionsForAdmin(req.admin.id),
    // Session-bound CSRF token re-issued to cookie-restored sessions (new tab,
    // restarted browser, cleared sessionStorage). Same-origin reads only (CORS);
    // useless without the session cookie. During impersonation this is derived
    // from the Owner session id, matching the impersonation CSRF digest.
    csrfToken: sessionCsrfToken(req.adminSession),
  });
});

router.get("/dashboard", requirePermission("dashboard.view"), (req, res) => {
  return res.json(dashboard(req.admin));
});

// --- Ticket management ----------------------------------------------------

router.get("/tickets", requirePermission("tickets.view"), (req, res, next) => {
  try {
    return res.json({ ok: true, ...tickets.listTickets(req.query) });
  } catch (error) {
    return next(error);
  }
});

router.get("/tickets/:reference", requirePermission("tickets.view"), (req, res, next) => {
  try {
    return res.json({ ok: true, ticket: tickets.getTicket(req.params.reference) });
  } catch (error) {
    return next(error);
  }
});

/** Internal notes and public replies are separately grantable capabilities. */
const requireTicketMessagePermission = (req, res, next) =>
  requirePermission(req.body?.visibility === "internal" ? "tickets.note" : "tickets.reply")(
    req,
    res,
    next
  );

router.post("/tickets/:reference/reply", requireTicketMessagePermission, (req, res, next) => {
  try {
    const visibility = req.body?.visibility === "internal" ? "internal" : "public";
    const result = tickets.addTicketMessage({
      reference: req.params.reference,
      adminId: req.admin.id,
      body: req.body?.body,
      visibility,
    });
    audit(req, visibility === "internal" ? "ticket_note" : "ticket_reply", {
      targetType: "ticket",
      targetId: req.params.reference,
      detail: { status: result.status, visibility },
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
});

router.patch("/tickets/:reference/status", requirePermission("tickets.close"), (req, res, next) => {
  try {
    const result = tickets.changeTicketStatus({
      reference: req.params.reference,
      status: req.body?.status,
      adminId: req.admin.id,
      note: req.body?.note,
    });
    if (result.changed) {
      audit(req, "ticket_status", {
        targetType: "ticket",
        targetId: req.params.reference,
        detail: { status: result.status },
      });
    }
    return res.json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
});

router.post("/tickets/:reference/reopen", requirePermission("tickets.close"), (req, res, next) => {
  try {
    const result = tickets.changeTicketStatus({
      reference: req.params.reference,
      status: "open",
      adminId: req.admin.id,
      note: "Reopened by administrator",
    });
    if (result.changed) {
      audit(req, "ticket_reopen", {
        targetType: "ticket",
        targetId: req.params.reference,
      });
    }
    return res.json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
});

// --- Email management -----------------------------------------------------

router.get("/mail", requirePermission("mail.view"), (req, res, next) => {
  try {
    return res.json(adminMail.mailOverview(req.query));
  } catch (error) {
    return next(error);
  }
});

router.patch("/mail/policy", requireOwner, requirePermission("mail.manage"), (req, res, next) => {
  try {
    const { before, after } = adminMail.updatePolicy(req.body, req.admin.id);
    audit(req, "email_policy_updated", {
      targetType: "email_policy",
      targetId: "1",
      detail: { before, after },
    });
    return res.json({ ok: true, policy: after });
  } catch (error) {
    return next(error);
  }
});

router.put("/mail/overrides", requireOwner, requirePermission("mail.manage"), (req, res, next) => {
  try {
    const override = adminMail.setOverride(req.body, req.admin.id);
    audit(req, "email_override_updated", {
      targetType: "email_policy",
      targetId: override.email,
      detail: { dailyLimit: override.daily_limit, cooldownSeconds: override.cooldown_seconds },
    });
    return res.json({ ok: true, override });
  } catch (error) {
    return next(error);
  }
});

router.delete("/mail/overrides/:email", requireOwner, requirePermission("mail.manage"), (req, res, next) => {
  try {
    const email = decodeURIComponent(req.params.email);
    const removed = adminMail.removeOverride(email);
    if (removed) {
      audit(req, "email_override_removed", { targetType: "email_policy", targetId: email });
    }
    return res.json({ ok: true, removed: removed > 0 });
  } catch (error) {
    return next(error);
  }
});

// --- Email domain allowlist ------------------------------------------------

router.get("/email-domains", requirePermission("email_domains.view"), (req, res, next) => {
  try {
    return res.json(emailAllowlist.listAllowedDomains());
  } catch (error) {
    return next(error);
  }
});

// Security-sensitive configuration: only a real Owner session may mutate the
// registration allowlist. Reads remain available to any console administrator.
router.post("/email-domains", requireOwner, requirePermission("email_domains.manage"), (req, res, next) => {
  try {
    const domain = emailAllowlist.addAllowedDomain({
      domain: req.body?.domain,
      adminId: req.admin.id ?? null,
    });
    audit(req, "email_domain_added", {
      targetType: "email_domain",
      targetId: domain.domain,
      detail: { domain: domain.domain },
    });
    return res.status(201).json({ ok: true, domain });
  } catch (error) {
    return next(error);
  }
});

router.delete("/email-domains/:domain", requireOwner, requirePermission("email_domains.manage"), (req, res, next) => {
  try {
    let raw = req.params.domain;
    try {
      raw = decodeURIComponent(req.params.domain);
    } catch {
      /* keep the raw segment; validation will reject malformed input */
    }
    const result = emailAllowlist.removeAllowedDomain({ domain: raw });
    audit(req, "email_domain_removed", {
      targetType: "email_domain",
      targetId: result.domain,
      detail: { domain: result.domain },
    });
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

// --- Users ----------------------------------------------------------------

router.get("/users", requirePermission("users.view"), (req, res, next) => {
  try {
    return res.json(adminManagement.listUsers(req.query));
  } catch (error) {
    return next(error);
  }
});

router.get("/users/:email/history", requirePermission("users.view"), (req, res, next) => {
  try {
    return res.json(adminManagement.userHistory(decodeURIComponent(req.params.email)));
  } catch (error) {
    return next(error);
  }
});

// --- Administrator management ---------------------------------------------
// Reads require `admins.view` (delegable). All writes remain Owner-only and
// additionally require the non-grantable `admins.manage` capability.

router.get("/admins", requirePermission("admins.view"), (req, res) => {
  const includeDeleted = req.query.includeDeleted === "1" || req.query.includeDeleted === "true";
  return res.json({
    ok: true,
    admins: adminManagement.listAdmins({ includeDeleted, actorId: req.admin.id }),
  });
});

router.get("/admins/:id", requirePermission("admins.view"), (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    return res.json({
      ok: true,
      admin: adminManagement.getAdminAccount({ id, actorId: req.admin.id }),
    });
  } catch (error) {
    return next(error);
  }
});

/** Owner-only permission management for one ordinary Admin. */
router.get("/admins/:id/permissions", requireOwner, (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    return res.json(
      adminPermissions.getAdminPermissions({ adminId: id, actorId: req.admin.id })
    );
  } catch (error) {
    return next(error);
  }
});

/**
 * Replaces the explicit grant set atomically. Both granting and revoking are
 * expressed by the desired `permissions` array; unknown and Owner-only keys
 * are rejected by the service before any row is written.
 */
router.put("/admins/:id/permissions", requireOwner, (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    const result = adminPermissions.replaceAdminPermissions({
      adminId: id,
      keys: req.body?.permissions,
      actorId: req.admin.id,
    });
    audit(req, "admin_permissions_changed", {
      targetType: "admin",
      targetId: id,
      detail: { granted: result.granted, revoked: result.revoked },
    });
    return res.json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
});

router.post("/admins", requireOwner, requirePermission("admins.manage"), async (req, res, next) => {
  try {
    const result = await adminManagement.addAdmin({
      email: req.body?.email,
      username: req.body?.username,
      displayName: req.body?.displayName,
      role: req.body?.role,
      password: req.body?.password,
      actorId: req.admin.id,
    });
    audit(req, "admin_created", {
      targetType: "admin",
      targetId: result.admin.id,
      detail: {
        email: result.admin.email,
        role: result.admin.role,
        mustChangePassword: true,
      },
    });
    res.set("Cache-Control", "no-store");
    // The Owner-chosen initial password is echoed exactly once here for
    // hand-over; it is stored only as a scrypt hash and never retrievable.
    return res.status(201).json({
      ok: true,
      admin: result.admin,
      initialPassword: result.initialPassword,
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/admins/:id/password", requireOwner, requirePermission("admins.manage"), async (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    const result = await adminManagement.resetAdministratorPassword({
      id,
      password: req.body?.password,
      actorId: req.admin.id,
    });
    res.set("Cache-Control", "no-store");
    return res.json({
      ok: true,
      admin: result.admin,
      temporaryPassword: result.temporaryPassword,
      sessionsRevoked: result.sessionsRevoked,
    });
  } catch (error) {
    return next(error);
  }
});

router.patch("/admins/:id/status", requireOwner, requirePermission("admins.manage"), (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    if (typeof req.body?.disabled !== "boolean") {
      throw new AppError("validation_failed", {
        status: 400,
        message: "A boolean disabled value is required.",
        fields: { disabled: "Provide true or false." },
      });
    }
    const admin = adminManagement.setAdministratorDisabled({
      id,
      disabled: req.body.disabled,
      actorId: req.admin.id,
    });
    audit(req, admin.disabled ? "admin_suspended" : "admin_restored", {
      targetType: "admin",
      targetId: id,
      detail: { email: admin.email, disabled: admin.disabled },
    });
    return res.json({ ok: true, admin });
  } catch (error) {
    return next(error);
  }
});

router.post("/admins/:id/sessions/revoke", requireOwner, requirePermission("admins.sessions.revoke"), (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    const result = adminManagement.revokeAdministratorSessions({
      id,
      actorId: req.admin.id,
    });
    audit(req, "admin_sessions_revoked", {
      targetType: "admin",
      targetId: id,
      detail: { sessionsRevoked: result.sessionsRevoked },
    });
    return res.json({ ok: true, sessionsRevoked: result.sessionsRevoked });
  } catch (error) {
    return next(error);
  }
});

router.patch("/admins/:id/role", requireOwner, requirePermission("admins.manage"), (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    const admin = adminManagement.changeAdminRole({
      id,
      role: req.body?.role,
      actorId: req.admin.id,
    });
    audit(req, "admin_role_changed", {
      targetType: "admin",
      targetId: id,
      detail: { role: admin.role },
    });
    return res.json({ ok: true, admin });
  } catch (error) {
    return next(error);
  }
});

router.delete("/admins/:id", requireOwner, requirePermission("admins.manage"), (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    const result = adminManagement.removeAdmin({ id, actorId: req.admin.id });
    if (result.removed) {
      audit(req, "admin_deleted", {
        targetType: "admin",
        targetId: id,
        detail: { softDeleted: true, sessionsRevoked: result.sessionsRevoked },
      });
    }
    return res.json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
});

// --- Secure impersonation (Owner only) ------------------------------------
// Starting requires a real Owner session, the owner-only capability and a
// fresh password check inside the service. The Owner's own session is never
// replaced; a separate short-lived cookie is issued for the impersonation.

router.post(
  "/admins/:id/impersonate",
  requireOwner,
  requirePermission("admins.impersonate"),
  async (req, res, next) => {
    try {
      const id = Number.parseInt(req.params.id, 10);
      const result = await adminImpersonation.startImpersonation({
        actorId: req.admin.id,
        ownerSessionId: req.adminSession?.session_id ?? null,
        targetId: id,
        password: req.body?.password,
        reason: req.body?.reason,
        readOnly: req.body?.readOnly === true,
        ipHash: hashIp(req.ip),
        userAgent: req.get("user-agent") || null,
      });
      res.set("Cache-Control", "no-store");
      res.set("Set-Cookie", impersonationCookie(result.token, result.expiresInSeconds));
      // The impersonation token is delivered only via the HttpOnly cookie.
      const { token: _cookieToken, ...safeResult } = result;
      return res.json({ ok: true, ...safeResult });
    } catch (error) {
      return next(error);
    }
  }
);

/**
 * Ends the active impersonation. Uses the request's impersonation context as
 * the authoritative id — never a client-supplied identifier.
 */
router.post("/impersonation/end", requireImpersonation, (req, res, next) => {
  try {
    const result = adminImpersonation.endImpersonation({
      impersonationId: req.impersonation.id,
      actorId: req.actor?.id ?? req.admin.id,
      ipHash: hashIp(req.ip),
      endReason: "manual",
    });
    res.set("Set-Cookie", clearImpersonationCookie());
    return res.json(result);
  } catch (error) {
    return next(error);
  }
});

/** Owner-only impersonation history with owner/target filters and pagination. */
router.get(
  "/impersonations",
  requireOwner,
  requirePermission("admins.impersonate"),
  (req, res, next) => {
    try {
      return res.json(adminImpersonation.listImpersonations(req.query, req.admin.id));
    } catch (error) {
      return next(error);
    }
  }
);

// --- Security history and session management ------------------------------

/**
 * Login history is intentionally not gated by `audit.view`: every Admin must
 * be able to review their own sign-ins and security events. The service
 * narrows ordinary Admins to their own id regardless of query parameters.
 */
router.get("/login-history", (req, res, next) => {
  try {
    return res.json(adminSecurity.listLoginHistory(req.query, req.admin.id));
  } catch (error) {
    return next(error);
  }
});

/**
 * Session list is self-scoped for ordinary Admins and Owner-scoped (all
 * administrators) for Owners. Status accepts active | revoked | expired | all.
 */
router.get("/sessions", (req, res, next) => {
  try {
    return res.json(adminSessions.listSessions(req.query, req.admin.id, req));
  } catch (error) {
    return next(error);
  }
});

/** Single-session revocation: Owner for any Admin, ordinary Admin for self. */
router.post("/sessions/:id/revoke", (req, res, next) => {
  try {
    return res.json(
      adminSessions.revokeSessionById({
        sessionId: req.params.id,
        actorId: req.admin.id,
        request: req,
      })
    );
  } catch (error) {
    return next(error);
  }
});

// --- Audit log ------------------------------------------------------------

router.get("/audit", requirePermission("audit.view"), (req, res, next) => {
  try {
    return res.json(adminManagement.listAudit(req.query, req.admin.id));
  } catch (error) {
    return next(error);
  }
});

// --- AI administration (Owner only) ---------------------------------------
// All authentication, password-current, impersonation and CSRF guards are
// inherited from this router; aiAdmin.js adds requireOwner + capability guards.
router.use("/ai", aiAdminRoutes);

/**
 * Failed high-risk writes are audited with a distinct action name so a failed
 * attempt can never be mistaken for a successful operation. Only a safe error
 * code is recorded — request bodies (which may contain passwords) are never
 * serialised into the audit table.
 */
const FAILURE_ACTIONS = [
  [/^\/tickets\/[^/]+\/(reply|status|reopen)$/, "ticket_change_failed"],
  [/^\/mail\/policy$/, "email_policy_update_failed"],
  [/^\/mail\/overrides(?:\/[^/]+)?$/, "email_override_change_failed"],
  [/^\/email-domains(?:\/[^/]+)?$/, "email_domain_change_failed"],
  [/^\/admins$/, "admin_created_failed"],
  [/^\/admins\/\d+\/permissions$/, "admin_permissions_changed_failed"],
  [/^\/admins\/\d+\/password$/, "admin_password_reset_failed"],
  [/^\/admins\/\d+\/status$/, "admin_status_changed_failed"],
  [/^\/admins\/\d+\/sessions\/revoke$/, "admin_sessions_revoked_failed"],
  [/^\/admins\/\d+\/role$/, "admin_role_changed_failed"],
  [/^\/admins\/\d+$/, "admin_deleted_failed"],
  [/admins\/\d+\/impersonate$/, "impersonation_start_failed"],
  [/^\/impersonation\/end$/, "impersonation_end_failed"],
  [/^\/sessions\/[^/]+\/revoke$/, "admin_session_revoked_failed"],
  [/^\/ai\//, "ai_change_failed"],
];

/**
 * Maps a failed write back to the entity it was aimed at. A numeric fragment
 * is NOT a safe default: ticket references and session digests also contain
 * digits, so each path family is matched explicitly.
 */
function failureTarget(req) {
  const path = req.path;
  const adminMatch = path.match(/^\/admins\/(\d+)/);
  if (adminMatch) return { targetType: "admin", targetId: adminMatch[1] };
  if (path === "/admins") return { targetType: "admin", targetId: null };
  const ticketMatch = path.match(/^\/tickets\/([^/]+)/);
  if (ticketMatch) {
    let reference = ticketMatch[1];
    try {
      reference = decodeURIComponent(reference);
    } catch {
      /* keep raw segment */
    }
    return { targetType: "ticket", targetId: reference };
  }
  if (path === "/mail/policy") return { targetType: "email_policy", targetId: "1" };
  if (path.startsWith("/mail/overrides")) {
    let email = null;
    try {
      email = decodeURIComponent(path.slice("/mail/overrides".length).replace(/^\//, "")) || null;
    } catch {
      email = null;
    }
    return { targetType: "email_policy", targetId: email };
  }
  if (path.startsWith("/email-domains")) {
    let domain = null;
    try {
      domain = decodeURIComponent(path.slice("/email-domains".length).replace(/^\//, "")) || null;
    } catch {
      domain = null;
    }
    return { targetType: "email_domain", targetId: domain };
  }
  if (path === "/impersonation/end") {
    return {
      targetType: "admin",
      targetId: req.impersonation?.targetAdminId ?? null,
    };
  }
  const sessionMatch = path.match(/^\/sessions\/([^/]+)\/revoke$/);
  if (sessionMatch) return { targetType: "session", targetId: sessionMatch[1] };
  if (path.startsWith("/ai/")) {
    const providerMatch = path.match(/^\/ai\/providers\/(\d+)/);
    if (providerMatch) return { targetType: "ai_provider", targetId: providerMatch[1] };
    const modelMatch = path.match(/^\/ai\/models\/(\d+)/);
    if (modelMatch) return { targetType: "ai_model", targetId: modelMatch[1] };
    if (path === "/ai/settings") return { targetType: "ai_settings", targetId: "default" };
    const quotaMatch = path.match(/^\/ai\/users\/(\d+)\/quota-adjustments$/);
    if (quotaMatch) return { targetType: "ai_user_quota", targetId: quotaMatch[1] };
    const policyUserMatch = path.match(/^\/ai\/quota\/users\/(\d+)(?:\/|$)/);
    if (policyUserMatch) return { targetType: "ai_user_quota", targetId: policyUserMatch[1] };
    if (path.startsWith("/ai/quota")) return { targetType: "ai_quota_settings", targetId: "default" };
    const articleMatch = path.match(/^\/ai\/knowledge\/articles\/(\d+)/);
    if (articleMatch) return { targetType: "ai_knowledge_article", targetId: articleMatch[1] };
    if (path.startsWith("/ai/knowledge")) return { targetType: "ai_knowledge_article", targetId: null };
    const ruleMatch = path.match(/^\/ai\/scope-rules\/(\d+)/);
    if (ruleMatch) return { targetType: "ai_scope_rule", targetId: ruleMatch[1] };
    if (path.startsWith("/ai/scope-rules")) return { targetType: "ai_scope_rule", targetId: null };
    if (path.startsWith("/ai/support/prompt")) return { targetType: "ai_support_prompt", targetId: "support_prompt" };
    return { targetType: "ai_settings", targetId: null };
  }
  return { targetType: null, targetId: null };
}

router.use((error, req, _res, next) => {
  if (req.admin?.id != null && !["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    const match = FAILURE_ACTIONS.find(([pattern]) => pattern.test(req.path));
    if (match) {
      try {
        // Use audit(req, ...) so an impersonated failure keeps the REAL Owner
        // as actor and records the effective target via the audit context.
        const target = failureTarget(req);
        audit(req, match[1], {
          ...target,
          outcome: "failure",
          detail: { error: typeof error?.code === "string" ? error.code : "unknown" },
        });
      } catch {
        // Auditing must never replace the original API error.
      }
    }
  }
  return next(error);
});

export default router;
