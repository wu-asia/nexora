import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Link, NavLink, useLocation, useNavigate } from "react-router-dom";
import { LogOut, ShieldCheck, UserRound, AlertTriangle } from "lucide-react";
import {
  adminEndImpersonation,
  adminLogout,
  adminMe,
  clearCsrfToken,
  type AdminIdentity,
  type AdminPermissions,
  type ImpersonationState,
} from "../../api/admin";

/** Navigation is a convenience only; the server enforces every route. */
const can = (permissions: AdminPermissions | undefined, key: string) =>
  Boolean(permissions?.includes(key));

const LINKS: Array<{
  to: string;
  label: string;
  end: boolean;
  key: string;
  /** Empty means every authenticated Admin may see the link (self-scoped pages). */
  permission?: string;
  /** Owner-only navigation is hidden entirely during impersonation. */
  ownerOnly?: boolean;
  /** Optional section label; rendered once when the group changes. */
  group?: string;
}> = [
  { to: "/admin", label: "Overview", end: true, key: "dashboard", permission: "dashboard.view" },
  { to: "/admin/tickets", label: "Tickets", end: false, key: "tickets", permission: "tickets.view" },
  { to: "/admin/users", label: "Users", end: false, key: "users", permission: "users.view" },
  { to: "/admin/mail", label: "Email", end: false, key: "mail", permission: "mail.view" },
  {
    to: "/admin/settings/email-domains",
    label: "Email domains",
    end: false,
    key: "emailDomains",
    permission: "email_domains.view",
  },
  {
    to: "/admin/admins",
    label: "Administrators",
    end: false,
    key: "admins",
    permission: "admins.view",
    ownerOnly: true,
  },
  {
    to: "/admin/login-history",
    label: "Login history",
    end: false,
    key: "loginHistory",
  },
  {
    to: "/admin/sessions",
    label: "Sessions",
    end: false,
    key: "sessions",
  },
  {
    to: "/admin/audit",
    label: "Operation audit",
    end: false,
    key: "audit",
    permission: "audit.view",
  },
  {
    to: "/admin/impersonations",
    label: "Impersonations",
    end: false,
    key: "impersonations",
    permission: "admins.impersonate",
    ownerOnly: true,
  },
  // AI management centre (Phase 5). Every entry is Owner-only on the server;
  // the `ownerOnly` flag plus the owner-only permission key keeps ordinary
  // Admins and impersonation sessions from even seeing the entry points.
  {
    to: "/admin/ai",
    label: "AI dashboard",
    end: true,
    key: "aiDashboard",
    permission: "ai.logs.view",
    ownerOnly: true,
    group: "AI management",
  },
  {
    to: "/admin/ai/providers",
    label: "AI providers",
    end: false,
    key: "aiProviders",
    permission: "ai.providers.manage",
    ownerOnly: true,
    group: "AI management",
  },
  {
    to: "/admin/ai/models",
    label: "AI models",
    end: false,
    key: "aiModels",
    permission: "ai.models.manage",
    ownerOnly: true,
    group: "AI management",
  },
  {
    to: "/admin/ai/routing",
    label: "AI routing",
    end: false,
    key: "aiRouting",
    permission: "ai.settings.manage",
    ownerOnly: true,
    group: "AI management",
  },
  {
    to: "/admin/ai/api-keys",
    label: "AI API keys",
    end: false,
    key: "aiApiKeys",
    permission: "ai.providers.manage",
    ownerOnly: true,
    group: "AI management",
  },
  {
    to: "/admin/ai/logs",
    label: "AI request logs",
    end: false,
    key: "aiLogs",
    permission: "ai.logs.view",
    ownerOnly: true,
    group: "AI management",
  },
  {
    to: "/admin/ai/statistics",
    label: "AI usage",
    end: false,
    key: "aiStatistics",
    permission: "ai.usage.view",
    ownerOnly: true,
    group: "AI management",
  },
  {
    to: "/admin/ai/users",
    label: "AI user quotas",
    end: false,
    key: "aiUserQuotas",
    permission: "ai.usage.view",
    ownerOnly: true,
    group: "AI management",
  },
  {
    to: "/admin/ai/knowledge",
    label: "AI knowledge base",
    end: false,
    key: "aiKnowledge",
    permission: "ai.knowledge.view",
    ownerOnly: true,
    group: "AI management",
  },
  {
    to: "/admin/ai/support",
    label: "AI support rules",
    end: false,
    key: "aiSupport",
    permission: "ai.prompt.manage",
    ownerOnly: true,
    group: "AI management",
  },
  {
    to: "/admin/ai/quota",
    label: "AI quota & debt",
    end: false,
    key: "aiQuota",
    permission: "ai.quota.view",
    ownerOnly: true,
    group: "AI management",
  },
];

function remaining(expiresAt: string): string {
  const ms = Date.parse(expiresAt.replace(" ", "T") + "Z") - Date.now();
  if (!Number.isFinite(ms) || ms <= 0) return "00:00";
  const total = Math.floor(ms / 1000);
  const minutes = String(Math.floor(total / 60)).padStart(2, "0");
  const seconds = String(total % 60).padStart(2, "0");
  return `${minutes}:${seconds}`;
}

interface Props {
  children: ReactNode;
}

export default function AdminLayout({ children }: Props) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [admin, setAdmin] = useState<AdminIdentity | null>(null);
  const [permissions, setPermissions] = useState<AdminPermissions | undefined>();
  const [impersonation, setImpersonation] = useState<ImpersonationState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [, setTick] = useState(0);
  const ending = useRef(false);

  // A full reload intentionally re-fetches /console/me; when the impersonation
  // cookie has already expired the server answers 401 and clears it.
  useEffect(() => {
    let active = true;
    adminMe().then((result) => {
      if (!active) return;
      if (!result.ok) {
        if (result.code === "password_change_required") {
          navigate("/admin/change-password", { replace: true });
          return;
        }
        if (result.code === "impersonation_expired") {
          // Server cleared the cookie; bounce through a clean reload path.
          window.location.assign("/admin");
          return;
        }
        clearCsrfToken();
        navigate("/admin/login", { replace: true });
        return;
      }
      setAdmin(result.admin);
      setPermissions(result.permissions);
      setImpersonation(result.impersonation ?? null);
      setLoading(false);
    });
    return () => {
      active = false;
    };
  }, [navigate]);

  // On desktop the console uses independent scroll panes, so the global
  // ScrollToTop component's `window.scrollTo` cannot reset the main column.
  // Keep the original "top of page on navigation" behaviour without touching
  // the sidebar's own scroll position (and it is a no-op on mobile).
  useEffect(() => {
    const main = document.querySelector(".admin-main");
    if (main && main.scrollTop !== 0) main.scrollTop = 0;
  }, [pathname]);

  // Countdown and automatic exit once the short-lived impersonation expires.
  useEffect(() => {
    if (!impersonation) return undefined;
    const timer = window.setInterval(() => {
      setTick((value) => value + 1);
      if (Date.parse(impersonation.expiresAt.replace(" ", "T") + "Z") <= Date.now()) {
        if (ending.current) return;
        ending.current = true;
        window.location.assign("/admin");
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [impersonation]);

  async function logout() {
    setError("");
    const result = await adminLogout();
    clearCsrfToken();
    if (!result.ok) setError(result.message);
    navigate("/admin/login", { replace: true });
  }

  async function endImpersonation() {
    setError("");
    if (ending.current) return;
    ending.current = true;
    const result = await adminEndImpersonation();
    ending.current = false;
    if (!result.ok) {
      setError(result.message);
      return;
    }
    // The Owner's real session is intact; returning to /admin re-fetches the
    // Owner identity from /console/me on the next render.
    window.location.assign("/admin");
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-950 text-slate-300">
        Loading console…
      </div>
    );
  }

  const visibleLinks = LINKS.filter((link) => {
    // Navigation is a convenience only, but AI entries are hidden from any
    // non-Owner session as well as during impersonation.
    if (link.ownerOnly && (impersonation || admin?.role !== "owner")) return false;
    return !link.permission || can(permissions, link.permission);
  });

  return (
    <div className="admin-shell min-h-screen bg-slate-950 text-slate-100">
      {impersonation && (
        <div
          role="status"
          className="border-b-2 border-amber-400 bg-amber-500/20 px-4 py-3 text-amber-100"
        >
          <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 sm:px-6">
            <div className="flex items-center gap-2 text-sm">
              <AlertTriangle className="h-5 w-5 shrink-0 text-amber-300" />
              <span>
                <strong>Impersonation active</strong> — You are viewing the console as{" "}
                <strong>{impersonation.target?.displayName || impersonation.target?.email || `Admin #${impersonation.targetAdminId}`}</strong>
                . Real owner: {impersonation.owner?.displayName || impersonation.owner?.email || `#${impersonation.ownerAdminId}`}.
                {impersonation.readOnly ? " Read-only." : ""} Expires in {remaining(impersonation.expiresAt)}.
              </span>
            </div>
            <button
              type="button"
              onClick={endImpersonation}
              className="rounded-lg bg-amber-400 px-3 py-1.5 text-sm font-semibold text-slate-900 hover:bg-amber-300"
            >
              End impersonation
            </button>
          </div>
        </div>
      )}
      <header className="border-b border-slate-800 bg-slate-900/80">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-4 sm:px-6">
          <div className="flex items-center gap-3">
            <ShieldCheck className="h-6 w-6 text-brand-400" />
            <div>
              <p className="text-lg font-semibold">Nexora Console</p>
              <p className="text-xs text-slate-400">
                {impersonation ? (
                  <>
                    <UserRound className="mr-1 inline h-3 w-3 text-amber-300" />
                    {admin?.email || admin?.displayName || "Administrator"} · acting as {admin?.role}
                    {" · "}owner {impersonation.owner?.displayName || impersonation.owner?.email}
                  </>
                ) : (
                  <>
                    {admin?.email || admin?.displayName || "Administrator"} · {admin?.role}
                  </>
                )}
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

      <div className="admin-body mx-auto flex max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6 lg:flex-row">
        <nav className="admin-nav flex gap-2 overflow-x-auto lg:w-56 lg:flex-col lg:overflow-visible">
          {visibleLinks.map((link, index) => (
            <Fragment key={link.key}>
              {link.group && visibleLinks[index - 1]?.group !== link.group && (
                <p className="mt-2 whitespace-nowrap px-3 pt-2 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  {link.group}
                </p>
              )}
              <NavLink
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
            </Fragment>
          ))}
        </nav>
        <main className="admin-main min-w-0 flex-1">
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
