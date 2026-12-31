import { useEffect, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { Loader2, ShieldAlert } from "lucide-react";
import { adminMe } from "../../api/admin";

/**
 * Owner-only page guard for the AI management centre.
 *
 * This is the *third* layer of protection:
 *   1. the server enforces requireOwner + ownerOnly permissions on every
 *      /api/admin/console/ai route;
 *   2. AdminLayout hides AI navigation from ordinary Admins and during
 *      impersonation;
 *   3. this guard re-reads /console/me so a direct URL (or a stale tab)
 *      cannot render an AI configuration page without an Owner session.
 *
 * It never grants access by itself — it only decides what the browser shows.
 */
export const AI_OWNER_PERMISSIONS = [
  "ai.providers.manage",
  "ai.models.manage",
  "ai.settings.manage",
  "ai.logs.view",
  "ai.usage.view",
] as const;

type State = "loading" | "allowed" | "denied";

export default function AdminAiGuard({ children }: { children: ReactNode }) {
  const [state, setState] = useState<State>("loading");
  const [reason, setReason] = useState("");

  useEffect(() => {
    let active = true;
    void adminMe().then((result) => {
      if (!active) return;
      if (!result.ok) {
        setState("denied");
        setReason("Your console session could not be verified. Sign in again to continue.");
        return;
      }
      if (result.impersonation) {
        setState("denied");
        setReason("Owner-only AI configuration is not available during an impersonation session.");
        return;
      }
      if (result.admin.role !== "owner") {
        setState("denied");
        setReason("This area is restricted to the Owner account.");
        return;
      }
      const granted = result.permissions ?? [];
      if (!AI_OWNER_PERMISSIONS.every((key) => granted.includes(key))) {
        setState("denied");
        setReason("Owner-only AI capabilities are not available for this session.");
        return;
      }
      setState("allowed");
    });
    return () => {
      active = false;
    };
  }, []);

  if (state === "loading") {
    return (
      <div role="status" className="flex items-center gap-2 text-sm text-slate-400">
        <Loader2 className="h-4 w-4 animate-spin" />
        Verifying owner access…
      </div>
    );
  }

  if (state === "denied") {
    return (
      <div className="rounded-xl border border-rose-500/40 bg-rose-500/10 p-6">
        <div className="flex items-start gap-3">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-rose-300" />
          <div>
            <h1 className="text-lg font-semibold text-rose-100">AI management is Owner-only</h1>
            <p role="alert" className="mt-2 text-sm text-rose-200">{reason}</p>
            <p className="mt-2 text-xs text-rose-200/80">
              The server independently rejects every AI configuration request from ordinary
              administrators and impersonation sessions.
            </p>
            <Link
              to="/admin"
              className="mt-4 inline-block rounded-lg border border-slate-700 px-3 py-1.5 text-sm text-slate-200 hover:bg-slate-800"
            >
              Back to console overview
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
