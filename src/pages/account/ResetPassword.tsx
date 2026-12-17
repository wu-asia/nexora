import { useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { AlertCircle, CheckCircle2, Eye, EyeOff, Loader2 } from "lucide-react";
import SEO from "../../components/SEO";
import AuthShell, { inputClass } from "../../components/account/AuthShell";
import CodeInput from "../../components/CodeInput";
import { resetAccountPassword } from "../../api/account";

export default function ResetPassword() {
  const [searchParams] = useSearchParams();

  const [email, setEmail] = useState(searchParams.get("email") || "");
  const [code, setCode] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{
    email?: string;
    password?: string;
    confirmPassword?: string;
  }>({});
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current || code.length !== 6) return;

    const next: { email?: string; password?: string; confirmPassword?: string } = {};
    const cleanEmail = email.trim();
    if (!cleanEmail) next.email = "Enter your email address.";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      next.email = "Enter a valid email address.";
    }
    if (!newPassword) next.password = "Enter a new password.";
    else if (newPassword.length < 10) next.password = "Password must be at least 10 characters.";
    else if (newPassword.length > 200) next.password = "Password must be 200 characters or fewer.";
    if (confirmPassword !== newPassword) next.confirmPassword = "Passwords do not match.";
    setFieldErrors(next);
    if (Object.keys(next).length > 0) return;

    inFlight.current = true;
    setBusy(true);
    setError("");

    const result = await resetAccountPassword(cleanEmail, code, newPassword);
    inFlight.current = false;
    setBusy(false);

    if (!result.ok) {
      if (result.fields) {
        setFieldErrors({
          email: result.fields.email,
          password: result.fields.password,
        });
      }
      setError(result.message);
      if (
        result.code === "code_expired" ||
        result.code === "code_invalidated" ||
        result.code === "code_already_used"
      ) {
        setCode("");
      }
      return;
    }
    setDone(true);
  }

  return (
    <>
      <SEO
        title="Reset password"
        description="Enter your password reset code and choose a new password for your Nexora account."
        path="/reset-password"
      />
      <AuthShell
        eyebrow="Account recovery"
        title="Choose a new password"
        subtitle="Enter the code from your email and a new password. All existing sessions will be signed out."
      >
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-8">
          {done ? (
            <div className="space-y-4 text-center">
              <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-green-50 text-green-600">
                <CheckCircle2 className="h-6 w-6" />
              </span>
              <h2 className="text-lg font-bold text-slate-900">Password updated</h2>
              <p className="text-sm leading-relaxed text-slate-600">
                Your password has been changed and existing sessions were signed out.
              </p>
              <Link to="/login?reset=1" className="btn-primary w-full">
                Sign in with your new password
              </Link>
            </div>
          ) : (
            <form onSubmit={submit} noValidate className="space-y-5">
              {error && (
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs leading-relaxed text-red-700"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  <span>{error}</span>
                </p>
              )}

              <div>
                <label htmlFor="reset-email" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Email address
                </label>
                <input
                  id="reset-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  className={inputClass(!!fieldErrors.email)}
                  placeholder="you@gmail.com"
                  maxLength={254}
                  aria-invalid={!!fieldErrors.email}
                />
                {fieldErrors.email && (
                  <p className="mt-1.5 text-xs text-red-600">{fieldErrors.email}</p>
                )}
              </div>

              <div>
                <CodeInput value={code} onChange={setCode} label="Reset code" />
              </div>

              <div>
                <label htmlFor="reset-password" className="mb-1.5 block text-sm font-medium text-slate-700">
                  New password
                </label>
                <div className="relative">
                  <input
                    id="reset-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={newPassword}
                    onChange={(event) => setNewPassword(event.target.value)}
                    className={`${inputClass(!!fieldErrors.password)} pr-12`}
                    placeholder="At least 10 characters"
                    maxLength={200}
                    aria-invalid={!!fieldErrors.password}
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((value) => !value)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    aria-pressed={showPassword}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded-md p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-600"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
                {fieldErrors.password && (
                  <p className="mt-1.5 text-xs text-red-600">{fieldErrors.password}</p>
                )}
              </div>

              <div>
                <label htmlFor="reset-confirm" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Confirm new password
                </label>
                <input
                  id="reset-confirm"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => setConfirmPassword(event.target.value)}
                  className={inputClass(!!fieldErrors.confirmPassword)}
                  placeholder="Repeat the new password"
                  maxLength={200}
                  aria-invalid={!!fieldErrors.confirmPassword}
                />
                {fieldErrors.confirmPassword && (
                  <p className="mt-1.5 text-xs text-red-600">{fieldErrors.confirmPassword}</p>
                )}
              </div>

              <button
                type="submit"
                disabled={busy || code.length !== 6}
                className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-70"
              >
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Updating password...
                  </>
                ) : (
                  "Update password"
                )}
              </button>

              <p className="text-center text-sm text-slate-500">
                Need a new code?{" "}
                <Link to="/forgot-password" className="font-semibold text-brand-600 hover:underline">
                  Request one
                </Link>
              </p>
            </form>
          )}
        </div>
      </AuthShell>
    </>
  );
}
