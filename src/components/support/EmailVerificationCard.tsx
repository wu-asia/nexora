import {
  AlertCircle,
  CheckCircle2,
  Loader2,
  Mail,
  RefreshCw,
  ShieldCheck,
} from "lucide-react";
import CodeInput from "../CodeInput";
import type { VerificationState } from "../../hooks/useEmailVerification";

interface Props {
  /** Address currently typed in the form, already normalised by the caller. */
  email: string;
  /** False while the address itself is invalid. */
  canRequest: boolean;
  verification: VerificationState;
  /** Show the "verify first" nudge after a blocked submit. */
  showNudge: boolean;
}

/**
 * Shared visual shell around the existing verification hook and code input.
 * The logic stays in `useEmailVerification`; this component only renders it,
 * so the support form cannot invent a second verification state machine.
 */
export default function EmailVerificationCard({
  email,
  canRequest,
  verification,
  showNudge,
}: Props) {
  const requestDisabled =
    verification.phase === "sending" ||
    verification.cooldown > 0 ||
    !canRequest ||
    !email;

  return (
    <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
      {verification.phase === "verified" ? (
        <div className="flex items-start gap-2.5">
          <ShieldCheck className="mt-0.5 h-4 w-4 flex-shrink-0 text-green-600" />
          <div className="min-w-0">
            <p className="text-xs font-semibold text-green-800">邮箱已验证</p>
            <p className="mt-0.5 break-all text-xs text-green-700">{email}</p>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-slate-700">
              {verification.phase === "awaiting" || verification.phase === "verifying"
                ? `验证码已发送至 ${email}`
                : "请先验证邮箱地址"}
            </p>
            <button
              type="button"
              onClick={() => void verification.requestCode()}
              disabled={requestDisabled}
              className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-brand-600 transition-colors hover:bg-brand-50 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent"
            >
              {verification.phase === "sending" ? (
                <>
                  <Loader2 className="h-3 w-3 animate-spin" />
                  发送中...
                </>
              ) : verification.cooldown > 0 ? (
                <>
                  <RefreshCw className="h-3 w-3" />
                  {verification.cooldown}s 后可重发
                </>
              ) : verification.phase === "idle" ? (
                <>
                  <Mail className="h-3 w-3" />
                  发送验证码
                </>
              ) : (
                <>
                  <RefreshCw className="h-3 w-3" />
                  重新发送
                </>
              )}
            </button>
          </div>

          {(verification.phase === "awaiting" ||
            verification.phase === "verifying") && (
            <div className="mt-3 space-y-2.5">
              <CodeInput
                value={verification.code}
                onChange={verification.setCode}
                onComplete={(value) => void verification.submitCode(value)}
                disabled={verification.phase === "verifying"}
                invalid={!!verification.error}
                autoFocus
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[11px] text-slate-500">
                  验证码 10 分钟内有效，仅可使用一次
                </p>
                <button
                  type="button"
                  onClick={() => void verification.submitCode()}
                  disabled={verification.phase === "verifying"}
                  className="rounded-md bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {verification.phase === "verifying" ? "验证中..." : "验证"}
                </button>
              </div>
            </div>
          )}

          {verification.error && (
            <p role="alert" className="mt-2 flex items-start gap-1 text-xs text-red-600">
              <AlertCircle className="mt-0.5 h-3 w-3 flex-shrink-0" />
              <span>{verification.error}</span>
            </p>
          )}

          {showNudge && !verification.error && verification.phase === "idle" && (
            <p role="alert" className="mt-2 flex items-start gap-1 text-xs text-amber-700">
              <AlertCircle className="mt-0.5 h-3 w-3 flex-shrink-0" />
              <span>请先完成邮箱验证再提交工单。</span>
            </p>
          )}
        </>
      )}

      {verification.phase === "verified" && (
        <span className="sr-only">
          <CheckCircle2 className="h-3 w-3" />
        </span>
      )}
    </div>
  );
}
