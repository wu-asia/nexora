import type { FeedbackType, TicketStatus } from "../api/feedback";

/** Labels mirror backend/src/config/constants.js, translated for visitors. */
export const TICKET_STATUS_LABELS: Record<TicketStatus, string> = {
  new: "新工单",
  open: "处理中",
  waiting: "等待你的回复",
  resolved: "已解决",
  closed: "已关闭",
};

export const FEEDBACK_TYPE_LABELS: Record<FeedbackType, string> = {
  bug: "问题报告",
  feature: "功能建议",
  question: "咨询问题",
  other: "其他",
};

/**
 * Backend timestamps are UTC strings like `2026-12-06 12:00:00`.
 * Parsing them explicitly avoids the browser interpreting them as local time.
 */
export function formatTicketTime(value: string | null | undefined): string {
  if (!value) return "—";
  const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/** The API keeps anonymous tickets, but this frontend always asks for email. */
export function canVisitorReply(status: TicketStatus): boolean {
  return status !== "closed";
}
