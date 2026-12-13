import { useEffect, useState } from "react";
import { adminUserHistory, adminUsers, type TicketSummary } from "../../api/admin";

export default function AdminUsers() {
  const [users, setUsers] = useState<Array<{ email: string; ticketCount: number; lastSubmittedAt: string }>>([]);
  const [email, setEmail] = useState("");
  const [history, setHistory] = useState<TicketSummary[] | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    adminUsers().then((result) => {
      if (result.ok) setUsers(result.users);
      else setError(result.message);
    });
  }, []);

  function showHistory(address: string) {
    setEmail(address);
    adminUserHistory(address).then((result) => {
      if (result.ok) setHistory(result.tickets);
      else setError(result.message);
    });
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">用户管理</h1>
      {error && <p role="alert" className="text-sm text-rose-300">{error}</p>}
      <p className="text-sm text-slate-400">仅展示邮箱、工单数量与最近提交时间，不展示验证码或访问凭证。</p>

      <div className="grid gap-4 lg:grid-cols-2">
        <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
          {users.length === 0 ? (
            <p className="p-5 text-sm text-slate-400">暂无用户。</p>
          ) : (
            <ul className="divide-y divide-slate-800">
              {users.map((user) => (
                <li key={user.email}>
                  <button
                    type="button"
                    onClick={() => showHistory(user.email)}
                    className="w-full p-4 text-left hover:bg-slate-800"
                  >
                    <p className="text-sm font-medium">{user.email}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      {user.ticketCount} 个工单 · 最近 {user.lastSubmittedAt}
                    </p>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900 p-5">
          <h2 className="mb-3 text-lg font-semibold">{email ? `${email} 的工单` : "工单历史"}</h2>
          {!history ? (
            <p className="text-sm text-slate-400">选择左侧用户查看详情。</p>
          ) : history.length === 0 ? (
            <p className="text-sm text-slate-400">该用户没有工单。</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {history.map((ticket) => (
                <li key={ticket.reference} className="rounded-lg bg-slate-800/60 p-3">
                  <p className="font-medium">{ticket.title}</p>
                  <p className="mt-1 text-xs text-slate-400">
                    {ticket.reference} · {ticket.status} · {ticket.created_at}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
