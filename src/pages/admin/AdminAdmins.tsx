import { useEffect, useState, type FormEvent } from "react";
import {
  adminAddAdmin,
  adminAdmins,
  adminChangeRole,
  adminDeleteAdmin,
  type AdminAccount,
  type AdminRole,
} from "../../api/admin";

export default function AdminAdmins() {
  const [admins, setAdmins] = useState<AdminAccount[]>([]);
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<AdminRole>("admin");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  function load() {
    adminAdmins().then((result) => {
      if (result.ok) setAdmins(result.admins);
      else setError(result.message);
    });
  }

  useEffect(load, []);

  async function add(event: FormEvent) {
    event.preventDefault();
    setError("");
    setNotice("");
    const result = await adminAddAdmin({ email, displayName, role });
    if (!result.ok) setError(result.message);
    else {
      setNotice("管理员已添加，该邮箱现在可以请求登录验证码。");
      setEmail("");
      setDisplayName("");
      load();
    }
  }

  async function changeRole(id: number, next: AdminRole) {
    const result = await adminChangeRole(id, next);
    if (!result.ok) setError(result.message);
    else {
      setNotice("角色已更新，该管理员的会话已撤销。");
      load();
    }
  }

  async function remove(id: number) {
    const result = await adminDeleteAdmin(id);
    if (!result.ok) setError(result.message);
    else {
      setNotice("管理员已删除。");
      load();
    }
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">管理员管理</h1>
      {error && <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">{error}</p>}
      {notice && <p className="rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-200">{notice}</p>}

      <form onSubmit={add} className="flex flex-wrap gap-3 rounded-xl border border-slate-800 bg-slate-900 p-5">
        <input
          aria-label="新管理员邮箱"
          type="email"
          required
          value={email}
          onChange={(event) => setEmail(event.target.value)}
          placeholder="newadmin@gmail.com"
          className="min-w-48 flex-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        />
        <input
          aria-label="显示名称"
          value={displayName}
          onChange={(event) => setDisplayName(event.target.value)}
          placeholder="显示名称（可选）"
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        />
        <select
          aria-label="角色"
          value={role}
          onChange={(event) => setRole(event.target.value as AdminRole)}
          className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm"
        >
          <option value="admin">Admin</option>
          <option value="owner">Owner</option>
        </select>
        <button type="submit" className="rounded-lg bg-brand-500 px-4 py-2 text-sm">添加</button>
      </form>

      <div className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
        {admins.length === 0 ? (
          <p className="p-5 text-sm text-slate-400">暂无管理员。</p>
        ) : (
          <ul className="divide-y divide-slate-800">
            {admins.map((admin) => (
              <li key={admin.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div>
                  <p className="text-sm font-medium">{admin.email || admin.displayName}</p>
                  <p className="text-xs text-slate-400">
                    {admin.displayName || "—"} · 最近登录 {admin.lastLoginAt || "从未"}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <select
                    aria-label={`${admin.email} 的角色`}
                    value={admin.role}
                    onChange={(event) => changeRole(admin.id, event.target.value as AdminRole)}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-2 py-1 text-sm"
                  >
                    <option value="admin">Admin</option>
                    <option value="owner">Owner</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => remove(admin.id)}
                    className="rounded-lg border border-rose-500/40 px-2 py-1 text-sm text-rose-300"
                  >
                    删除
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
