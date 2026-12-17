import { useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertCircle, ArrowLeft, Eye, EyeOff, Loader2, ShieldCheck } from "lucide-react";
import CodeInput from "../../components/CodeInput";
import {
  adminPasswordLogin,
  adminSendCode,
  adminVerifyCode,
  setCsrfToken,
} from "../../api/admin";

type Method = "code" | "password";
type Step = "email" | "code";

const inputClass =
  "w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 outline-none focus:border-brand-400";

export default function AdminLogin() {
  const navigate = useNavigate();
  const [method, setMethod] = useState<Method>("code");
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

  function finish(result: {
    ok: true;
    csrfToken?: string;
    admin?: { mustChangePassword?: boolean };
  }) {
    if (result.csrfToken) setCsrfToken(result.csrfToken);
    if (result.admin?.mustChangePassword) {
      navigate("/admin/change-password", { replace: true });
      return;
    }
    navigate("/admin", { replace: true });
  }

  function switchMethod(next: Method) {
    if (next === method) return;
    setMethod(next);
    setError("");
    setInfo("");
    setCode("");
    setPassword("");
    setShowPassword(false);
    setStep("email");
  }

  async function requestCode(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    setInfo("");
    const result = await adminSendCode(email.trim());
    setBusy(false);
    inFlight.current = false;
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setStep("code");
    setInfo(`Code sent to ${email.trim()}. It expires in ${result.expiresInSeconds ?? 600} seconds.`);
  }

  async function verify(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current || code.length !== 6) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    const result = await adminVerifyCode(email.trim(), code);
    setBusy(false);
    inFlight.current = false;
    if (!result.ok) {
      setError(result.message);
      return;
    }
    finish(result);
  }

  async function signInWithPassword(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    if (!email.trim() || !password) {
      setError("Enter your administrator email address and password.");
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError("");
    const result = await adminPasswordLogin(email.trim(), password);
    setBusy(false);
    inFlight.current = false;
    if (!result.ok) {
      // The server answers one generic message for every failure, so a wrong
      // password and an unknown address cannot be told apart.
      setPassword("");
      setError(result.message);
      return;
    }
    finish(result);
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl sm:p-8">
        <div className="mb-6 flex items-center gap-3">
          <ShieldCheck className="h-7 w-7 text-brand-400" />
          <div>
            <h1 className="text-xl font-semibold">Support admin console</h1>
            <p className="text-sm text-slate-400">Only allow-listed administrator emails can sign in</p>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Sign-in method"
          className="mb-5 grid grid-cols-2 gap-1 rounded-lg bg-slate-800/60 p-1 text-sm"
        >
          <button
            type="button"
            role="tab"
            aria-selected={method === "code"}
            onClick={() => switchMethod("code")}
            className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
              method === "code" ? "bg-slate-700 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Email code
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={method === "password"}
            onClick={() => switchMethod("password")}
            className={`rounded-md px-3 py-1.5 font-medium transition-colors ${
              method === "password" ? "bg-slate-700 text-white" : "text-slate-400 hover:text-slate-200"
            }`}
          >
            Password
          </button>
        </div>

        {info && <p className="mb-4 rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-200">{info}</p>}
        {error && (
          <p role="alert" className="mb-4 flex gap-2 rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0" /> {error}
          </p>
        )}

        {method === "password" ? (
          <form onSubmit={signInWithPassword} className="space-y-4">
            <div className="text-sm">
              <label htmlFor="admin-email" className="mb-1 block text-slate-300">
                Administrator email
              </label>
              <input
                id="admin-email"
                type="email"
                required
                autoComplete="username"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className={inputClass}
                placeholder="admin@example.com"
              />
            </div>
            <div className="text-sm">
              <label htmlFor="admin-password" className="mb-1 block text-slate-300">
                Password
              </label>
              <div className="relative">
                <input
                  id="admin-password"
                  type={showPassword ? "text" : "password"}
                  required
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className={`${inputClass} pr-10`}
                  placeholder="Your password"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-slate-400 hover:text-slate-200"
                >
                  {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-brand-500 px-4 py-2 font-medium text-white hover:bg-brand-400 disabled:opacity-60"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Sign in
            </button>
            <p className="text-xs text-slate-500">
              Password sign-in works only for accounts where an administrator has set a password.
              Emailed sign-in codes keep working as before.
            </p>
          </form>
        ) : step === "email" ? (
          <form onSubmit={requestCode} className="space-y-4">
            <div className="text-sm">
              <label htmlFor="admin-email" className="mb-1 block text-slate-300">
                Administrator email
              </label>
              <input
                id="admin-email"
                type="email"
                required
                autoComplete="username"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className={inputClass}
                placeholder="admin@example.com"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-brand-500 px-4 py-2 font-medium text-white hover:bg-brand-400 disabled:opacity-60"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Send sign-in code
            </button>
          </form>
        ) : (
          <form onSubmit={verify} className="space-y-5">
            <div>
              <p className="mb-3 text-sm text-slate-300">Enter the six-digit code sent to {email}</p>
              <CodeInput value={code} onChange={setCode} label="Administrator sign-in code" autoFocus />
            </div>
            <button
              type="submit"
              disabled={busy || code.length !== 6}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-brand-500 px-4 py-2 font-medium text-white hover:bg-brand-400 disabled:opacity-60"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} Sign in
            </button>
            <button
              type="button"
              onClick={() => {
                setStep("email");
                setCode("");
                setInfo("");
              }}
              className="w-full text-sm text-slate-400 hover:text-white"
            >
              Use a different email
            </button>
          </form>
        )}

        <div className="mt-6 flex flex-col gap-2 border-t border-slate-800 pt-4 text-xs text-slate-500">
          <Link
            to="/"
            className="inline-flex items-center gap-1.5 transition-colors hover:text-slate-300"
          >
            <ArrowLeft className="h-3.5 w-3.5" />
            Back to the website
          </Link>
          <Link to="/support" className="transition-colors hover:text-slate-300">
            Not an administrator? Visit the Support Center
          </Link>
        </div>
      </div>
    </div>
  );
}
