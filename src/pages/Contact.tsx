import { useState, useEffect, useRef, type FormEvent } from "react";
import {
  Mail,
  Send,
  AlertCircle,
  CheckCircle2,
  Info,
  Loader2,
  ShieldCheck,
  RefreshCw,
} from "lucide-react";
import SEO from "../components/SEO";
import CodeInput from "../components/CodeInput";
import { useScrollReveal } from "../hooks/useScrollReveal";
import { useEmailVerification } from "../hooks/useEmailVerification";
import { SITE_CONFIG, SERVICES } from "../config/site";

interface FormErrors {
  name?: string;
  email?: string;
  service?: string;
  subject?: string;
  message?: string;
}

type Status = "idle" | "submitting" | "success" | "error";

/** Shape returned by POST /api/contact on a 400. */
interface ApiErrorBody {
  ok: false;
  error: string;
  fields?: FormErrors;
  message?: string;
}

/** Mutable copy of the default site config, typed loosely for env overrides. */
const API_BASE = SITE_CONFIG.apiBaseUrl;

export default function Contact() {
  useScrollReveal();

  const [formData, setFormData] = useState({
    name: "",
    email: "",
    service: "",
    subject: "",
    message: "",
  });
  const [errors, setErrors] = useState<FormErrors>({});
  const [status, setStatus] = useState<Status>("idle");
  const [submitError, setSubmitError] = useState<string>("");

  // Honeypot: real users never see or fill this.
  const [honeypot, setHoneypot] = useState("");
  // Signed timestamp issued by the API, used for anti-bot submit timing.
  const formTokenRef = useRef<string>("");

  // Email verification step. Only active when an API is configured — without
  // one there is nothing to verify against, and the form keeps its original
  // static behaviour.
  const normalizedEmail = formData.email.trim().toLowerCase();
  const verification = useEmailVerification({ email: normalizedEmail });

  // UI state alone is never authoritative. The proof returned by the server
  // is bound to one address, so it must match the address currently in the
  // form before the submission is allowed.
  const emailProofReady =
    verification.isVerified && verification.verifiedEmail === normalizedEmail;

  // Drives the "please verify first" nudge when the visitor tries to submit
  // without completing the step.
  const [needsVerification, setNeedsVerification] = useState(false);

  // Fetch a fresh token when the form mounts. Failure is non-fatal:
  // it only means the timing check will reject the submission until reload.
  useEffect(() => {
    if (!API_BASE) return;
    let cancelled = false;

    fetch(`${API_BASE}/api/contact/token`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data?.token) formTokenRef.current = data.token;
      })
      .catch(() => {
        /* Token is a spam signal, not a hard requirement. */
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const validate = (): boolean => {
    const newErrors: FormErrors = {};

    if (!formData.name.trim()) {
      newErrors.name = "Name is required.";
    } else if (formData.name.trim().length < 2) {
      newErrors.name = "Name must be at least 2 characters.";
    } else if (formData.name.trim().length > 100) {
      newErrors.name = "Name must be 100 characters or fewer.";
    }

    if (!formData.email.trim()) {
      newErrors.email = "Email is required.";
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email.trim())) {
      newErrors.email = "Please enter a valid email address.";
    } else if (formData.email.trim().length > 254) {
      newErrors.email = "Email must be 254 characters or fewer.";
    }

    if (!formData.service) {
      newErrors.service = "Please select a service.";
    }

    if (formData.subject.trim().length > 120) {
      newErrors.subject = "Subject must be 120 characters or fewer.";
    }

    if (!formData.message.trim()) {
      newErrors.message = "Message is required.";
    } else if (formData.message.trim().length < 10) {
      newErrors.message = "Message must be at least 10 characters.";
    } else if (formData.message.trim().length > 5000) {
      newErrors.message = "Message must be 5000 characters or fewer.";
    }

    setErrors(newErrors);
    return Object.keys(newErrors).length === 0;
  };

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>
  ) => {
    const { name, value } = e.target;
    setFormData((prev) => ({ ...prev, [name]: value }));
    // Clear field error on change
    if (errors[name as keyof FormErrors]) {
      setErrors((prev) => ({ ...prev, [name]: undefined }));
    }
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (status === "submitting") return;

    // Verification runs before the full-field validation so the visitor is
    // told about the blocking step first, not about a field further down the
    // form they have not reached yet.
    if (API_BASE && !emailProofReady) {
      setNeedsVerification(true);
      // If the address itself is fine and a code has not been requested,
      // start that for them rather than just showing a warning.
      if (formData.email.trim() && !errors.email && verification.phase === "idle") {
        void verification.requestCode();
      }
      return;
    }

    if (!validate()) return;

    setNeedsVerification(false);
    setSubmitError("");

    // No API configured — keep the original static-site behaviour
    // so the deployed site is unchanged until VITE_API_BASE_URL is set.
    if (!API_BASE) {
      setStatus("success");
      return;
    }

    setStatus("submitting");

    try {
      const res = await fetch(`${API_BASE}/api/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // A paused sandbox can take up to ~45s to wake.
        signal: AbortSignal.timeout(60_000),
        body: JSON.stringify({
          ...formData,
          website: honeypot,
          formToken: formTokenRef.current,
          emailProofToken: verification.proofToken,
        }),
      });

      if (res.ok) {
        setStatus("success");
        setFormData({ name: "", email: "", service: "", subject: "", message: "" });
        setHoneypot("");
        // The proof was tied to the address just submitted; a fresh message
        // needs a fresh verification.
        verification.reset();
        setNeedsVerification(false);
        return;
      }

      const body = (await res.json().catch(() => null)) as ApiErrorBody | null;

      if (body?.error === "validation_failed" && body.fields) {
        setErrors(body.fields);
        setStatus("error");
        setSubmitError("Please correct the highlighted fields.");
        return;
      }

      if (body?.error === "rate_limited") {
        setStatus("error");
        setSubmitError(
          "Too many submissions. Please wait a few minutes and try again."
        );
        return;
      }

      // The server is the final authority on proof validity. If it rejects
      // the token, discard the whole verification step instead of leaving the
      // form in a state that will keep failing on every submit.
      if (
        body?.error === "email_verification_required" ||
        body?.error === "email_verification_invalid" ||
        body?.error === "email_verification_expired"
      ) {
        verification.reset();
        setNeedsVerification(true);
        setStatus("error");
        setSubmitError(
          body.message || "Your email verification is no longer valid. Verify your email again before sending."
        );
        return;
      }

      setStatus("error");
      setSubmitError(
        body?.message || "We could not send your message. Please try again."
      );
    } catch {
      setStatus("error");
      setSubmitError(
        "Network error — the message was not sent. Please try again, or email us directly."
      );
    }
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
        description="Get in touch with Nexora for IT consulting, software development, technical support, or technology solutions."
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
                Whether you have a specific project in mind or just want to
                explore what's possible, send us a message and we'll get back to
                you.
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

                {/* Note about form */}
                {!API_BASE && (
                  <div className="mt-8 flex items-start gap-3 rounded-lg bg-slate-50 p-4 text-xs leading-relaxed text-slate-500">
                    <Info className="mt-0.5 h-4 w-4 flex-shrink-0 text-slate-400" />
                    <p>
                      The contact form below includes front-end validation only.
                      To receive submissions, connect it to a backend or email
                      service. Until then, please use the email address above for
                      inquiries.
                    </p>
                  </div>
                )}
              </div>

              {/* Form */}
              <div className="reveal lg:col-span-3" data-reveal-delay="100">
                <form
                  onSubmit={handleSubmit}
                  noValidate
                  className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-8"
                >
                  <h2 className="text-xl font-bold text-slate-900">
                    Send a Message
                  </h2>
                  <p className="mt-2 text-sm text-slate-500">
                    Fill out the form below and we'll get back to you.
                  </p>

                  {/* Success message */}
                  {status === "success" && (
                    <div className="mt-6 flex items-start gap-3 rounded-lg border border-green-200 bg-green-50 p-4">
                      <CheckCircle2 className="mt-0.5 h-5 w-5 flex-shrink-0 text-green-600" />
                      <div>
                        {API_BASE ? (
                          <>
                            <p className="text-sm font-semibold text-green-800">
                              Message sent successfully.
                            </p>
                            <p className="mt-1 text-xs text-green-700">
                              Thank you for getting in touch. We typically
                              respond within 1–2 business days.
                            </p>
                          </>
                        ) : (
                          <>
                            <p className="text-sm font-semibold text-green-800">
                              Form validation passed.
                            </p>
                            <p className="mt-1 text-xs text-green-700">
                              Your message has been validated successfully.
                              However, no backend email service is currently
                              configured — please send your inquiry directly to{" "}
                              {SITE_CONFIG.contactEmails.map((email, idx) => (
                                <span key={email}>
                                  <a
                                    href={`mailto:${email}`}
                                    className="font-semibold underline"
                                  >
                                    {email}
                                  </a>
                                  {idx < SITE_CONFIG.contactEmails.length - 1
                                    ? " or "
                                    : "."}
                                </span>
                              ))}
                            </p>
                          </>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Error message */}
                  {status === "error" && submitError && (
                    <div
                      role="alert"
                      className="mt-6 flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4"
                    >
                      <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-red-600" />
                      <div>
                        <p className="text-sm font-semibold text-red-800">
                          Message not sent.
                        </p>
                        <p className="mt-1 text-xs text-red-700">{submitError}</p>
                      </div>
                    </div>
                  )}

                  <div className="mt-6 space-y-5">
                    {/* Name */}
                    <div>
                      <label
                        htmlFor="name"
                        className="mb-1.5 block text-sm font-medium text-slate-700"
                      >
                        Name <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="text"
                        id="name"
                        name="name"
                        value={formData.name}
                        onChange={handleChange}
                        className={inputClass("name")}
                        placeholder="Your name"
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
                        htmlFor="email"
                        className="mb-1.5 block text-sm font-medium text-slate-700"
                      >
                        Email <span className="text-red-500">*</span>
                      </label>
                      <input
                        type="email"
                        id="email"
                        name="email"
                        value={formData.email}
                        onChange={handleChange}
                        className={inputClass("email")}
                        placeholder="you@example.com"
                        aria-invalid={!!errors.email}
                      />
                      {errors.email && (
                        <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                          <AlertCircle className="h-3 w-3" />
                          {errors.email}
                        </p>
                      )}

                      {/* Email verification — shown only when a backend is
                          configured. Sits inside the Email field so the
                          relationship to the address above is obvious. */}
                      {API_BASE && (
                        <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
                          {verification.phase === "verified" ? (
                            <div className="flex items-start gap-2.5">
                              <ShieldCheck className="mt-0.5 h-4 w-4 flex-shrink-0 text-green-600" />
                              <div className="min-w-0">
                                <p className="text-xs font-semibold text-green-800">
                                  Email verified
                                </p>
                                <p className="mt-0.5 break-all text-xs text-green-700">
                                  {normalizedEmail}
                                </p>
                              </div>
                            </div>
                          ) : (
                            <>
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <p className="text-xs font-medium text-slate-700">
                                  {verification.phase === "awaiting" ||
                                  verification.phase === "verifying"
                                    ? `Verification code sent to ${normalizedEmail}`
                                    : "Verify your email address first"}
                                </p>
                                <button
                                  type="button"
                                  onClick={() => void verification.requestCode()}
                                  disabled={
                                    verification.phase === "sending" ||
                                    verification.cooldown > 0 ||
                                    !formData.email.trim() ||
                                    !!errors.email
                                  }
                                  className="inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs font-semibold text-brand-600 transition-colors hover:bg-brand-50 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-transparent"
                                >
                                  {verification.phase === "sending" ? (
                                    <>
                                      <Loader2 className="h-3 w-3 animate-spin" />
                                      Sending...
                                    </>
                                  ) : verification.cooldown > 0 ? (
                                    <>
                                      <RefreshCw className="h-3 w-3" />
                                      Resend in {verification.cooldown}s
                                    </>
                                  ) : verification.phase === "idle" ? (
                                    <>
                                      <Mail className="h-3 w-3" />
                                      Send code
                                    </>
                                  ) : (
                                    <>
                                      <RefreshCw className="h-3 w-3" />
                                      Resend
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
                                  <div className="flex items-center justify-between gap-2">
                                    <p className="text-[11px] text-slate-500">
                                      The code is valid for 10 minutes and can be used once.
                                    </p>
                                    <button
                                      type="button"
                                      onClick={() => void verification.submitCode()}
                                      disabled={verification.phase === "verifying"}
                                      className="rounded-md bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-60"
                                    >
                                      {verification.phase === "verifying" ? "Verifying..." : "Verify"}
                                    </button>
                                  </div>
                                </div>
                              )}

                              {verification.error && (
                                <p
                                  role="alert"
                                  className="mt-2 flex items-start gap-1 text-xs text-red-600"
                                >
                                  <AlertCircle className="mt-0.5 h-3 w-3 flex-shrink-0" />
                                  <span>{verification.error}</span>
                                </p>
                              )}

                              {needsVerification &&
                                !verification.error &&
                                verification.phase === "idle" && (
                                  <p
                                    role="alert"
                                    className="mt-2 flex items-start gap-1 text-xs text-amber-700"
                                  >
                                    <AlertCircle className="mt-0.5 h-3 w-3 flex-shrink-0" />
                                    <span>Verify your email address before sending your message.</span>
                                  </p>
                                )}
                            </>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Service */}
                    <div>
                      <label
                        htmlFor="service"
                        className="mb-1.5 block text-sm font-medium text-slate-700"
                      >
                        Service Needed <span className="text-red-500">*</span>
                      </label>
                      <select
                        id="service"
                        name="service"
                        value={formData.service}
                        onChange={handleChange}
                        className={inputClass("service")}
                        aria-invalid={!!errors.service}
                      >
                        <option value="">Select a service...</option>
                        {SERVICES.map((s) => (
                          <option key={s.id} value={s.title}>
                            {s.title}
                          </option>
                        ))}
                        <option value="Other">Other / Not sure yet</option>
                      </select>
                      {errors.service && (
                        <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                          <AlertCircle className="h-3 w-3" />
                          {errors.service}
                        </p>
                      )}
                    </div>

                    {/* Subject (optional) */}
                    <div>
                      <label
                        htmlFor="subject"
                        className="mb-1.5 block text-sm font-medium text-slate-700"
                      >
                        Subject
                      </label>
                      <input
                        type="text"
                        id="subject"
                        name="subject"
                        value={formData.subject}
                        onChange={handleChange}
                        maxLength={120}
                        className={inputClass("subject")}
                        placeholder="Brief summary of your inquiry (optional)"
                        aria-invalid={!!errors.subject}
                      />
                      {errors.subject && (
                        <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                          <AlertCircle className="h-3 w-3" />
                          {errors.subject}
                        </p>
                      )}
                    </div>

                    {/* Message */}
                    <div>
                      <label
                        htmlFor="message"
                        className="mb-1.5 block text-sm font-medium text-slate-700"
                      >
                        Message <span className="text-red-500">*</span>
                      </label>
                      <textarea
                        id="message"
                        name="message"
                        value={formData.message}
                        onChange={handleChange}
                        rows={5}
                        maxLength={5000}
                        className={`${inputClass("message")} resize-y`}
                        placeholder="Tell us about your project or technical challenge..."
                        aria-invalid={!!errors.message}
                      />
                      {errors.message && (
                        <p className="mt-1.5 flex items-center gap-1 text-xs text-red-600">
                          <AlertCircle className="h-3 w-3" />
                          {errors.message}
                        </p>
                      )}
                    </div>

                    {/* Honeypot — hidden from users and assistive tech.
                        Bots that fill every input get silently discarded. */}
                    <div className="hidden" aria-hidden="true">
                      <label htmlFor="website">Website</label>
                      <input
                        type="text"
                        id="website"
                        name="website"
                        tabIndex={-1}
                        autoComplete="off"
                        value={honeypot}
                        onChange={(e) => setHoneypot(e.target.value)}
                      />
                    </div>

                    {/* Submit */}
                    <button
                      type="submit"
                      disabled={status === "submitting"}
                      className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-70"
                    >
                      {status === "submitting" ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Sending...
                        </>
                      ) : API_BASE && !emailProofReady ? (
                        <>
                          <ShieldCheck className="h-4 w-4" />
                          Verify Email to Send
                        </>
                      ) : (
                        <>
                          <Send className="h-4 w-4" />
                          Send Message
                        </>
                      )}
                    </button>
                  </div>
                </form>
              </div>
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
