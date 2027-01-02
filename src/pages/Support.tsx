import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  AlertCircle,
  ArrowDown,
  CheckCircle2,
  Copy,
  Info,
  LifeBuoy,
  Loader2,
  Search,
  Send,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import SEO from "../components/SEO";
import EmailVerificationCard from "../components/support/EmailVerificationCard";
import TurnstileWidget, { type TurnstileHandle } from "../components/TurnstileWidget";
import {
  createTicket,
  getFeedbackMeta,
  getFeedbackToken,
  type FeedbackLimits,
  type FeedbackType,
  type FeedbackTypeOption,
} from "../api/feedback";
import { createAccountTicket } from "../api/account";
import { useOptionalAccount } from "../context/AccountContext";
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
  accessToken?: string;
  title: string;
  /** True when created from a signed-in account session (no email proof). */
  accountOwned: boolean;
}

const DEFAULT_TYPES: FeedbackTypeOption[] = [
  { value: "bug", label: "Bug report", description: "Something is broken or behaves incorrectly" },
  { value: "feature", label: "Feature request", description: "A capability you would like added or improved" },
  { value: "question", label: "Question", description: "You need information or help" },
  { value: "other", label: "Other", description: "None of the above" },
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

  const account = useOptionalAccount();
  const accountUser = account?.status === "authenticated" ? account.user : null;
  const signedIn = accountUser !== null;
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
  const supportCaptchaRef = useRef<TurnstileHandle>(null);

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
    if (!signedIn) {
      const email = formData.email.trim();
      if (!email) {
        next.email = "Enter your email address.";
      } else if (!EMAIL_RE.test(email) || email.length > 254) {
        next.email = "Enter a valid email address.";
      }
    }

    const name = formData.name.trim();
    if (name && (name.length < limits.name.min || name.length > limits.name.max)) {
      next.name = `Your name must be between ${limits.name.min} and ${limits.name.max} characters.`;
    }

    if (!formData.type) {
      next.type = "Choose a category.";
    }

    const title = formData.title.trim();
    if (!title) {
      next.title = "Enter a subject.";
    } else if (title.length < limits.title.min || title.length > limits.title.max) {
      next.title = `The subject must be between ${limits.title.min} and ${limits.title.max} characters.`;
    }

    const description = formData.description.trim();
    if (!description) {
      next.description = "Enter a description.";
    } else if (
      description.length < limits.description.min ||
      description.length > limits.description.max
    ) {
      next.description = `The description must be between ${limits.description.min} and ${limits.description.max} characters.`;
    }

    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (submittingRef.current || status === "submitting") return;

    if (!apiConfigured) {
      setStatus("error");
      setSubmitError("The support service is not configured. Please contact us by email instead.");
      return;
    }

    // Signed-in accounts are already verified and submit through the account
    // API: the session is the identity, so no email field or email proof is
    // involved. Ownership is enforced server-side on the session user id.
    if (signedIn) {
      if (!validate()) return;

      setErrors({});
      setSubmitError("");
      setNeedsVerification(false);
      submittingRef.current = true;
      setStatus("submitting");

      try {
        const result = await createAccountTicket({
          type: formData.type as FeedbackType,
          title: formData.title.trim(),
          description: formData.description.trim(),
          name: formData.name.trim() || undefined,
          turnstileToken: supportCaptchaRef.current?.getToken() || undefined,
        });

        if (result.ok) {
          supportCaptchaRef.current?.reset();
          setCreated({
            reference: result.reference,
            title: result.ticket.title || formData.title.trim(),
            accountOwned: true,
          });
          setStatus("success");
          setFormData(EMPTY_FORM);
          setHoneypot("");
          return;
        }

        // Tokens are single-use: re-arm the widget for the next attempt.
        supportCaptchaRef.current?.reset();

        if (result.fields) {
          const fields: FormErrors = {};
          if (result.fields.type) fields.type = result.fields.type;
          if (result.fields.title) fields.title = result.fields.title;
          if (result.fields.description) fields.description = result.fields.description;
          if (result.fields.name) fields.name = result.fields.name;
          setErrors(fields);
        }

        if (result.code === "unauthorized") {
          setSubmitError("Your session has expired. Please sign in again or submit as a guest.");
          await account?.refresh();
        } else if (result.code === "validation_failed" && result.fields) {
          setSubmitError("Check the fields highlighted in the form.");
        } else {
          setSubmitError(result.message);
        }
        setStatus("error");
        return;
      } finally {
        submittingRef.current = false;
      }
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
        turnstileToken: supportCaptchaRef.current?.getToken() || undefined,
      });

      if (result.ok && result.reference && result.accessToken) {
        supportCaptchaRef.current?.reset();
        saveTicketCredentials({
          reference: result.reference,
          accessToken: result.accessToken,
        });
        setCreated({
          reference: result.reference,
          accessToken: result.accessToken,
          title: result.ticket?.title ?? formData.title.trim(),
          accountOwned: false,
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
        supportCaptchaRef.current?.reset();
        setStatus("error");
        setSubmitError("The submission was not confirmed. Refresh the page and try again.");
        return;
      }

      // Tokens are single-use: re-arm the widget for the next attempt.
      supportCaptchaRef.current?.reset();
      if (result.code === "validation_failed" && result.fields) {
        setErrors(result.fields);
        setSubmitError("Check the fields highlighted in the form.");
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
    if (!created?.accessToken) return;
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
                Need help? Open a ticket.
              </h1>
              <p className="mt-6 text-lg leading-relaxed text-slate-300">
                Tell us what went wrong and we will follow up. You get a ticket
                reference and an access code, so you can check progress and replies
                at any time.
              </p>

              {/* Both entry points are visible before the form on mobile */}
              <div className="mt-8 flex flex-col items-center justify-center gap-3 sm:flex-row">
                <a href="#new-ticket" className="btn-primary w-full sm:w-auto">
                  Submit feedback
                  <ArrowDown className="h-4 w-4" />
                </a>
                <Link to="/ticket" className="btn-ghost-light w-full sm:w-auto">
                  <Search className="h-4 w-4" />
                  Track a ticket
                </Link>
              </div>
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
                    Before you submit
                  </h2>
                  <ul className="mt-4 space-y-3 text-sm leading-relaxed text-slate-600">
                    {signedIn ? (
                      <>
                        <li>· You are signed in — your account email is already verified, so no extra code is needed.</li>
                        <li>· Include the steps to reproduce, the exact error, and when it happened.</li>
                        <li>· Every ticket you submit here is listed under My tickets.</li>
                      </>
                    ) : (
                      <>
                        <li>· Use a mailbox that can receive the code, so we can confirm the request is yours.</li>
                        <li>· Include the steps to reproduce, the exact error, and when it happened.</li>
                        <li>· Keep the ticket reference and access code — a lookup needs both.</li>
                      </>
                    )}
                  </ul>
                </div>

                <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-5 text-xs leading-relaxed text-slate-500">
                  <Info className="mt-0.5 h-4 w-4 flex-shrink-0 text-slate-400" />
                  <p>
                    Already have a ticket?{" "}
                    <Link to="/ticket" className="mx-1 font-semibold text-brand-600 hover:underline">
                      Track a ticket
                    </Link>{" "}
                    to read the replies. You can also email {SITE_CONFIG.contactEmails[0]} directly.
                  </p>
                </div>

                {signedIn ? (
                  <div className="flex items-start gap-3 rounded-xl border border-brand-100 bg-brand-50/50 p-5 text-xs leading-relaxed text-slate-600">
                    <UserRound className="mt-0.5 h-4 w-4 flex-shrink-0 text-brand-500" />
                    <p>
                      This ticket will be linked to {accountUser?.email}.{" "}
                      <Link to="/account/tickets" className="mx-1 font-semibold text-brand-600 hover:underline">
                        My tickets
                      </Link>{" "}
                      shows every ticket on your account.
                    </p>
                  </div>
                ) : (
                  <div className="flex items-start gap-3 rounded-xl border border-brand-100 bg-brand-50/50 p-5 text-xs leading-relaxed text-slate-600">
                    <UserRound className="mt-0.5 h-4 w-4 flex-shrink-0 text-brand-500" />
                    <p>
                      Submitting as a guest works without an account. Prefer to keep
                      every ticket together?{" "}
                      <Link to="/register" className="mx-1 font-semibold text-brand-600 hover:underline">
                        Create an account
                      </Link>{" "}
                      or{" "}
                      <Link to="/login" className="mx-1 font-semibold text-brand-600 hover:underline">
                        sign in
                      </Link>{" "}
                      and submit from your account page instead.
                    </p>
                  </div>
                )}
              </aside>

              <div className="reveal scroll-mt-24 lg:col-span-3" data-reveal-delay="100" id="new-ticket">
                {status === "success" && created ? (
                  <div className="rounded-2xl border border-green-200 bg-green-50/60 p-6 shadow-sm md:p-8">
                    <div className="flex items-start gap-3">
                      <CheckCircle2 className="mt-0.5 h-6 w-6 flex-shrink-0 text-green-600" />
                      <div className="min-w-0">
                        <h2 className="text-xl font-bold text-green-900">
                          Ticket created
                        </h2>
                        <p className="mt-2 text-sm leading-relaxed text-green-800">
                          {created.accountOwned
                            ? `We received “${created.title}”. It is linked to your account.`
                            : `We received “${created.title}”. Save the reference and access code below.`}
                        </p>
                      </div>
                    </div>

                    <dl className="mt-6 space-y-4 rounded-xl border border-green-200 bg-white p-5">
                      <div>
                        <dt className="text-xs font-medium text-slate-500">Ticket reference</dt>
                        <dd className="mt-1 font-mono text-lg font-bold tracking-wide text-slate-900">
                          {created.reference}
                        </dd>
                      </div>
                      {!created.accountOwned && created.accessToken && (
                        <div>
                          <dt className="text-xs font-medium text-slate-500">Access code</dt>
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
                              {copied ? "Copied" : "Copy"}
                            </button>
                          </dd>
                        </div>
                      )}
                    </dl>

                    <p className="mt-4 text-xs leading-relaxed text-green-800">
                      {created.accountOwned
                        ? "Follow its status and replies from My tickets at any time."
                        : "Enter both values on the lookup page to see progress and our replies. The access code is shown only once; this tab keeps a copy, so paste your own copy somewhere safe before closing it."}
                    </p>

                    <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                      {created.accountOwned ? (
                        <Link
                          to={`/account/tickets/${created.reference}`}
                          className="btn-primary flex-1"
                        >
                          View my ticket
                        </Link>
                      ) : (
                        <Link to="/ticket" className="btn-primary flex-1">
                          Track my ticket
                        </Link>
                      )}
                      <button type="button" onClick={startAnother} className="btn-secondary flex-1">
                        Submit another
                      </button>
                    </div>
                  </div>
                ) : (
                  <form
                    onSubmit={handleSubmit}
                    noValidate
                    className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-8"
                  >
                    <h2 className="text-xl font-bold text-slate-900">Create a ticket</h2>
                    <p className="mt-2 text-sm text-slate-500">
                      Fields marked <span className="text-red-500">*</span> are required.
                    </p>

                    {signedIn && accountUser && (
                      <div className="mt-5 flex items-start gap-3 rounded-lg border border-brand-100 bg-brand-50/60 p-4 text-xs leading-relaxed text-slate-600">
                        <UserRound className="mt-0.5 h-4 w-4 flex-shrink-0 text-brand-500" />
                        <p>
                          Signed in as{" "}
                          <span className="font-semibold text-slate-800">{accountUser.email}</span>.
                          No email verification is needed — this ticket is attached to your account.
                        </p>
                      </div>
                    )}

                    {!apiConfigured && (
                      <div
                        role="status"
                        className="mt-5 flex items-start gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs leading-relaxed text-amber-800"
                      >
                        <Info className="mt-0.5 h-4 w-4 flex-shrink-0" />
                        <span>The support service is not configured yet. Please contact us by email.</span>
                      </div>
                    )}

                    {status === "error" && submitError && (
                      <div
                        role="alert"
                        className="mt-5 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4"
                      >
                        <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-red-600" />
                        <div>
                          <p className="text-sm font-semibold text-red-800">Submission failed</p>
                          <p className="mt-1 text-xs text-red-700">{submitError}</p>
                        </div>
                      </div>
                    )}

                    <div className="mt-6 space-y-5">
                      {!signedIn && (
                        <div>
                          <label htmlFor="support-email" className="mb-1.5 block text-sm font-medium text-slate-700">
                            Email address <span className="text-red-500">*</span>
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
                      )}

                      <div>
                        <label htmlFor="support-name" className="mb-1.5 block text-sm font-medium text-slate-700">
                          Your name (optional)
                        </label>
                        <input
                          id="support-name"
                          name="name"
                          type="text"
                          value={formData.name}
                          onChange={handleChange}
                          className={inputClass("name")}
                          placeholder="e.g. Alex Chen"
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
                          Category <span className="text-red-500">*</span>
                        </label>
                        <select
                          id="support-type"
                          name="type"
                          value={formData.type}
                          onChange={handleChange}
                          className={inputClass("type")}
                          aria-invalid={!!errors.type}
                        >
                          <option value="">Choose a category...</option>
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
                          Subject <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="support-title"
                          name="title"
                          type="text"
                          value={formData.title}
                          onChange={handleChange}
                          className={inputClass("title")}
                          placeholder="One line describing the issue"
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
                          Description <span className="text-red-500">*</span>
                        </label>
                        <textarea
                          id="support-description"
                          name="description"
                          value={formData.description}
                          onChange={handleChange}
                          rows={6}
                          maxLength={limits.description.max}
                          className={`${inputClass("description")} resize-y`}
                          placeholder="What happened, what you expected, and the steps to reproduce it..."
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

                      <TurnstileWidget
                        ref={supportCaptchaRef}
                        action={signedIn ? "ticket_submit" : "guest_ticket"}
                        caption={
                          signedIn
                            ? "Ticket submissions are protected by Cloudflare Turnstile."
                            : "Guest tickets are protected by Cloudflare Turnstile."
                        }
                      />

                      <button
                        type="submit"
                        disabled={status === "submitting" || !apiConfigured}
                        className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-70"
                      >
                        {status === "submitting" ? (
                          <>
                            <Loader2 className="h-4 w-4 animate-spin" />
                            Submitting...
                          </>
                        ) : !signedIn && apiConfigured && !emailProofReady ? (
                          <>
                            <ShieldCheck className="h-4 w-4" />
                            Verify email to submit
                          </>
                        ) : (
                          <>
                            <Send className="h-4 w-4" />
                            Submit ticket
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
