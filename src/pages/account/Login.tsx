import { useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  LogIn,
} from "lucide-react";
import SEO from "../../components/SEO";
import AuthShell, { inputClass } from "../../components/account/AuthShell";
import TurnstileWidget, { type TurnstileHandle } from "../../components/TurnstileWidget";
import { loginAccount } from "../../api/account";
import { useAccount } from "../../context/AccountContext";

interface LocationState {
  from?: string;
}

export default function Login() {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { setSession } = useAccount();

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const captchaRef = useRef<TurnstileHandle>(null);

  const verified = searchParams.get("verified") === "1";
  const reset = searchParams.get("reset") === "1";
  const from = (location.state as LocationState | null)?.from;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;

    const nextErrors: { email?: string; password?: string } = {};
    const cleanEmail = email.trim();
    if (!cleanEmail) nextErrors.email = "Enter your email address.";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      nextErrors.email = "Enter a valid email address.";
    }
    if (!password) nextErrors.password = "Enter your password.";
    setFieldErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) return;

    inFlight.current = true;
    setBusy(true);
    setError("");

    const result = await loginAccount(
      cleanEmail,
      password,
      captchaRef.current?.getToken() || undefined
    );
    inFlight.current = false;
    setBusy(false);

    if (!result.ok) {
      // Tokens are single-use: re-arm the widget for the next attempt.
      captchaRef.current?.reset();
      if (result.fields) {
        setFieldErrors({
          email: result.fields.email,
          password: result.fields.password,
        });
      }
      // One generic message for unknown address, wrong password, unverified or
      // suspended — the server never distinguishes them.
      setError(result.message);
      if (result.code === "invalid_credentials") setPassword("");
      return;
    }

    setSession(result.user, result.csrfToken);
    navigate(from && from.startsWith("/account") ? from : "/account", {
      replace: true,
    });
  }

  return (
    <>
      <SEO
        title="Sign in"
        description="Sign in to your Nexora account to submit support tickets and track all your conversations in one place."
        path="/login"
      />
      <AuthShell
        eyebrow="Your account"
        title="Sign in to your account"
        subtitle="Track every support ticket, read replies, and pick up where you left off."
      >
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-8">
          {verified && !error && (
            <p
              role="status"
              className="mb-5 flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-xs leading-relaxed text-green-700"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0" />
              Your email address is verified. Sign in to continue.
            </p>
          )}
          {reset && !error && (
            <p
              role="status"
              className="mb-5 flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-xs leading-relaxed text-green-700"
            >
              <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0" />
              Your password has been updated. Sign in with your new password.
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="mb-5 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs leading-relaxed text-red-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span>{error}</span>
            </p>
          )}

          <form onSubmit={submit} noValidate className="space-y-5">
            <div>
              <label htmlFor="login-email" className="mb-1.5 block text-sm font-medium text-slate-700">
                Email address
              </label>
              <input
                id="login-email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={(event) => {
                  setEmail(event.target.value);
                  if (fieldErrors.email) setFieldErrors((prev) => ({ ...prev, email: undefined }));
                }}
                className={inputClass(!!fieldErrors.email)}
                placeholder="you@gmail.com"
                maxLength={254}
                aria-invalid={!!fieldErrors.email}
              />
              {fieldErrors.email && (
                <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                  <AlertCircle className="h-3 w-3" />
                  {fieldErrors.email}
                </p>
              )}
            </div>

            <div>
              <div className="mb-1.5 flex items-center justify-between gap-2">
                <label htmlFor="login-password" className="block text-sm font-medium text-slate-700">
                  Password
                </label>
                <Link
                  to="/forgot-password"
                  className="text-xs font-medium text-brand-600 hover:underline"
                >
                  Forgot password?
                </Link>
              </div>
              <div className="relative">
                <input
                  id="login-password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    if (fieldErrors.password) {
                      setFieldErrors((prev) => ({ ...prev, password: undefined }));
                    }
                  }}
                  className={`${inputClass(!!fieldErrors.password)} pr-12`}
                  placeholder="Your password"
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
                <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                  <AlertCircle className="h-3 w-3" />
                  {fieldErrors.password}
                </p>
              )}
            </div>

            <TurnstileWidget
              ref={captchaRef}
              action="login"
              caption="This sign-in is protected by Cloudflare Turnstile."
            />

            <button
              type="submit"
              disabled={busy}
              className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-70"
            >
              {busy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Signing in...
                </>
              ) : (
                <>
                  <LogIn className="h-4 w-4" />
                  Sign in
                </>
              )}
            </button>
          </form>

          <div className="mt-6 space-y-2 border-t border-slate-200 pt-5 text-center text-sm text-slate-500">
            <p>
              New to Nexora?{" "}
              <Link to="/register" className="font-semibold text-brand-600 hover:underline">
                Create an account
              </Link>
            </p>
            <p>
              Just need to send a ticket?{" "}
              <Link to="/support" className="font-medium text-slate-600 hover:text-brand-600 hover:underline">
                Continue as a guest
              </Link>
            </p>
          </div>
        </div>
      </AuthShell>
    </>
  );
}
