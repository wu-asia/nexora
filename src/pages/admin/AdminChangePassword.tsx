import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  adminAuthMe,
  adminChangePassword,
  type AdminIdentity,
} from "../../api/admin";

const inputClass =
  "w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 text-sm outline-none focus:border-brand-400";

/**
 * Forced / voluntary administrator password change.
 *
 * Served outside AdminLayout because the console layout itself requires a
 * fully initialised account: while `mustChangePassword` is set, only this
 * page's API calls (auth/me, change-password) are allowed by the server.
 */
export default function AdminChangePassword() {
  const navigate = useNavigate();
  const [admin, setAdmin] = useState<AdminIdentity | null>(null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    adminAuthMe().then((result) => {
      if (!active) return;
      if (!result.ok) {
        if (result.code === "unauthorized") {
          navigate("/admin/login", { replace: true });
          return;
        }
        setError(result.message);
        return;
      }
      setAdmin(result.admin);
    });
    return () => {
      active = false;
    };
  }, [navigate]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError("");
    if (!currentPassword || !newPassword) {
      setError("Enter your current password and a new password.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("The new passwords do not match.");
      return;
    }
    setBusy(true);
    const result = await adminChangePassword(currentPassword, newPassword);
    setBusy(false);
    if (!result.ok) {
      setError(result.fields?.newPassword || result.message);
      return;
    }
    setCurrentPassword("");
    setNewPassword("");
    setConfirmPassword("");
    navigate("/admin", { replace: true });
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl sm:p-8">
        <h1 className="text-xl font-semibold">Change your password</h1>
        <p className="mt-1 text-sm text-slate-400">
          {admin?.email ? `Signed in as ${admin.email}.` : "Administrator account."}
        </p>
        {admin?.mustChangePassword && (
          <p className="mt-3 rounded-lg bg-amber-500/10 p-3 text-sm text-amber-200">
            This account was created or reset with a temporary password. Choose a new
            password before using the console.
          </p>
        )}
        {error && (
          <p role="alert" className="mt-4 rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">
            {error}
          </p>
        )}
        <form onSubmit={submit} className="mt-5 space-y-4">
          <div className="text-sm">
            <label htmlFor="admin-current-password" className="mb-1 block text-slate-300">
              Current password
            </label>
            <input
              id="admin-current-password"
              type="password"
              required
              autoComplete="current-password"
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
              className={inputClass}
            />
          </div>
          <div className="text-sm">
            <label htmlFor="admin-new-password" className="mb-1 block text-slate-300">
              New password
            </label>
            <input
              id="admin-new-password"
              type="password"
              required
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              className={inputClass}
            />
          </div>
          <div className="text-sm">
            <label htmlFor="admin-confirm-password" className="mb-1 block text-slate-300">
              Confirm new password
            </label>
            <input
              id="admin-confirm-password"
              type="password"
              required
              autoComplete="new-password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              className={inputClass}
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-brand-500 px-4 py-2 font-medium text-white hover:bg-brand-400 disabled:opacity-60"
          >
            {busy ? "Updating…" : "Update password"}
          </button>
        </form>
        <div className="mt-6 border-t border-slate-800 pt-4 text-xs text-slate-500">
          <Link to="/admin/login" className="hover:text-slate-300">
            Back to sign in
          </Link>
        </div>
      </div>
    </div>
  );
}
