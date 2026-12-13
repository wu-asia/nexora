import { useEffect, useState, type ReactNode } from "react";
import { Link, NavLink, useNavigate } from "react-router-dom";
import { LogOut, ShieldCheck } from "lucide-react";
import {
  adminLogout,
  adminMe,
  clearCsrfToken,
  type AdminIdentity,
  type AdminPermissions,
} from "../../api/admin";

const LINKS = [
  { to: "/admin", label: "Overview", end: true, key: "dashboard", permitted: () => true },
  { to: "/admin/tickets", label: "Tickets", end: false, key: "tickets", permitted: () => true },
  { to: "/admin/users", label: "Users", end: false, key: "users", permitted: () => true },
  { to: "/admin/mail", label: "Email", end: false, key: "mail", permitted: () => true },
  {
    to: "/admin/admins",
    label: "Administrators",
    end: false,
    key: "admins",
    permitted: (p?: AdminPermissions) => Boolean(p?.admins.includes("read")),
  },
  {
    to: "/admin/audit",
    label: "Audit log",
    end: false,
    key: "audit",
    permitted: (p?: AdminPermissions) => Boolean(p?.audit.includes("read")),
  },
];

interface Props {
  children: ReactNode;
}

export default function AdminLayout({ children }: Props) {
  const navigate = useNavigate();
  const [admin, setAdmin] = useState<AdminIdentity | null>(null);
  const [permissions, setPermissions] = useState<AdminPermissions | undefined>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    adminMe().then((result) => {
      if (!active) return;
      if (!result.ok) {
        clearCsrfToken();
        navigate("/admin/login", { replace: true });
        return;
      }
      setAdmin(result.admin);
      setPermissions(result.permissions);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [navigate]);

  async function logout() {
    setError("");
    const result = await adminLogout();
    clearCsrfToken();
    if (!result.ok) setError(result.message);
    navigate("/admin/login", { replace: true });
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
        Loading console…
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      <header className="border-b border-slate-800 bg-slate-900/80">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <ShieldCheck className="h-6 w-6 text-brand-400" />
            <div>
              <p className="text-lg font-semibold">Nexora Console</p>
              <p className="text-xs text-slate-400">
                {admin?.email || admin?.displayName || "Administrator"} · {admin?.role}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <Link to="/" className="text-sm text-slate-400 hover:text-white">
              Back to site
            </Link>
            <button
              type="button"
              onClick={logout}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 px-3 py-2 text-sm hover:bg-slate-800"
            >
              <LogOut className="h-4 w-4" /> Sign out
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row">
        <nav className="flex gap-2 overflow-x-auto lg:w-56 lg:flex-col lg:overflow-visible">
          {LINKS.filter((link) => link.permitted(permissions)).map((link) => (
            <NavLink
              key={link.key}
              to={link.to}
              end={link.end}
              className={({ isActive }) =>
                `whitespace-nowrap rounded-lg px-3 py-2 text-sm transition ${
                  isActive ? "bg-brand-500/20 text-brand-300" : "text-slate-400 hover:bg-slate-800 hover:text-white"
                }`
              }
            >
              {link.label}
            </NavLink>
          ))}
        </nav>
        <main className="min-w-0 flex-1">
          {error && (
            <p className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-200">
              {error}
            </p>
          )}
          {children}
        </main>
      </div>
    </div>
  );
}
