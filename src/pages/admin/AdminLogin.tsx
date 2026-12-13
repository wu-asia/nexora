import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { AlertCircle, Loader2, ShieldCheck } from "lucide-react";
import CodeInput from "../../components/CodeInput";
import { adminSendCode, adminVerifyCode, setCsrfToken } from "../../api/admin";

type Step = "email" | "code";

export default function AdminLogin() {
  const navigate = useNavigate();
  const [step, setStep] = useState<Step>("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);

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
    setInfo(`验证码已发送至 ${email.trim()}，有效期 ${result.expiresInSeconds ?? 600} 秒。`);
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
    if (result.csrfToken) setCsrfToken(result.csrfToken);
    navigate("/admin", { replace: true });
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-950 px-4 text-slate-100">
      <div className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 shadow-xl sm:p-8">
        <div className="mb-6 flex items-center gap-3">
          <ShieldCheck className="h-7 w-7 text-brand-400" />
          <div>
            <h1 className="text-xl font-semibold">客服管理后台</h1>
            <p className="text-sm text-slate-400">仅允许白名单管理员邮箱登录</p>
          </div>
        </div>

        {info && <p className="mb-4 rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-200">{info}</p>}
        {error && (
          <p role="alert" className="mb-4 flex gap-2 rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">
            <AlertCircle className="h-4 w-4 shrink-0" /> {error}
          </p>
        )}

        {step === "email" ? (
          <form onSubmit={requestCode} className="space-y-4">
            <label className="block text-sm">
              <span className="mb-1 block text-slate-300">管理员邮箱</span>
              <input
                type="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-800 px-3 py-2 outline-none focus:border-brand-400"
                placeholder="admin@example.com"
              />
            </label>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-brand-500 px-4 py-2 font-medium text-white hover:bg-brand-400 disabled:opacity-60"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} 发送登录验证码
            </button>
          </form>
        ) : (
          <form onSubmit={verify} className="space-y-5">
            <div>
              <p className="mb-3 text-sm text-slate-300">输入发送到 {email} 的六位验证码</p>
              <CodeInput value={code} onChange={setCode} label="管理员登录验证码" autoFocus />
            </div>
            <button
              type="submit"
              disabled={busy || code.length !== 6}
              className="inline-flex w-full items-center justify-center gap-2 rounded-lg bg-brand-500 px-4 py-2 font-medium text-white hover:bg-brand-400 disabled:opacity-60"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />} 登录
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
              使用其他邮箱
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
