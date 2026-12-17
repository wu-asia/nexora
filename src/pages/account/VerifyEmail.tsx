import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { AlertCircle, Loader2, MailCheck } from "lucide-react";
import SEO from "../../components/SEO";
import AuthShell, { inputClass } from "../../components/account/AuthShell";
import CodeInput from "../../components/CodeInput";
import { resendAccountVerification, verifyAccountEmail } from "../../api/account";

/**
 * Standalone email verification page (/verify-email?email=...).
 * Registration shows its own inline verification step; this page covers
 * return visits, an expired code that needs resending, and direct links.
 */
export default function VerifyEmail() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const [email, setEmail] = useState(searchParams.get("email") || "");
  const [code, setCode] = useState("");
  const [cooldown, setCooldown] = useState(0);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((value) => (value <= 1 ? 0 : value - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current || code.length !== 6) return;
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setError("Enter your email address.");
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError("");
    const result = await verifyAccountEmail(cleanEmail, code);
    inFlight.current = false;
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      if (result.code === "code_expired" || result.code === "code_invalidated") {
        setCode("");
      }
      return;
    }
    navigate("/login?verified=1", { replace: true });
  }

  async function resend() {
    if (inFlight.current || cooldown > 0) return;
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail) {
      setError("Enter your email address first.");
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError("");
    const result = await resendAccountVerification(cleanEmail);
    inFlight.current = false;
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setCooldown(result.resendAfterSeconds || 0);
    setInfo(
      "If that address has an unverified account, a new verification code is on its way."
    );
  }

  return (
    <>
      <SEO
        title="Verify email"
        description="Confirm your email address to finish setting up your Nexora account."
        path="/verify-email"
      />
      <AuthShell
        eyebrow="Email verification"
        title="Verify your email address"
        subtitle="Enter the six-digit code we emailed you. Codes expire after a short time and can be used once."
      >
        <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-8">
          {error && (
            <p
              role="alert"
              className="mb-5 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-xs leading-relaxed text-red-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span>{error}</span>
            </p>
          )}
          {info && !error && (
            <p
              role="status"
              className="mb-5 flex items-start gap-2 rounded-lg border border-brand-200 bg-brand-50 p-3 text-xs leading-relaxed text-brand-800"
            >
              <MailCheck className="mt-0.5 h-4 w-4 flex-shrink-0" />
              <span>{info}</span>
            </p>
          )}

          <form onSubmit={submit} noValidate className="space-y-5">
            <div>
              <label htmlFor="verify-email" className="mb-1.5 block text-sm font-medium text-slate-700">
                Email address
              </label>
              <input
                id="verify-email"
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className={inputClass()}
                placeholder="you@gmail.com"
                maxLength={254}
              />
            </div>

            <div>
              <CodeInput value={code} onChange={setCode} label="Verification code" />
            </div>

            <button
              type="submit"
              disabled={busy || code.length !== 6}
              className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-70"
            >
              {busy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Verifying...
                </>
              ) : (
                "Verify email"
              )}
            </button>

            <div className="flex flex-col gap-2 text-center text-sm">
              <button
                type="button"
                onClick={() => void resend()}
                disabled={busy || cooldown > 0}
                className="font-semibold text-brand-600 hover:underline disabled:cursor-not-allowed disabled:text-slate-400 disabled:no-underline"
              >
                {cooldown > 0 ? `Resend code (${cooldown}s)` : "Resend code"}
              </button>
              <Link to="/login" className="text-xs text-slate-500 hover:text-brand-600">
                Back to sign in
              </Link>
            </div>
          </form>
        </div>
      </AuthShell>
    </>
  );
}
