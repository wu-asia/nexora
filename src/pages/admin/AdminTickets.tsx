import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  adminTicket,
  adminTicketReopen,
  adminTicketReply,
  adminTicketStatus,
  adminTickets,
  type TicketDetail,
  type TicketSummary,
} from "../../api/admin";

const STATUSES = ["new", "open", "waiting", "resolved", "closed"];
const TYPES = ["bug", "feature", "question", "other"];

export default function AdminTickets() {
  const [tickets, setTickets] = useState<TicketSummary[]>([]);
  const [filters, setFilters] = useState({ status: "", type: "", search: "" });
  const [selected, setSelected] = useState<string | null>(null);
  const [detail, setDetail] = useState<TicketDetail | null>(null);
  const [body, setBody] = useState("");
  const [visibility, setVisibility] = useState<"public" | "internal">("public");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const inFlight = useRef(false);

  function load() {
    const query = new URLSearchParams();
    if (filters.status) query.set("status", filters.status);
    if (filters.type) query.set("type", filters.type);
    if (filters.search) query.set("search", filters.search);
    adminTickets(query.toString() ? `?${query}` : "").then((result) => {
      if (result.ok) setTickets(result.tickets);
      else setError(result.message);
    });
  }

  useEffect(load, []);

  function open(reference: string) {
    setSelected(reference);
    setError("");
    adminTicket(reference).then((result) => {
      if (result.ok) setDetail(result.ticket);
      else setError(result.message);
    });
  }

  async function submitReply(event: FormEvent) {
    event.preventDefault();
    if (!selected || inFlight.current || !body.trim()) return;
    inFlight.current = true;
    setError("");
    setNotice("");
    const result = await adminTicketReply(selected, body, visibility);
    inFlight.current = false;
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setBody("");
    setNotice(visibility === "internal" ? "内部备注已保存。" : "客服回复已发送。");
    open(selected);
    load();
  }

  async function changeStatus(status: string) {
    if (!selected || inFlight.current) return;
    inFlight.current = true;
    const result = await adminTicketStatus(selected, status);
    inFlight.current = false;
    if (!result.ok) setError(result.message);
    else {
      setNotice("工单状态已更新。");
      open(selected);
      load();
    }
  }

  async function reopen() {
    if (!selected || inFlight.current) return;
    inFlight.current = true;
    const result = await adminTicketReopen(selected);
    inFlight.current = false;
    if (!result.ok) setError(result.message);
    else {
      setNotice("工单已重新打开。");
      open(selected);
      load();
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">工单管理</h1>
      {error && <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">{error}</p>}
      {notice && <p className="rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-200">{notice}</p>}

      <div className="flex flex-wrap gap-2 rounded-xl border border-slate-800 bg-slate-900 p-4">
        <input
          aria-label="搜索工单"
          placeholder="编号 / 标题 / 邮箱"
          value={filters.search}
          onChange={(event) => setFilters({ ...filters, search: event.target.value })}
          className="min-w-48 flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        />
        <select
          aria-label="状态筛选"
          value={filters.status}
          onChange={(event) => setFilters({ ...filters, status: event.target.value })}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        >
          <option value="">全部状态</option>
          {STATUSES.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <select
          aria-label="分类筛选"
          value={filters.type}
          onChange={(event) => setFilters({ ...filters, type: event.target.value })}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        >
          <option value="">全部分类</option>
          {TYPES.map((item) => <option key={item} value={item}>{item}</option>)}
        </select>
        <button type="button" onClick={load} className="rounded-lg bg-brand-500 px-4 py-2 text-sm">筛选</button>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)]">
        <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
          {tickets.length === 0 ? (
            <p className="p-5 text-sm text-slate-400">没有符合条件的工单。</p>
          ) : (
            <ul className="divide-y divide-slate-800">
              {tickets.map((ticket) => (
                <li key={ticket.reference}>
                  <button
                    type="button"
                    onClick={() => open(ticket.reference)}
                    className={`w-full p-4 text-left hover:bg-slate-800 ${selected === ticket.reference ? "bg-slate-800" : ""}`}
                  >
                    <div className="flex justify-between gap-2 text-sm">
                      <span className="font-medium">{ticket.title}</span>
                      <span className="shrink-0 text-xs text-brand-300">{ticket.status}</span>
                    </div>
                    <p className="mt-1 text-xs text-slate-400">
                      {ticket.reference} · {ticket.contact_email || "匿名"} · {ticket.updated_at}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
          {!detail ? (
            <p className="text-sm text-slate-400">选择左侧工单查看详情。</p>
          ) : (
            <div className="space-y-5">
              <div>
                <h2 className="text-lg font-semibold">{detail.title}</h2>
                <p className="mt-1 text-xs text-slate-400">
                  {detail.reference} · {detail.type} · {detail.status} · 创建于 {detail.createdAt}
                </p>
              </div>
              <div className="rounded-lg bg-slate-800/60 p-3 text-sm">
                <p className="mb-1 text-xs text-slate-400">问题描述</p>
                {detail.description}
              </div>

              <div className="max-h-72 space-y-3 overflow-y-auto">
                {detail.thread.map((entry) => (
                  <div
                    key={entry.id}
                    className={`rounded-lg border p-3 text-sm ${
                      entry.visibility === "internal"
                        ? "border-amber-500/40 bg-amber-500/10"
                        : "border-slate-700 bg-slate-800/40"
                    }`}
                  >
                    <p className="mb-1 text-xs text-slate-400">
                      {entry.authorName || entry.author} · {entry.visibility === "internal" ? "仅内部可见" : "用户可见"} · {entry.createdAt}
                    </p>
                    {entry.body}
                  </div>
                ))}
              </div>

              <form onSubmit={submitReply} className="space-y-3">
                <textarea
                  aria-label="回复内容"
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  rows={4}
                  placeholder="输入回复或内部备注"
                  className="w-full rounded-lg border border-slate-700 bg-slate-800 p-3 text-sm"
                />
                <div className="flex flex-wrap items-center gap-3">
                  <select
                    aria-label="回复可见性"
                    value={visibility}
                    onChange={(event) => setVisibility(event.target.value as "public" | "internal")}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
                  >
                    <option value="public">客服回复（用户可见）</option>
                    <option value="internal">内部备注（用户不可见）</option>
                  </select>
                  <button
                    type="submit"
                    disabled={inFlight.current || !body.trim()}
                    className="rounded-lg bg-brand-500 px-4 py-2 text-sm disabled:opacity-60"
                  >
                    发送
                  </button>
                </div>
              </form>

              <div className="flex flex-wrap items-center gap-2 border-t border-slate-800 pt-4">
                <label className="text-sm text-slate-400" htmlFor="ticket-status">状态</label>
                <select
                  id="ticket-status"
                  value={detail.status}
                  onChange={(event) => changeStatus(event.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
                >
                  {STATUSES.map((status) => <option key={status} value={status}>{status}</option>)}
                </select>
                {detail.status === "closed" && (
                  <button type="button" onClick={reopen} className="rounded-lg border border-slate-700 px-3 py-2 text-sm">
                    重新打开
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
