import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  Eye,
  EyeOff,
  Loader2,
  MailCheck,
  UserPlus,
} from "lucide-react";
import SEO from "../../components/SEO";
import AuthShell, { inputClass } from "../../components/account/AuthShell";
import TurnstileWidget, { type TurnstileHandle } from "../../components/TurnstileWidget";
import CodeInput from "../../components/CodeInput";
import {
  loginAccount,
  registerAccount,
  resendAccountVerification,
  verifyAccountEmail,
} from "../../api/account";
import { useAccount } from "../../context/AccountContext";

interface FieldErrors {
  displayName?: string;
  email?: string;
  password?: string;
  confirmPassword?: string;
}

export default function Register() {
  const navigate = useNavigate();
  const { setSession } = useAccount();

  const [step, setStep] = useState<"details" | "verify">("details");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);

  const [code, setCode] = useState("");
  const [cooldown, setCooldown] = useState(0);

  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const signupCaptchaRef = useRef<TurnstileHandle>(null);
  const loginCaptchaRef = useRef<TurnstileHandle>(null);

  const normalizedEmail = email.trim().toLowerCase();

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = window.setInterval(() => {
      setCooldown((value) => (value <= 1 ? 0 : value - 1));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [cooldown]);

  function validateDetails(): boolean {
    const next: FieldErrors = {};
    const cleanName = displayName.trim();
    if (cleanName && (cleanName.length < 2 || cleanName.length > 80)) {
      next.displayName = "Name must be between 2 and 80 characters.";
    }
    const cleanEmail = email.trim();
    if (!cleanEmail) next.email = "Enter your email address.";
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail) || cleanEmail.length > 254) {
      next.email = "Enter a valid email address.";
    }
    if (!password) next.password = "Enter a password.";
    else if (password.length < 10) next.password = "Password must be at least 10 characters.";
    else if (password.length > 200) next.password = "Password must be 200 characters or fewer.";
    if (!confirmPassword) next.confirmPassword = "Confirm your password.";
    else if (confirmPassword !== password) next.confirmPassword = "Passwords do not match.";
    setFieldErrors(next);
    return Object.keys(next).length === 0;
  }

  async function submitDetails(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    if (!validateDetails()) return;

    inFlight.current = true;
    setBusy(true);
    setError("");
    setInfo("");

    const result = await registerAccount({
      email: normalizedEmail,
      password,
      displayName: displayName.trim() || undefined,
      turnstileToken: signupCaptchaRef.current?.getToken() || undefined,
    });
    inFlight.current = false;
    setBusy(false);

    if (!result.ok) {
      // Tokens are single-use: the attempt may have consumed the challenge,
      // so always re-arm the widget before the user retries.
      signupCaptchaRef.current?.reset();
      if (result.fields) {
        setFieldErrors({
          displayName: result.fields.displayName,
          email: result.fields.email,
          password: result.fields.password,
        });
      }
      setError(result.message);
      return;
    }

    setStep("verify");
    setCode("");
    setCooldown(result.resendAfterSeconds || 0);
    setInfo(
      `We sent a 6-digit verification code to ${result.email}. It expires in ${Math.max(
        1,
        Math.round(result.expiresInSeconds / 60)
      )} minutes.`
    );
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current || code.length !== 6) return;
    inFlight.current = true;
    setBusy(true);
    setError("");

    const verified = await verifyAccountEmail(normalizedEmail, code);
    if (!verified.ok) {
      inFlight.current = false;
      setBusy(false);
      setError(verified.message);
      if (verified.code === "code_invalidated" || verified.code === "code_expired") {
        setCode("");
      }
      return;
    }

    // Sign in immediately with the password from this form (held in memory).
    const login = await loginAccount(
      normalizedEmail,
      password,
      loginCaptchaRef.current?.getToken() || undefined
    );
    inFlight.current = false;
    setBusy(false);

    if (login.ok) {
      setSession(login.user, login.csrfToken);
      navigate("/account", { replace: true });
      return;
    }
    loginCaptchaRef.current?.reset();
    navigate("/login?verified=1", { replace: true });
  }

  async function resend() {
    if (inFlight.current || cooldown > 0) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    const result = await resendAccountVerification(normalizedEmail);
    inFlight.current = false;
    setBusy(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setCooldown(result.resendAfterSeconds || 0);
    setInfo(`A new verification code was sent to ${normalizedEmail}.`);
  }

  function restart() {
    setStep("details");
    setCode("");
    setError("");
    setInfo("");
    setCooldown(0);
  }

  return (
    <>
      <SEO
        title="Create an account"
        description="Create a Nexora account to submit support tickets, track their progress, and keep your conversations in one place."
        path="/register"
      />
      <AuthShell
        eyebrow="Your account"
        title={step === "details" ? "Create your account" : "Verify your email"}
        subtitle={
          step === "details"
            ? "One account for all your support tickets — or keep using guest tickets any time."
            : "Enter the six-digit code from the email we just sent to finish creating your account."
        }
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

          {step === "details" ? (
            <form onSubmit={submitDetails} noValidate className="space-y-5">
              <div>
                <label htmlFor="register-name" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Display name (optional)
                </label>
                <input
                  id="register-name"
                  type="text"
                  autoComplete="name"
                  value={displayName}
                  onChange={(event) => {
                    setDisplayName(event.target.value);
                    if (fieldErrors.displayName) {
                      setFieldErrors((prev) => ({ ...prev, displayName: undefined }));
                    }
                  }}
                  className={inputClass(!!fieldErrors.displayName)}
                  placeholder="e.g. Alex Chen"
                  maxLength={80}
                  aria-invalid={!!fieldErrors.displayName}
                />
                {fieldErrors.displayName && (
                  <p className="mt-1.5 text-xs text-red-600">{fieldErrors.displayName}</p>
                )}
              </div>

              <div>
                <label htmlFor="register-email" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Email address
                </label>
                <input
                  id="register-email"
                  type="email"
                  autoComplete="email"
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
                  <p className="mt-1.5 text-xs text-red-600">{fieldErrors.email}</p>
                )}
              </div>

              <div>
                <label htmlFor="register-password" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Password
                </label>
                <div className="relative">
                  <input
                    id="register-password"
                    type={showPassword ? "text" : "password"}
                    autoComplete="new-password"
                    value={password}
                    onChange={(event) => {
                      setPassword(event.target.value);
                      if (fieldErrors.password) {
                        setFieldErrors((prev) => ({ ...prev, password: undefined }));
                      }
                    }}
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
                {fieldErrors.password ? (
                  <p className="mt-1.5 text-xs text-red-600">{fieldErrors.password}</p>
                ) : (
                  <p className="mt-1.5 text-[11px] text-slate-400">
                    Use at least 10 characters with English letters, numbers, and common symbols.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="register-confirm" className="mb-1.5 block text-sm font-medium text-slate-700">
                  Confirm password
                </label>
                <input
                  id="register-confirm"
                  type={showPassword ? "text" : "password"}
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(event) => {
                    setConfirmPassword(event.target.value);
                    if (fieldErrors.confirmPassword) {
                      setFieldErrors((prev) => ({ ...prev, confirmPassword: undefined }));
                    }
                  }}
                  className={inputClass(!!fieldErrors.confirmPassword)}
                  placeholder="Repeat your password"
                  maxLength={200}
                  aria-invalid={!!fieldErrors.confirmPassword}
                />
                {fieldErrors.confirmPassword && (
                  <p className="mt-1.5 text-xs text-red-600">{fieldErrors.confirmPassword}</p>
                )}
              </div>

              <TurnstileWidget
                ref={signupCaptchaRef}
                action="signup"
                caption="This form is protected by Cloudflare Turnstile."
              />

              <button
                type="submit"
                disabled={busy}
                className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-70"
              >
                {busy ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Creating account...
                  </>
                ) : (
                  <>
                    <UserPlus className="h-4 w-4" />
                    Create account
                  </>
                )}
              </button>

              <p className="text-center text-sm text-slate-500">
                Already have an account?{" "}
                <Link to="/login" className="font-semibold text-brand-600 hover:underline">
                  Sign in
                </Link>
              </p>
            </form>
          ) : (
            <form onSubmit={submitCode} noValidate className="space-y-5">
              <p className="text-sm text-slate-600">
                Code sent to <span className="font-semibold text-slate-900">{normalizedEmail}</span>
              </p>
              <div>
                <CodeInput
                  value={code}
                  onChange={setCode}
                  label="Verification code"
                  autoFocus
                />
              </div>

              <TurnstileWidget
                ref={loginCaptchaRef}
                action="login"
                caption="Verifying that this sign-in is human before you enter your account."
              />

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
                <button
                  type="button"
                  onClick={restart}
                  className="text-xs text-slate-500 hover:text-brand-600"
                >
                  Use a different email
                </button>
              </div>
            </form>
          )}
        </div>
      </AuthShell>
    </>
  );
}
