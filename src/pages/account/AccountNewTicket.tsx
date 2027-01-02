import { useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { AlertCircle, Loader2, Send } from "lucide-react";
import SEO from "../../components/SEO";
import { inputClass } from "../../components/account/AuthShell";
import TurnstileWidget, { type TurnstileHandle } from "../../components/TurnstileWidget";
import { createAccountTicket } from "../../api/account";
import type { FeedbackType } from "../../api/feedback";
import { useAccount } from "../../context/AccountContext";

const TYPES: Array<{ value: FeedbackType; label: string }> = [
  { value: "bug", label: "Bug report" },
  { value: "feature", label: "Feature request" },
  { value: "question", label: "Question" },
  { value: "other", label: "Other" },
];

interface FormErrors {
  type?: string;
  title?: string;
  description?: string;
  name?: string;
}

export default function AccountNewTicket() {
  const navigate = useNavigate();
  const { user } = useAccount();

  const [type, setType] = useState<FeedbackType | "">("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [name, setName] = useState(user?.displayName || "");
  const [errors, setErrors] = useState<FormErrors>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const captchaRef = useRef<TurnstileHandle>(null);

  function validate(): boolean {
    const next: FormErrors = {};
    if (!type) next.type = "Choose a category.";
    const cleanTitle = title.trim();
    if (!cleanTitle) next.title = "Enter a subject.";
    else if (cleanTitle.length < 4 || cleanTitle.length > 140) {
      next.title = "The subject must be between 4 and 140 characters.";
    }
    const cleanDescription = description.trim();
    if (!cleanDescription) next.description = "Enter a description.";
    else if (cleanDescription.length < 20 || cleanDescription.length > 5000) {
      next.description = "The description must be between 20 and 5000 characters.";
    }
    const cleanName = name.trim();
    if (cleanName && (cleanName.length < 2 || cleanName.length > 80)) {
      next.name = "Your name must be between 2 and 80 characters.";
    }
    setErrors(next);
    return Object.keys(next).length === 0;
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    if (!validate()) return;

    inFlight.current = true;
    setBusy(true);
    setError("");

    const result = await createAccountTicket({
      type: type as FeedbackType,
      title: title.trim(),
      description: description.trim(),
      name: name.trim() || undefined,
      turnstileToken: captchaRef.current?.getToken() || undefined,
    });
    inFlight.current = false;
    setBusy(false);

    if (!result.ok) {
      // Tokens are single-use: re-arm the widget for the next attempt.
      captchaRef.current?.reset();
      if (result.fields) {
        setErrors({
          type: result.fields.type,
          title: result.fields.title,
          description: result.fields.description,
          name: result.fields.name,
        });
      }
      if (result.code === "unauthorized") {
        navigate("/login", { replace: true, state: { from: "/account/tickets/new" } });
        return;
      }
      setError(result.message);
      return;
    }

    navigate(`/account/tickets/${result.reference}`, {
      replace: true,
      state: { justCreated: true },
    });
  }

  return (
    <>
      <SEO
        title="New ticket"
        description="Submit a new support ticket from your Nexora account."
        path="/account/tickets/new"
      />
      <div className="pt-16 md:pt-18">
        <section className="relative overflow-hidden bg-ink-900 py-14 text-white md:py-16">
          <div className="absolute inset-0 grid-bg" />
          <div className="container-mw container-px relative z-10">
            <span className="text-sm font-semibold uppercase tracking-wider text-brand-400">
              Account
            </span>
            <h1 className="mt-2 text-3xl font-extrabold tracking-tight md:text-4xl">
              Submit a support ticket
            </h1>
            <p className="mt-2 text-sm text-slate-300">
              Your account email {user?.email} is already verified, so there is no extra step.
            </p>
          </div>
        </section>

        <section className="section-py bg-slate-50">
          <div className="container-mw container-px">
            <div className="mx-auto max-w-2xl">
              <Link
                to="/account/tickets"
                className="mb-4 inline-block text-sm font-medium text-slate-500 hover:text-brand-600"
              >
                ← Back to my tickets
              </Link>

              <form
                onSubmit={submit}
                noValidate
                className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-8"
              >
                {error && (
                  <p
                    role="alert"
                    className="mb-5 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700"
                  >
                    <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                    <span>{error}</span>
                  </p>
                )}

                <div className="space-y-5">
                  <div>
                    <label htmlFor="new-ticket-type" className="mb-1.5 block text-sm font-medium text-slate-700">
                      Category
                    </label>
                    <select
                      id="new-ticket-type"
                      value={type}
                      onChange={(event) => {
                        setType(event.target.value as FeedbackType | "");
                        if (errors.type) setErrors((prev) => ({ ...prev, type: undefined }));
                      }}
                      className={inputClass(!!errors.type)}
                      aria-invalid={!!errors.type}
                    >
                      <option value="">Choose a category...</option>
                      {TYPES.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                    {errors.type && <p className="mt-1.5 text-xs text-red-600">{errors.type}</p>}
                  </div>

                  <div>
                    <label htmlFor="new-ticket-name" className="mb-1.5 block text-sm font-medium text-slate-700">
                      Your name (optional)
                    </label>
                    <input
                      id="new-ticket-name"
                      type="text"
                      value={name}
                      onChange={(event) => setName(event.target.value)}
                      className={inputClass(!!errors.name)}
                      placeholder="e.g. Alex Chen"
                      maxLength={80}
                      aria-invalid={!!errors.name}
                    />
                    {errors.name && <p className="mt-1.5 text-xs text-red-600">{errors.name}</p>}
                  </div>

                  <div>
                    <label htmlFor="new-ticket-title" className="mb-1.5 block text-sm font-medium text-slate-700">
                      Subject
                    </label>
                    <input
                      id="new-ticket-title"
                      type="text"
                      value={title}
                      onChange={(event) => {
                        setTitle(event.target.value);
                        if (errors.title) setErrors((prev) => ({ ...prev, title: undefined }));
                      }}
                      className={inputClass(!!errors.title)}
                      placeholder="One line describing the issue"
                      maxLength={140}
                      aria-invalid={!!errors.title}
                    />
                    {errors.title && <p className="mt-1.5 text-xs text-red-600">{errors.title}</p>}
                  </div>

                  <div>
                    <label htmlFor="new-ticket-description" className="mb-1.5 block text-sm font-medium text-slate-700">
                      Description
                    </label>
                    <textarea
                      id="new-ticket-description"
                      value={description}
                      onChange={(event) => {
                        setDescription(event.target.value);
                        if (errors.description) {
                          setErrors((prev) => ({ ...prev, description: undefined }));
                        }
                      }}
                      rows={7}
                      maxLength={5000}
                      className={`${inputClass(!!errors.description)} resize-y`}
                      placeholder="What happened, what you expected, and the steps to reproduce it..."
                      aria-invalid={!!errors.description}
                    />
                    <p className="mt-1 text-right text-[11px] text-slate-400">
                      {description.trim().length} / 5000
                    </p>
                    {errors.description && (
                      <p className="mt-1.5 text-xs text-red-600">{errors.description}</p>
                    )}
                  </div>

                  <TurnstileWidget
                    ref={captchaRef}
                    action="ticket_submit"
                    caption="Ticket submissions are protected by Cloudflare Turnstile."
                  />

                  <button
                    type="submit"
                    disabled={busy}
                    className="btn-primary w-full disabled:cursor-not-allowed disabled:opacity-70"
                  >
                    {busy ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        Submitting...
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
            </div>
          </div>
        </section>
      </div>
    </>
  );
}
