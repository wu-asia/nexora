import { useEffect, useState, type FormEvent } from "react";
import {
  adminAddEmailDomain,
  adminDeleteEmailDomain,
  adminEmailDomains,
  type EmailDomainEntry,
} from "../../api/admin";

/**
 * Settings → Email domain allowlist.
 *
 * The list, add and delete actions are all server-backed; nothing here is a
 * hardcoded allowlist. Deleting a domain affects only future registrations and
 * verifications — existing accounts and sessions are untouched.
 */
export default function AdminEmailDomains() {
  const [domains, setDomains] = useState<EmailDomainEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [domainInput, setDomainInput] = useState("");
  const [adding, setAdding] = useState(false);
  const [fieldError, setFieldError] = useState("");
  const [addError, setAddError] = useState("");

  const [notice, setNotice] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState("");

  async function load() {
    setLoading(true);
    setLoadError("");
    const result = await adminEmailDomains();
    setLoading(false);
    if (!result.ok) {
      setLoadError(result.message);
      return;
    }
    setDomains(result.domains);
  }

  useEffect(() => {
    void load();
  }, []);

  async function add(event: FormEvent) {
    event.preventDefault();
    if (adding) return;
    setAddError("");
    setFieldError("");
    setNotice("");
    setDeleteError("");

    const value = domainInput.trim();
    if (!value) {
      setFieldError("Enter an email domain.");
      return;
    }

    setAdding(true);
    const result = await adminAddEmailDomain(value);
    setAdding(false);

    if (!result.ok) {
      if (result.fields?.domain) setFieldError(result.fields.domain);
      else setAddError(result.message);
      return;
    }

    setDomainInput("");
    setNotice(`${result.domain.domain} is now allowed for registration.`);
    await load();
  }

  async function confirmDelete(domain: string) {
    if (deleting) return;
    setDeleting(domain);
    setDeleteError("");
    setNotice("");

    const result = await adminDeleteEmailDomain(domain);
    setDeleting(null);
    setConfirming(null);

    if (!result.ok) {
      setDeleteError(result.message);
      return;
    }

    setNotice(`${domain} was removed from the allowlist. Existing accounts are unaffected.`);
    await load();
  }

  return (
    <div className="space-y-6">
      <header>
        <p className="text-xs font-semibold uppercase tracking-wider text-slate-400">Settings</p>
        <h1 className="mt-1 text-2xl font-semibold">Email domain allowlist</h1>
        <p className="mt-2 text-sm text-slate-400">
          New registrations and email verification are only accepted from domains on this list.
          Changes take effect immediately; removing a domain does not affect existing accounts or
          their sessions.
        </p>
      </header>

      {addError && (
        <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">
          {addError}
        </p>
      )}
      {deleteError && (
        <p role="alert" className="rounded-lg bg-rose-500/10 p-3 text-sm text-rose-200">
          {deleteError}
        </p>
      )}
      {notice && (
        <p role="status" className="rounded-lg bg-emerald-500/10 p-3 text-sm text-emerald-200">
          {notice}
        </p>
      )}

      <form
        onSubmit={add}
        noValidate
        className="rounded-xl border border-slate-800 bg-slate-900 p-5"
      >
        <label htmlFor="allowlist-domain" className="mb-1.5 block text-sm font-medium text-slate-200">
          Add email domain
        </label>
        <div className="flex flex-wrap items-start gap-3">
          <div className="min-w-48 flex-1">
            <input
              id="allowlist-domain"
              type="text"
              inputMode="email"
              autoComplete="off"
              value={domainInput}
              onChange={(event) => {
                setDomainInput(event.target.value);
                if (fieldError) setFieldError("");
              }}
              placeholder="example.com"
              aria-invalid={!!fieldError}
              aria-describedby={fieldError ? "allowlist-domain-error" : "allowlist-domain-hint"}
              className={`w-full rounded-lg border bg-slate-800 px-3 py-2 text-sm text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-brand-500/30 ${
                fieldError ? "border-rose-500/60" : "border-slate-700"
              }`}
            />
            {fieldError ? (
              <p id="allowlist-domain-error" role="alert" className="mt-1.5 text-xs text-rose-300">
                {fieldError}
              </p>
            ) : (
              <p id="allowlist-domain-hint" className="mt-1.5 text-xs text-slate-500">
                Enter a bare domain such as gmail.com (no @, scheme or path). Matching is exact and
                case-insensitive.
              </p>
            )}
          </div>
          <button
            type="submit"
            disabled={adding}
            className="rounded-lg bg-brand-500 px-4 py-2 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-60"
          >
            {adding ? "Adding…" : "Add domain"}
          </button>
        </div>
      </form>

      <section className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900">
        <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-5 py-4">
          <h2 className="text-lg font-semibold">Allowed domains</h2>
          <span className="text-xs text-slate-500">
            {loading ? "Loading…" : `${domains.length} domain${domains.length === 1 ? "" : "s"}`}
          </span>
        </div>

        {loading ? (
          <p role="status" className="p-5 text-sm text-slate-400">
            Loading email domains…
          </p>
        ) : loadError ? (
          <div role="alert" className="space-y-3 p-5 text-sm text-rose-200">
            <p>{loadError}</p>
            <button
              type="button"
              onClick={() => void load()}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
            >
              Retry
            </button>
          </div>
        ) : domains.length === 0 ? (
          <p className="p-5 text-sm text-slate-400">
            No email domains are allowed yet. New registrations will be rejected until a domain is
            added.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[520px] text-left text-sm">
              <thead className="bg-slate-950/60 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="px-5 py-3 font-medium">
                    Domain
                  </th>
                  <th scope="col" className="px-5 py-3 font-medium">
                    Added
                  </th>
                  <th scope="col" className="px-5 py-3 text-right font-medium">
                    Action
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {domains.map((item) => (
                  <tr key={item.domain}>
                    <td className="px-5 py-3 font-mono text-slate-100">{item.domain}</td>
                    <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-400">
                      {item.createdAt}
                    </td>
                    <td className="px-5 py-3 text-right">
                      {confirming === item.domain ? (
                        <div className="flex flex-wrap items-center justify-end gap-2">
                          <span className="text-xs text-slate-400">Remove this domain?</span>
                          <button
                            type="button"
                            disabled={deleting === item.domain}
                            onClick={() => void confirmDelete(item.domain)}
                            aria-label={`Confirm delete ${item.domain}`}
                            className="rounded-lg border border-rose-500/50 bg-rose-500/10 px-2.5 py-1 text-xs text-rose-200 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            {deleting === item.domain ? "Removing…" : "Confirm"}
                          </button>
                          <button
                            type="button"
                            disabled={deleting === item.domain}
                            onClick={() => setConfirming(null)}
                            aria-label={`Cancel delete ${item.domain}`}
                            className="rounded-lg border border-slate-700 px-2.5 py-1 text-xs text-slate-300 disabled:cursor-not-allowed disabled:opacity-60"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setDeleteError("");
                            setNotice("");
                            setConfirming(item.domain);
                          }}
                          aria-label={`Delete ${item.domain}`}
                          className="rounded-lg border border-rose-500/40 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/10"
                        >
                          Delete
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
