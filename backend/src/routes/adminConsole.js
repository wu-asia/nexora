/**
 * Admin console API.
 *
 * Every route under /api/admin/console requires a real server-side session
 * (or the explicit break-glass bearer token). Cookie-authenticated writes
 * additionally require CSRF protection. Role checks are per route, not left
 * to the frontend.
 */

import express from "express";
import {
  requireAdminSession,
  requireAdminCsrf,
} from "../middleware/adminSession.js";
import { requireOwner } from "../middleware/adminRoles.js";
import * as tickets from "../services/adminTickets.js";
import { audit } from "../services/audit.js";
import { dashboard } from "../services/adminDashboard.js";
import * as adminMail from "../services/adminMail.js";
import * as adminManagement from "../services/adminManagement.js";

const router = express.Router();

router.use(requireAdminSession);
router.use((req, res, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  return requireAdminCsrf(req, res, next);
});

/** Capabilities are computed server-side; the UI must not invent permissions. */
function permissionsFor(role) {
  if (role === "owner") {
    return {
      tickets: ["read", "reply", "note", "status"],
      users: ["read"],
      mail: ["read", "write"],
      admins: ["read", "write"],
      audit: ["read"],
    };
  }
  return {
    tickets: ["read", "reply", "note", "status"],
    users: ["read"],
    mail: ["read"],
    admins: [],
    audit: [],
  };
}

router.get("/me", (req, res) => {
  return res.json({
    ok: true,
    admin: req.admin,
    permissions: permissionsFor(req.admin.role),
  });
});

router.get("/dashboard", (_req, res) => {
  return res.json(dashboard());
});

// --- Ticket management ----------------------------------------------------

router.get("/tickets", (req, res, next) => {
  try {
    return res.json(tickets.listTickets(req.query));
  } catch (error) {
    return next(error);
  }
});

router.get("/tickets/:reference", (req, res, next) => {
  try {
    return res.json({ ok: true, ticket: tickets.getTicket(req.params.reference) });
  } catch (error) {
    return next(error);
  }
});

router.post("/tickets/:reference/reply", (req, res, next) => {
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

router.patch("/tickets/:reference/status", (req, res, next) => {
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

router.post("/tickets/:reference/reopen", (req, res, next) => {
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

router.get("/mail", (req, res, next) => {
  try {
    return res.json(adminMail.mailOverview(req.query));
  } catch (error) {
    return next(error);
  }
});

router.patch("/mail/policy", requireOwner, (req, res, next) => {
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

router.put("/mail/overrides", requireOwner, (req, res, next) => {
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

router.delete("/mail/overrides/:email", requireOwner, (req, res, next) => {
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

// --- Users ----------------------------------------------------------------

router.get("/users", (req, res, next) => {
  try {
    return res.json(adminManagement.listUsers(req.query));
  } catch (error) {
    return next(error);
  }
});

router.get("/users/:email/history", (req, res, next) => {
  try {
    return res.json(adminManagement.userHistory(decodeURIComponent(req.params.email)));
  } catch (error) {
    return next(error);
  }
});

// --- Administrator management (owner only) --------------------------------

router.get("/admins", requireOwner, (_req, res) => {
  return res.json({ ok: true, admins: adminManagement.listAdmins() });
});

router.post("/admins", requireOwner, (req, res, next) => {
  try {
    const admin = adminManagement.addAdmin(req.body || {});
    audit(req, "admin_created", {
      targetType: "admin",
      targetId: admin.id,
      detail: { email: admin.email, role: admin.role },
    });
    return res.status(201).json({ ok: true, admin });
  } catch (error) {
    return next(error);
  }
});

router.patch("/admins/:id/role", requireOwner, (req, res, next) => {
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

router.delete("/admins/:id", requireOwner, (req, res, next) => {
  try {
    const id = Number.parseInt(req.params.id, 10);
    const result = adminManagement.removeAdmin({ id, actorId: req.admin.id });
    if (result.removed) {
      audit(req, "admin_deleted", { targetType: "admin", targetId: id });
    }
    return res.json({ ok: true, ...result });
  } catch (error) {
    return next(error);
  }
});

// --- Audit log ------------------------------------------------------------

router.get("/audit", requireOwner, (req, res, next) => {
  try {
    return res.json(adminManagement.listAudit(req.query));
  } catch (error) {
    return next(error);
  }
});

export default router;
