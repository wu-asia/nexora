import type { ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { Navigate, useLocation } from "react-router-dom";
import { useAccount } from "../../context/AccountContext";

/**
 * Wraps pages that require a signed-in account.
 * While the session check is in flight a spinner is shown, so a refresh does
 * not flash the login page before the cookie-backed session is confirmed.
 */
export default function AccountGuard({ children }: { children: ReactNode }) {
  const { status } = useAccount();
  const location = useLocation();

  if (status === "loading") {
    return (
      <div
        role="status"
        className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-slate-500"
      >
        <Loader2 className="h-4 w-4 animate-spin" />
        Checking your session...
      </div>
    );
  }

  if (status !== "authenticated") {
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  }

  return <>{children}</>;
}
