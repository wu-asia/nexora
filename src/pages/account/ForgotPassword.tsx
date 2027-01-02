import { useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { AlertCircle, Loader2, MailCheck } from "lucide-react";
import SEO from "../../components/SEO";
import AuthShell, { inputClass } from "../../components/account/AuthShell";
import TurnstileWidget, { type TurnstileHandle } from "../../components/TurnstileWidget";
import { forgotAccountPassword } from "../../api/account";

export default function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [fieldError, setFieldError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const captchaRef = useRef<TurnstileHandle>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setFieldError("Enter your email address.");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.length > 254) {
      setFieldError("Enter a valid email address.");
      return;
    }
    setFieldError("");
    setError("");
    inFlight.current = true;
    setBusy(true);

    const result = await forgotAccountPassword(
      cleanEmail,
      captchaRef.current?.getToken() || undefined
    );
    inFlight.current = false;
    setBusy(false);

    if (!result.ok) {
      // Tokens are single-use: re-arm the widget for the next attempt.
      captchaRef.current?.reset();
      if (result.fields?.email) setFieldError(result.fields.email);
      setError(result.message);
      return;
    }
    setSent(true);
  }

  return (
    <>
      <SEO
        title="Forgot password"
        description="Request a password reset code for your Nexora account."
        path="/forgot-password"
      />
      <AuthShell
        eyebrow="Account recovery"
        title="Forgot your password?"
        subtitle="Enter your account email address and we will send you a six-digit code to reset your password."
      >
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-8">
          {sent ? (
            <div className="space-y-4 text-center">
              <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-brand-50 text-brand-600">
                <MailCheck className="h-6 w-6" />
              </span>
              <h2 className="text-lg font-bold text-slate-900">Check your inbox</h2>
              <p role="status" className="text-sm leading-relaxed text-slate-600">
                If an account exists for that address, we have sent a password reset code.
                The code expires in a few minutes and can be used once.
              </p>
              <Link
                to={`/reset-password?email=${encodeURIComponent(email.trim().toLowerCase())}`}
                className="btn-primary w-full"
              >
                Enter your reset code
              </Link>
              <Link to="/login" className="block text-sm text-slate-500 hover:text-brand-600">
                Back to sign in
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
                <label htmlFor="forgot-email" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Email address
                </label>
                <input
                  id="forgot-email"
                  type="email"
                  autoComplete="email"
                  value={email}
                  onChange={(event) => {
                    setEmail(event.target.value);
                    if (fieldError) setFieldError("");
                  }}
                  className={inputClass(!!fieldError)}
                  placeholder="you@gmail.com"
                  maxLength={254}
                  aria-invalid={!!fieldError}
                />
                {fieldError && (
                  <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                    <AlertCircle className="h-3 w-3" />
                    {fieldError}
                  </p>
                )}
              </div>

              <TurnstileWidget
                ref={captchaRef}
                action="password_reset"
                caption="Password reset requests are protected by Cloudflare Turnstile."
              />

              <button
                type="submit"
                disabled={busy}
                className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-70"
              >
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Sending...
                  </>
                ) : (
                  "Send reset code"
                )}
              </button>

              <p className="text-center text-sm text-slate-500">
                Remembered it?{" "}
                <Link to="/login" className="font-semibold text-brand-600 hover:underline">
                  Back to sign in
                </Link>
              </p>
            </form>
          )}
        </div>
      </AuthShell>
    </>
  );
}
