import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Info,
  LifeBuoy,
  Loader2,
  Send,
  ShieldCheck,
} from "lucide-react";
import SEO from "../components/SEO";
import EmailVerificationCard from "../components/support/EmailVerificationCard";
import {
  createTicket,
  getFeedbackMeta,
  getFeedbackToken,
  type FeedbackLimits,
  type FeedbackType,
  type FeedbackTypeOption,
} from "../api/feedback";
import { useEmailVerification } from "../hooks/useEmailVerification";
import { getApiBaseUrl, SITE_CONFIG } from "../config/site";
import { saveTicketCredentials } from "../lib/ticketCredentials";
import { useScrollReveal } from "../hooks/useScrollReveal";

interface FormErrors {
  email?: string;
  name?: string;
  type?: string;
  title?: string;
  description?: string;
}

type SubmitStatus = "idle" | "submitting" | "success" | "error";

interface CreatedTicket {
  reference: string;
  accessToken: string;
  title: string;
}

const DEFAULT_TYPES: FeedbackTypeOption[] = [
  { value: "bug", label: "问题报告", description: "功能异常或行为不正确" },
  { value: "feature", label: "功能建议", description: "希望新增或改进的能力" },
  { value: "question", label: "咨询问题", description: "需要信息或帮助" },
  { value: "other", label: "其他", description: "不属于以上分类" },
];

const DEFAULT_LIMITS: FeedbackLimits = {
  title: { min: 4, max: 140 },
  description: { min: 20, max: 5000 },
  reply: { min: 1, max: 5000 },
  name: { min: 2, max: 80 },
};

const EMAIL_RE =
  /^[^\s@]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;

const EMPTY_FORM = {
  email: "",
  name: "",
  type: "" as FeedbackType | "",
  title: "",
  description: "",
};

export default function Support() {
  useScrollReveal();

  const apiConfigured = Boolean(getApiBaseUrl());

  const [formData, setFormData] = useState(EMPTY_FORM);
  const [errors, setErrors] = useState<FormErrors>({});
  const [status, setStatus] = useState<SubmitStatus>("idle");
  const [submitError, setSubmitError] = useState("");
  const [needsVerification, setNeedsVerification] = useState(false);
  const [honeypot, setHoneypot] = useState("");
  const [types, setTypes] = useState<FeedbackTypeOption[]>(DEFAULT_TYPES);
  const [limits, setLimits] = useState<FeedbackLimits>(DEFAULT_LIMITS);
  const [created, setCreated] = useState<CreatedTicket | null>(null);
  const [copied, setCopied] = useState(false);

  const formTokenRef = useRef("");
  const submittingRef = useRef(false);

  const normalizedEmail = formData.email.trim().toLowerCase();
  const verification = useEmailVerification({ email: normalizedEmail });

  // The API issues a signed, purpose-bound timestamp. A submission that
  // arrives faster than MIN_SUBMIT_SECONDS is rejected, so the token is
  // fetched on mount rather than immediately before the POST.
  const refreshFormToken = useCallback(async () => {
    if (!apiConfigured) return;
    const result = await getFeedbackToken();
    if (result.ok) formTokenRef.current = result.token;
  }, [apiConfigured]);

  useEffect(() => {
    void refreshFormToken();
  }, [refreshFormToken]);

  // Field limits come from the API so the UI mirrors the server instead of
  // duplicating magic numbers. The local defaults keep the page renderable
  // while the request is in flight or the backend is asleep.
  useEffect(() => {
    if (!apiConfigured) return;
    let cancelled = false;
    void getFeedbackMeta().then((result) => {
      if (cancelled || !result.ok) return;
      if (result.types.length > 0) setTypes(result.types);
      setLimits(result.limits);
    });
    return () => {
      cancelled = true;
    };
  }, [apiConfigured]);

  const emailProofReady =
    verification.isVerified && verification.verifiedEmail === normalizedEmail;

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    if (errors[name as keyof FormErrors]) {
      setErrors((prev) => ({ ...prev, [name]: undefined }));
    }
    if (name === "email") setNeedsVerification(false);
  };

  const validate = (): boolean => {
    const next: FormErrors = {};
    const email = formData.email.trim();
    if (!email) {
      next.email = "请输入邮箱地址。";
    } else if (!EMAIL_RE.test(email) || email.length > 254) {
      next.email = "请输入有效的邮箱地址。";
    }

    const name = formData.name.trim();
    if (name && (name.length < limits.name.min || name.length > limits.name.max)) {
      next.name = `姓名长度需在 ${limits.name.min}–${limits.name.max} 个字符之间。`;
    }

    if (!formData.type) {
      next.type = "请选择问题分类。";
    }

    const title = formData.title.trim();
    if (!title) {
      next.title = "请填写问题标题。";
    } else if (title.length < limits.title.min || title.length > limits.title.max) {
      next.title = `标题长度需在 ${limits.title.min}–${limits.title.max} 个字符之间。`;
    }

    const description = formData.description.trim();
    if (!description) {
      next.description = "请填写问题描述。";
    } else if (
      description.length < limits.description.min ||
      description.length > limits.description.max
    ) {
      next.description = `描述长度需在 ${limits.description.min}–${limits.description.max} 个字符之间。`;
    }

    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || status === "submitting") return;

    if (!apiConfigured) {
      setStatus("error");
      setSubmitError("客服工单服务尚未配置，请直接发送邮件联系我们。");
      return;
    }

    // UI state is never the final authority: the server re-checks the proof.
    // This gate only prevents an obvious submission before the step is done.
    if (!emailProofReady) {
      setNeedsVerification(true);
      if (normalizedEmail && !errors.email && verification.phase === "idle") {
        void verification.requestCode();
      }
      return;
    }

    if (!validate()) return;

    setErrors({});
    setSubmitError("");
    setNeedsVerification(false);
    submittingRef.current = true;
    setStatus("submitting");

    try {
      const result = await createTicket({
        type: formData.type as FeedbackType,
        title: formData.title.trim(),
        description: formData.description.trim(),
        name: formData.name.trim() || undefined,
        email: normalizedEmail,
        website: honeypot,
        formToken: formTokenRef.current,
        emailProofToken: verification.proofToken,
      });

      if (result.ok && result.reference && result.accessToken) {
        saveTicketCredentials({
          reference: result.reference,
          accessToken: result.accessToken,
        });
        setCreated({
          reference: result.reference,
          accessToken: result.accessToken,
          title: result.ticket?.title ?? formData.title.trim(),
        });
        setStatus("success");
        setFormData(EMPTY_FORM);
        setHoneypot("");
        verification.reset();
        void refreshFormToken();
        return;
      }

      if (result.ok) {
        // Honeypot path: the backend deliberately answers 201 with no ticket.
        setStatus("error");
        setSubmitError("提交未被确认，请刷新页面后重试。");
        return;
      }

      if (result.code === "validation_failed" && result.fields) {
        setErrors(result.fields);
        setSubmitError("请检查表单中标出的字段。");
      } else if (result.code === "invalid_submission") {
        setSubmitError(result.message);
        void refreshFormToken();
      } else if (
        result.code === "email_verification_required" ||
        result.code === "email_verification_invalid" ||
        result.code === "email_verification_expired"
      ) {
        verification.reset();
        setNeedsVerification(true);
        setSubmitError(result.message);
      } else {
        setSubmitError(result.message);
      }
      setStatus("error");
    } finally {
      submittingRef.current = false;
    }
  };

  const copyAccessCode = async () => {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.accessToken);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };

  const startAnother = () => {
    setCreated(null);
    setStatus("idle");
    setSubmitError("");
    setCopied(false);
    verification.reset();
  };

  const inputClass = (field: keyof FormErrors) =>
    `w-full rounded-lg border px-4 py-3 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500/20 ${
      errors[field]
        ? "border-red-300 bg-red-50 focus:border-red-400"
        : "border-slate-300 bg-white focus:border-brand-400"
    }`;

  return (
    <>
      <SEO
        title="Support Center"
        description="Report a problem, request a feature, or ask Nexora a question. Track your ticket and reply securely."
        path="/support"
      />
      <div className="pt-16 md:pt-18">
        <section className="relative overflow-hidden bg-ink-900 py-20 text-white md:py-28">
          <div className="absolute inset-0 grid-bg" />
          <div className="absolute -left-32 top-10 h-80 w-80 rounded-full bg-brand-600/20 blur-[120px]" />
          <div className="absolute -right-32 bottom-10 h-80 w-80 rounded-full bg-accent-600/20 blur-[120px]" />
          <div className="container-mw container-px relative z-10">
            <div className="reveal mx-auto max-w-3xl text-center">
              <span className="text-sm font-semibold uppercase tracking-wider text-brand-400">
                Support Center
              </span>
              <h1 className="mt-3 text-4xl font-extrabold tracking-tight md:text-5xl">
                需要帮助？提交一张工单。
              </h1>
              <p className="mt-6 text-lg leading-relaxed text-slate-300">
                告诉我们遇到了什么问题，我们会跟进处理。提交后你会获得工单编号和访问凭证，
                可随时查询进度与回复。
              </p>
            </div>
          </div>
        </section>

        <section className="section-py bg-white">
          <div className="container-mw container-px">
            <div className="mx-auto grid max-w-6xl gap-10 lg:grid-cols-5">
              <aside className="reveal space-y-5 lg:col-span-2">
                <div className="card">
                  <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
                    <LifeBuoy className="h-5 w-5" />
                  </div>
                  <h2 className="mt-4 text-lg font-bold text-slate-900">
                    提交前请了解
                  </h2>
                  <ul className="mt-4 space-y-3 text-sm leading-relaxed text-slate-600">
                    <li>· 请使用可接收验证码的邮箱，以便确认是你本人提交。</li>
                    <li>· 描述请尽量包含复现步骤、错误提示和发生时间。</li>
                    <li>· 工单编号和访问凭证请自行保存，二者缺一不可查询。</li>
                  </ul>
                </div>

                <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-5 text-xs leading-relaxed text-slate-500">
                  <Info className="mt-0.5 h-4 w-4 flex-shrink-0 text-slate-400" />
                  <p>
                    已有工单？前往
                    <Link to="/ticket" className="mx-1 font-semibold text-brand-600 hover:underline">
                      查询工单
                    </Link>
                    查看回复。也可直接邮件联系 {SITE_CONFIG.contactEmails[0]}。
                  </p>
                </div>
              </aside>

              <div className="reveal lg:col-span-3" data-reveal-delay="100">
                {status === "success" && created ? (
                  <div className="rounded-2xl border border-green-200 bg-green-50/60 p-6 shadow-sm md:p-8">
                    <div className="flex items-start gap-3">
                      <CheckCircle2 className="mt-0.5 h-6 w-6 flex-shrink-0 text-green-600" />
                      <div className="min-w-0">
                        <h2 className="text-xl font-bold text-green-900">
                          工单已创建
                        </h2>
                        <p className="mt-2 text-sm leading-relaxed text-green-800">
                          我们已收到「{created.title}」。请保存下面的编号与访问凭证。
                        </p>
                      </div>
                    </div>

                    <dl className="mt-6 space-y-4 rounded-xl border border-green-200 bg-white p-5">
                      <div>
                        <dt className="text-xs font-medium text-slate-500">工单编号</dt>
                        <dd className="mt-1 font-mono text-lg font-bold tracking-wide text-slate-900">
                          {created.reference}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-xs font-medium text-slate-500">访问凭证</dt>
                        <dd className="mt-1 flex items-start gap-2">
                          <code className="min-w-0 flex-1 break-all rounded bg-slate-100 px-2 py-1.5 font-mono text-xs text-slate-800">
                            {created.accessToken}
                          </code>
                          <button
                            type="button"
                            onClick={() => void copyAccessCode()}
                            className="inline-flex flex-shrink-0 items-center gap-1 rounded-md border border-slate-300 px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition-colors hover:border-brand-400 hover:text-brand-600"
                          >
                            <Copy className="h-3.5 w-3.5" />
                            {copied ? "已复制" : "复制"}
                          </button>
                        </dd>
                      </div>
                    </dl>

                    <p className="mt-4 text-xs leading-relaxed text-green-800">
                      在查询页输入上面两项即可查看进度和客服回复。访问凭证仅在此显示一次；
                      当前浏览器标签页会自动保存，关闭标签页后请粘贴保存的副本。
                    </p>

                    <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                      <Link to="/ticket" className="btn-primary flex-1">
                        查询我的工单
                      </Link>
                      <button type="button" onClick={startAnother} className="btn-secondary flex-1">
                        再提交一个
                      </button>
                    </div>
                  </div>
                ) : (
                  <form
                    onSubmit={handleSubmit}
                    noValidate
                    className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-8"
                  >
                    <h2 className="text-xl font-bold text-slate-900">创建新工单</h2>
                    <p className="mt-2 text-sm text-slate-500">
                      带 <span className="text-red-500">*</span> 为必填项。
                    </p>

                    {!apiConfigured && (
                      <div
                        role="status"
                        className="mt-5 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-800"
                      >
                        <Info className="mt-0.5 h-4 w-4 flex-shrink-0" />
                        <span>客服工单服务尚未配置，请直接邮件联系我们。</span>
                      </div>
                    )}

                    {status === "error" && submitError && (
                      <div
                        role="alert"
                        className="mt-5 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4"
                      >
                        <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-red-600" />
                        <div>
                          <p className="text-sm font-semibold text-red-800">提交失败</p>
                          <p className="mt-1 text-xs text-red-700">{submitError}</p>
                        </div>
                      </div>
                    )}

                    <div className="mt-6 space-y-5">
                      <div>
                        <label htmlFor="support-email" className="mb-1.5 block text-sm font-medium text-slate-700">
                          邮箱 <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="support-email"
                          name="email"
                          type="email"
                          value={formData.email}
                          onChange={handleChange}
                          className={inputClass("email")}
                          placeholder="you@example.com"
                          maxLength={254}
                          aria-invalid={!!errors.email}
                        />
                        {errors.email && (
                          <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                            <AlertCircle className="h-3 w-3" />
                            {errors.email}
                          </p>
                        )}
                        {apiConfigured && (
                          <EmailVerificationCard
                            email={normalizedEmail}
                            canRequest={!errors.email}
                            verification={verification}
                            showNudge={needsVerification}
                          />
                        )}
                      </div>

                      <div>
                        <label htmlFor="support-name" className="mb-1.5 block text-sm font-medium text-slate-700">
                          称呼（可选）
                        </label>
                        <input
                          id="support-name"
                          name="name"
                          type="text"
                          value={formData.name}
                          onChange={handleChange}
                          className={inputClass("name")}
                          placeholder="How should we address you?"
                          maxLength={limits.name.max}
                          aria-invalid={!!errors.name}
                        />
                        {errors.name && (
                          <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                            <AlertCircle className="h-3 w-3" />
                            {errors.name}
                          </p>
                        )}
                      </div>

                      <div>
                        <label htmlFor="support-type" className="mb-1.5 block text-sm font-medium text-slate-700">
                          问题分类 <span className="text-red-500">*</span>
                        </label>
                        <select
                          id="support-type"
                          name="type"
                          value={formData.type}
                          onChange={handleChange}
                          className={inputClass("type")}
                          aria-invalid={!!errors.type}
                        >
                          <option value="">请选择分类...</option>
                          {types.map((option) => (
                            <option key={option.value} value={option.value}>
                              {option.label}
                            </option>
                          ))}
                        </select>
                        {errors.type && (
                          <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                            <AlertCircle className="h-3 w-3" />
                            {errors.type}
                          </p>
                        )}
                      </div>

                      <div>
                        <label htmlFor="support-title" className="mb-1.5 block text-sm font-medium text-slate-700">
                          问题标题 <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="support-title"
                          name="title"
                          type="text"
                          value={formData.title}
                          onChange={handleChange}
                          className={inputClass("title")}
                          placeholder="一句话说明问题"
                          maxLength={limits.title.max}
                          aria-invalid={!!errors.title}
                        />
                        {errors.title && (
                          <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                            <AlertCircle className="h-3 w-3" />
                            {errors.title}
                          </p>
                        )}
                      </div>

                      <div>
                        <label htmlFor="support-description" className="mb-1.5 block text-sm font-medium text-slate-700">
                          详细描述 <span className="text-red-500">*</span>
                        </label>
                        <textarea
                          id="support-description"
                          name="description"
                          value={formData.description}
                          onChange={handleChange}
                          rows={6}
                          maxLength={limits.description.max}
                          className={`${inputClass("description")} resize-y`}
                          placeholder="请描述发生了什么、你期望的结果，以及复现步骤..."
                          aria-invalid={!!errors.description}
                        />
                        <p className="mt-1 text-right text-[11px] text-slate-400">
                          {formData.description.trim().length} / {limits.description.max}
                        </p>
                        {errors.description && (
                          <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                            <AlertCircle className="h-3 w-3" />
                            {errors.description}
                          </p>
                        )}
                      </div>

                      <div className="hidden" aria-hidden="true">
                        <label htmlFor="support-website">Website</label>
                        <input
                          id="support-website"
                          name="website"
                          type="text"
                          tabIndex={-1}
                          autoComplete="off"
                          value={honeypot}
                          onChange={(e) => setHoneypot(e.target.value)}
                        />
                      </div>

                      <button
                        type="submit"
                        disabled={status === "submitting" || !apiConfigured}
                        className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        {status === "submitting" ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            提交中...
                          </>
                        ) : apiConfigured && !emailProofReady ? (
                          <>
                            <ShieldCheck className="h-4 w-4" />
                            验证邮箱后提交
                          </>
                        ) : (
                          <>
                            <Send className="h-4 w-4" />
                            提交工单
                          </>
                        )}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
