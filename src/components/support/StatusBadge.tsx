import type { TicketStatus } from "../../api/feedback";
import { TICKET_STATUS_LABELS } from "../../lib/ticketFormat";

const STYLES: Record<TicketStatus, string> = {
  new: "bg-brand-50 text-brand-700 ring-brand-200",
  open: "bg-amber-50 text-amber-700 ring-amber-200",
  waiting: "bg-violet-50 text-violet-700 ring-violet-200",
  resolved: "bg-green-50 text-green-700 ring-green-200",
  closed: "bg-slate-100 text-slate-600 ring-slate-200",
};

export default function StatusBadge({ status }: { status: TicketStatus }) {
  return (
    <span
      className={`inline-flex items-center rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ${STYLES[status]}`}
    >
      {TICKET_STATUS_LABELS[status]}
    </span>
  );
}
