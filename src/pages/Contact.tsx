import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, Navigate } from "react-router-dom";
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Info,
  Loader2,
  Mail,
  Send,
  ShieldCheck,
  UserRound,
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
import { useOptionalAccount } from "../context/AccountContext";

interface FormErrors {
  name?: string;
  email?: string;
  type?: string;
  title?: string;
  description?: string;
}

type SubmitStatus = "idle" | "submitting" | "success" | "error";

interface CreatedTicket {
  reference: string;
  accessToken: string;
  subject: string;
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
  name: "",
  email: "",
  type: "" as FeedbackType | "",
  title: "",
  description: "",
};

/**
 * Guest contact form.
 *
 * Guests submit through the existing unified ticket API (/api/feedback):
 * the email is verified first, then the ticket carries a reference and an
 * access code that the lookup page (/ticket) already understands. Signed-in
 * users never see this guest form — they are redirected to their Tickets page.
 */
export default function Contact() {
  useScrollReveal();

  const account = useOptionalAccount();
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

  const refreshFormToken = useCallback(async () => {
    if (!apiConfigured) return;
    const result = await getFeedbackToken();
    if (result.ok) formTokenRef.current = result.token;
  }, [apiConfigured]);

  useEffect(() => {
    void refreshFormToken();
  }, [refreshFormToken]);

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

  // Signed-in regular users use Tickets; never show them the guest form.
  // When no provider is mounted (e.g. an isolated page test) this is a guest.
  if (account?.status === "authenticated") {
    return <Navigate to="/account/tickets" replace />;
  }
  if (account?.status === "loading") {
    return (
      <div
        role="status"
        className="flex min-h-[50vh] items-center justify-center gap-2 text-sm text-slate-500"
      >
        <Loader2 className="h-4 w-4 animate-spin" />
        Checking your session...
      </div>
    );
  }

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

    const name = formData.name.trim();
    if (!name) {
      next.name = "Enter your name.";
    } else if (name.length < limits.name.min || name.length > limits.name.max) {
      next.name = `Your name must be between ${limits.name.min} and ${limits.name.max} characters.`;
    }

    const email = formData.email.trim();
    if (!email) {
      next.email = "Enter your email address.";
    } else if (!EMAIL_RE.test(email) || email.length > 254) {
      next.email = "Enter a valid email address.";
    }

    if (!formData.type) {
      next.type = "Choose a category.";
    }

    const subject = formData.title.trim();
    if (!subject) {
      next.title = "Enter a subject.";
    } else if (subject.length < limits.title.min || subject.length > limits.title.max) {
      next.title = `The subject must be between ${limits.title.min} and ${limits.title.max} characters.`;
    }

    const message = formData.description.trim();
    if (!message) {
      next.description = "Enter a message.";
    } else if (
      message.length < limits.description.min ||
      message.length > limits.description.max
    ) {
      next.description = `The message must be between ${limits.description.min} and ${limits.description.max} characters.`;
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
          subject: result.ticket?.title ?? formData.title.trim(),
        });
        setStatus("success");
        setFormData(EMPTY_FORM);
        setHoneypot("");
        verification.reset();
        void refreshFormToken();
        return;
      }

      if (result.ok) {
        setStatus("error");
        setSubmitError("The submission was not confirmed. Refresh the page and try again.");
        return;
      }

      if (result.code === "validation_failed" && result.fields) {
        setErrors({
          name: result.fields.name,
          email: result.fields.email,
          type: result.fields.type,
          title: result.fields.title,
          description: result.fields.description,
        });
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
        title="Contact"
        description="Get in touch with Nexora for IT consulting, software development, or technical support. Verify your email and receive a ticket reference to track replies."
        path="/contact"
      />
      <div className="pt-16 md:pt-18">
        {/* Hero */}
        <section className="relative overflow-hidden bg-ink-900 py-24 text-white md:py-32">
          <div className="absolute inset-0 grid-bg" />
          <div className="absolute -left-32 top-10 h-80 w-80 rounded-full bg-brand-600/20 blur-[120px]" />
          <div className="absolute -right-32 bottom-10 h-80 w-80 rounded-full bg-accent-600/20 blur-[120px]" />
          <div className="container-mw container-px relative z-10">
            <div className="reveal mx-auto max-w-3xl text-center">
              <span className="text-sm font-semibold uppercase tracking-wider text-brand-400">
                Get in Touch
              </span>
              <h1 className="mt-3 text-4xl font-extrabold tracking-tight md:text-5xl">
                Let's talk about your project.
              </h1>
              <p className="mt-6 text-lg leading-relaxed text-slate-300">
                Whether you have a specific project in mind or need technical
                help, send us a message. Once your email is verified we open a
                support ticket and give you a reference so you can track every
                reply.
              </p>
            </div>
          </div>
        </section>

        {/* Contact content */}
        <section className="section-py bg-white">
          <div className="container-mw container-px">
            <div className="grid gap-12 lg:grid-cols-5">
              {/* Info sidebar */}
              <div className="reveal lg:col-span-2">
                <h2 className="text-xl font-bold text-slate-900">
                  Contact Information
                </h2>
                <p className="mt-3 text-sm leading-relaxed text-slate-600">
                  Reach out via email or the contact form. We typically respond
                  within 1–2 business days.
                </p>

                <div className="mt-8 space-y-4">
                  {SITE_CONFIG.contactEmails.map((email) => (
                    <a
                      key={email}
                      href={`mailto:${email}`}
                      className="flex items-center gap-4 rounded-xl border border-slate-200 p-4 transition-colors hover:border-brand-300 hover:bg-brand-50/50"
                    >
                      <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
                        <Mail className="h-5 w-5" />
                      </div>
                      <div>
                        <p className="text-xs font-medium text-slate-500">Email</p>
                        <p className="text-sm font-semibold text-slate-900">
                          {email}
                        </p>
                      </div>
                    </a>
                  ))}
                </div>

                <div className="mt-8 space-y-4">
                  <div className="card">
                    <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-50 text-brand-600">
                      <ShieldCheck className="h-5 w-5" />
                    </div>
                    <h2 className="mt-4 text-lg font-bold text-slate-900">
                      Before you submit
                    </h2>
                    <ul className="mt-4 space-y-3 text-sm leading-relaxed text-slate-600">
                      <li>· Verify your email address so we can open your ticket.</li>
                      <li>· Include the steps to reproduce, the exact error, and when it happened.</li>
                      <li>· Keep the ticket reference and access code — a lookup needs both.</li>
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
                      and Contact opens your Tickets page instead.
                    </p>
                  </div>
                </div>
              </div>

              {/* Form */}
              <div className="reveal lg:col-span-3" data-reveal-delay="100">
                {status === "success" && created ? (
                  <div className="rounded-2xl border border-green-200 bg-green-50/60 p-6 shadow-sm md:p-8">
                    <div className="flex items-start gap-3">
                      <CheckCircle2 className="mt-0.5 h-6 w-6 flex-shrink-0 text-green-600" />
                      <div className="min-w-0">
                        <h2 className="text-xl font-bold text-green-900">Ticket created</h2>
                        <p className="mt-2 text-sm leading-relaxed text-green-800">
                          We received “{created.subject}”. Save the reference and access code below.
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
                    </dl>

                    <p className="mt-4 text-xs leading-relaxed text-green-800">
                      Enter both values on the lookup page to see progress and our
                      replies. The access code is shown only once; this tab keeps a
                      copy, so paste your own copy somewhere safe before closing it.
                    </p>

                    <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                      <Link to="/ticket" className="btn-primary flex-1">
                        Track my ticket
                      </Link>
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
                    <h2 className="text-xl font-bold text-slate-900">Send a Message</h2>
                    <p className="mt-2 text-sm text-slate-500">
                      Fields marked <span className="text-red-500">*</span> are required.
                    </p>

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
                          <p className="text-sm font-semibold text-red-800">Message not sent.</p>
                          <p className="mt-1 text-xs text-red-700">{submitError}</p>
                        </div>
                      </div>
                    )}

                    <div className="mt-6 space-y-5">
                      {/* Name */}
                      <div>
                        <label
                          htmlFor="contact-name"
                          className="mb-1.5 block text-sm font-medium text-slate-700"
                        >
                          Name <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="contact-name"
                          name="name"
                          type="text"
                          value={formData.name}
                          onChange={handleChange}
                          className={inputClass("name")}
                          placeholder="Your name"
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

                      {/* Email */}
                      <div>
                        <label
                          htmlFor="contact-email"
                          className="mb-1.5 block text-sm font-medium text-slate-700"
                        >
                          Email <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="contact-email"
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

                      {/* Category */}
                      <div>
                        <label
                          htmlFor="contact-category"
                          className="mb-1.5 block text-sm font-medium text-slate-700"
                        >
                          Category <span className="text-red-500">*</span>
                        </label>
                        <select
                          id="contact-category"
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

                      {/* Subject */}
                      <div>
                        <label
                          htmlFor="contact-subject"
                          className="mb-1.5 block text-sm font-medium text-slate-700"
                        >
                          Subject <span className="text-red-500">*</span>
                        </label>
                        <input
                          id="contact-subject"
                          name="title"
                          type="text"
                          value={formData.title}
                          onChange={handleChange}
                          className={inputClass("title")}
                          placeholder="Brief summary of your inquiry"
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

                      {/* Message */}
                      <div>
                        <label
                          htmlFor="contact-message"
                          className="mb-1.5 block text-sm font-medium text-slate-700"
                        >
                          Message <span className="text-red-500">*</span>
                        </label>
                        <textarea
                          id="contact-message"
                          name="description"
                          value={formData.description}
                          onChange={handleChange}
                          rows={6}
                          maxLength={limits.description.max}
                          className={`${inputClass("description")} resize-y`}
                          placeholder="Tell us what happened or what you need help with..."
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

                      {/* Honeypot — hidden from users and assistive tech. */}
                      <div className="hidden" aria-hidden="true">
                        <label htmlFor="contact-website">Website</label>
                        <input
                          id="contact-website"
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
                            Submitting...
                          </>
                        ) : apiConfigured && !emailProofReady ? (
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
