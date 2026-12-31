import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Loader2,
  LogOut,
  PlusCircle,
  ShieldCheck,
  Ticket as TicketIcon,
  UserRound,
} from "lucide-react";
import SEO from "../../components/SEO";
import { listAccountTickets, updateAccountProfile } from "../../api/account";
import { useAccount } from "../../context/AccountContext";
import { formatTicketTime } from "../../lib/ticketFormat";

export default function AccountDashboard() {
  const navigate = useNavigate();
  const { user, updateUser, logout } = useAccount();

  const [displayName, setDisplayName] = useState(user?.displayName || "");
  const [saving, setSaving] = useState(false);
  const [nameError, setNameError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [ticketTotal, setTicketTotal] = useState<number | null>(null);
  const [signingOut, setSigningOut] = useState(false);

  useEffect(() => {
    setDisplayName(user?.displayName || "");
  }, [user?.displayName]);

  useEffect(() => {
    let cancelled = false;
    void listAccountTickets().then((result) => {
      if (cancelled) return;
      if (result.ok) setTicketTotal(result.total);
      else if (result.code === "unauthorized") {
        navigate("/login", { replace: true });
      } else setError(result.message);
    });
    return () => {
      cancelled = true;
    };
  }, [navigate]);

  async function saveName(event: FormEvent) {
    event.preventDefault();
    const clean = displayName.trim();
    if (clean.length < 2 || clean.length > 80) {
      setNameError("Name must be between 2 and 80 characters.");
      return;
    }
    setNameError("");
    setError("");
    setNotice("");
    setSaving(true);
    const result = await updateAccountProfile(clean);
    setSaving(false);
    if (!result.ok) {
      if (result.fields?.displayName) setNameError(result.fields.displayName);
      else setError(result.message);
      return;
    }
    updateUser(result.user);
    setNotice("Your profile has been updated.");
  }

  async function signOut() {
    if (signingOut) return;
    setSigningOut(true);
    await logout();
    navigate("/", { replace: true });
  }

  if (!user) return null;

  return (
    <>
      <SEO
        title="My account"
        description="Manage your Nexora account and review your support tickets."
        path="/account"
      />
      <div className="pt-16 md:pt-18">
        <section className="relative overflow-hidden bg-ink-900 py-16 text-white md:py-20">
          <div className="absolute inset-0 grid-bg" />
          <div className="absolute -left-32 top-0 h-72 w-72 rounded-full bg-brand-600/20 blur-[110px]" />
          <div className="container-mw container-px relative z-10">
            <div className="mx-auto max-w-3xl">
              <span className="text-sm font-semibold uppercase tracking-wider text-brand-400">
                Account
              </span>
              <h1 className="mt-3 text-3xl font-extrabold tracking-tight md:text-4xl">
                Welcome back, {user.displayName || user.email}
              </h1>
              <p className="mt-4 text-base text-slate-300">
                View your support tickets, update your details, or send us a new request.
              </p>
            </div>
          </div>
        </section>

        <section className="section-py bg-slate-50">
          <div className="container-mw container-px">
            <div className="mx-auto grid max-w-3xl gap-6">
              {error && (
                <p
                  role="alert"
                  className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  <span>{error}</span>
                </p>
              )}
              {notice && (
                <p
                  role="status"
                  className="flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-700"
                >
                  <CheckCircle2 className="mt-0.5 h-4 w-4 flex-shrink-0" />
                  <span>{notice}</span>
                </p>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <Link
                  to="/account/tickets"
                  className="card flex items-start gap-4"
                >
                  <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                    <TicketIcon className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-bold text-slate-900">My tickets</h2>
                    <p className="mt-1 text-sm text-slate-500">
                      {ticketTotal === null
                        ? "Loading..."
                        : `${ticketTotal} ticket${ticketTotal === 1 ? "" : "s"} submitted`}
                    </p>
                    <span className="mt-2 inline-block text-sm font-semibold text-brand-600">
                      View all tickets →
                    </span>
                  </div>
                </Link>

                <Link
                  to="/account/tickets/new"
                  className="card flex items-start gap-4"
                >
                  <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl bg-accent-50 text-accent-600">
                    <PlusCircle className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-bold text-slate-900">Submit a ticket</h2>
                    <p className="mt-1 text-sm text-slate-500">
                      Your account email is already verified.
                    </p>
                    <span className="mt-2 inline-block text-sm font-semibold text-accent-600">
                      New support ticket →
                    </span>
                  </div>
                </Link>

                <Link to="/ai-chat" className="card flex items-start gap-4">
                  <span className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
                    <Bot className="h-5 w-5" />
                  </span>
                  <div>
                    <h2 className="font-bold text-slate-900">Nexora AI assistant</h2>
                    <p className="mt-1 text-sm text-slate-500">
                      Start a conversation with our AI customer service and keep the history.
                    </p>
                    <span className="mt-2 inline-block text-sm font-semibold text-brand-600">
                      Open AI chat →
                    </span>
                  </div>
                </Link>
              </div>

              <div className="rounded-2xl border border-slate-200 bg-white p-6 shadow-sm md:p-8">
                <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900">
                  <UserRound className="h-5 w-5 text-brand-600" />
                  Profile details
                </h2>

                <dl className="mt-5 grid gap-4 text-sm sm:grid-cols-2">
                  <div>
                    <dt className="text-xs font-medium text-slate-500">Email address</dt>
                    <dd className="mt-1 flex items-center gap-1.5 font-medium text-slate-800">
                      {user.email}
                      {user.emailVerified && (
                        <span className="inline-flex items-center gap-1 rounded-full bg-green-50 px-2 py-0.5 text-[11px] font-semibold text-green-700">
                          <ShieldCheck className="h-3 w-3" />
                          Verified
                        </span>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-xs font-medium text-slate-500">Member since</dt>
                    <dd className="mt-1 font-medium text-slate-800">
                      {user.createdAt ? formatTicketTime(user.createdAt) : "—"}
                    </dd>
                  </div>
                </dl>

                <form onSubmit={saveName} noValidate className="mt-6 space-y-3">
                  <div>
                    <label htmlFor="account-display-name" className="mb-1.5 block text-sm font-medium text-slate-700">
                      Display name
                    </label>
                    <input
                      id="account-display-name"
                      type="text"
                      value={displayName}
                      onChange={(event) => {
                        setDisplayName(event.target.value);
                        if (nameError) setNameError("");
                      }}
                      className={`w-full rounded-lg border px-4 py-3 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-brand-500/20 ${
                        nameError
                          ? "border-red-300 bg-red-50"
                          : "border-slate-300 bg-white focus:border-brand-400"
                      }`}
                      placeholder="Your name"
                      maxLength={80}
                      aria-invalid={!!nameError}
                    />
                    {nameError && (
                      <p className="mt-1.5 text-xs text-red-600">{nameError}</p>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-3">
                    <button
                      type="submit"
                      disabled={saving}
                      className="btn-primary !py-2.5 disabled:cursor-not-allowed disabled:opacity-70"
                    >
                      {saving ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Saving...
                        </>
                      ) : (
                        "Save name"
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => void signOut()}
                      disabled={signingOut}
                      className="btn-secondary !py-2.5 disabled:cursor-not-allowed disabled:opacity-70"
                    >
                      {signingOut ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Signing out...
                        </>
                      ) : (
                        <>
                          <LogOut className="h-4 w-4" />
                          Sign out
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
