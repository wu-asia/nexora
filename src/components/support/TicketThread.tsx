import { MessageSquare, ShieldCheck, UserRound } from "lucide-react";
import type { TicketThreadEntry } from "../../api/feedback";
import { formatTicketTime } from "../../lib/ticketFormat";

const AUTHOR_LABELS: Record<TicketThreadEntry["author"], string> = {
  visitor: "You",
  admin: "Support",
  system: "System",
};

function AuthorIcon({ author }: { author: TicketThreadEntry["author"] }) {
  if (author === "admin") return <ShieldCheck className="h-4 w-4" />;
  if (author === "system") return <MessageSquare className="h-4 w-4" />;
  return <UserRound className="h-4 w-4" />;
}

export default function TicketThread({ entries }: { entries: TicketThreadEntry[] }) {
  if (entries.length === 0) {
    return (
      <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-6 text-center text-sm text-slate-500">
        No messages yet.
      </p>
    );
  }

  return (
    <ol className="space-y-4">
      {entries.map((entry) => {
        const isAdmin = entry.author === "admin";
        return (
          <li
            key={entry.id}
            className={`rounded-xl border p-4 ${
              isAdmin
                ? "border-brand-200 bg-brand-50/50"
                : "border-slate-200 bg-white"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span
                className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
                  isAdmin ? "text-brand-700" : "text-slate-600"
                }`}
              >
                <AuthorIcon author={entry.author} />
                {AUTHOR_LABELS[entry.author]}
                {isAdmin && entry.authorName ? ` · ${entry.authorName}` : ""}
              </span>
              <time className="text-[11px] text-slate-400">
                {formatTicketTime(entry.createdAt)}
              </time>
            </div>
            <p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed text-slate-700">
              {entry.body}
            </p>
          </li>
        );
      })}
    </ol>
  );
}
