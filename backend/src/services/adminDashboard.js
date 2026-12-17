import { getDb } from "../database/index.js";
import * as feedbackRepo from "../repositories/feedback.js";
import * as codeRepo from "../repositories/verificationCodes.js";
import * as adminRepo from "../repositories/admins.js";

/** Aggregate read model for the console landing page. */
export function dashboard(actor = null) {
  const tickets = feedbackRepo.getStats();
  const mail = codeRepo.sendLogStats();
  const todayTickets = getDb()
    .prepare("SELECT COUNT(*) AS n FROM feedback WHERE created_at >= datetime('now', 'start of day')")
    .get().n;

  return {
    ok: true,
    tickets: {
      total: tickets.total,
      new: tickets.byStatus.new,
      open: tickets.byStatus.open,
      waiting: tickets.byStatus.waiting,
      resolved: tickets.byStatus.resolved,
      closed: tickets.byStatus.closed,
      unread: tickets.unread,
      today: todayTickets,
      last7Days: tickets.last7Days,
    },
    mail: {
      total: mail.total || 0,
      sent: mail.sent || 0,
      failed: mail.failed || 0,
      today: mail.today || 0,
      failedToday: mail.failedToday || 0,
    },
    // The dashboard is available with a much narrower permission than the
    // audit page. Never surface another administrator's activity here.
    recentActivity: adminRepo
      .listAudit({ limit: 10, adminId: actor?.role === "owner" ? null : actor?.id ?? null })
      .map((entry) => ({
        id: entry.id,
        actor: entry.username || entry.admin_email || "System",
        action: entry.action,
        targetType: entry.target_type,
        targetId: entry.target_id,
        at: entry.created_at,
      })),
  };
}
