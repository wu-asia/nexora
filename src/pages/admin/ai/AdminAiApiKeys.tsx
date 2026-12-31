import { useCallback, useEffect, useState, type FormEvent } from "react";
import { KeyRound } from "lucide-react";
import {
  adminAiDeleteProviderSecret,
  adminAiProviders,
  adminAiSetProviderSecret,
  type AiProvider,
} from "../../../api/admin";
import {
  AiAlert,
  AiBadge,
  AiCard,
  AiEmpty,
  AiLoading,
  AiPageHeader,
  aiButton,
  aiDangerButton,
  aiGhostButton,
  aiInput,
  aiLabel,
  formatTimestamp,
} from "../../../components/admin/ai/AiUi";

/**
 * Only the masked hint is ever rendered. The plaintext key is typed into a
 * password field, sent once over the existing CSRF-protected write helper and
 * immediately cleared from component state; the server stores AES-256-GCM
 * ciphertext and returns only `***xxxx`.
 */
export default function AdminAiApiKeys() {
  const [providers, setProviders] = useState<AiProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [removing, setRemoving] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    const result = await adminAiProviders();
    setLoading(false);
    if (!result.ok) {
      setLoadError(result.message);
      return;
    }
    setProviders(result.providers);
    setSelected((current) => current ?? result.providers[0]?.id ?? null);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || selected === null) return;
    setNotice("");
    setError("");
    if (!apiKey.trim()) {
      setError("Enter an API key.");
      return;
    }
    setSaving(true);
    const result = await adminAiSetProviderSecret(selected, apiKey.trim());
    setApiKey("");
    setSaving(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice("API key stored encrypted. Only the masked hint is shown below.");
    await load();
  }

  async function remove(id: number) {
    if (removing !== null) return;
    setRemoving(id);
    setError("");
    const result = await adminAiDeleteProviderSecret(id);
    setRemoving(null);
    setConfirming(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice("API key removed. Requests through this provider will fail until a new key is set.");
    await load();
  }

  return (
    <div className="space-y-6">
      <AiPageHeader
        eyebrow="AI · Credentials"
        title="API key management"
        description="Set or rotate the encrypted credential for each provider. Plaintext keys are never returned by the API, never logged, and never rendered here — only a masked hint."
      />

      {notice && <AiAlert kind="success">{notice}</AiAlert>}
      {error && <AiAlert>{error}</AiAlert>}

      <form onSubmit={save} noValidate className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
        <div className="flex items-center gap-2">
          <KeyRound className="h-5 w-5 text-brand-400" />
          <h2 className="text-lg font-semibold">Set / rotate API key</h2>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="ai-secret-provider" className={aiLabel}>Provider</label>
            <select
              id="ai-secret-provider"
              value={selected ?? ""}
              onChange={(e) => setSelected(e.target.value ? Number(e.target.value) : null)}
              className={aiInput}
            >
              <option value="">Select a provider</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>{p.display_name || p.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ai-secret-value" className={aiLabel}>API key</label>
            <input
              id="ai-secret-value"
              type="password"
              autoComplete="off"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Paste the key once"
              className={aiInput}
            />
            <p className="mt-1.5 text-xs text-slate-500">
              Stored with AES-256-GCM. Submitting again rotates to a new secret version.
            </p>
          </div>
        </div>
        <button type="submit" disabled={saving || selected === null} className={aiButton}>
          {saving ? "Saving…" : "Save API key"}
        </button>
      </form>

      <AiCard title="Configured keys">
        {loading ? (
          <AiLoading label="Loading key status…" />
        ) : loadError ? (
          <div className="space-y-3 p-5">
            <AiAlert>{loadError}</AiAlert>
            <button type="button" onClick={() => void load()} className={aiGhostButton}>Retry</button>
          </div>
        ) : providers.length === 0 ? (
          <AiEmpty>No providers exist yet. Create a provider before configuring a key.</AiEmpty>
        ) : (
          <ul className="divide-y divide-slate-800">
            {providers.map((p) => (
              <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                <div>
                  <p className="font-medium text-slate-100">{p.display_name || p.name}</p>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    <AiBadge tone={p.secret ? "good" : "warn"}>
                      {p.secret ? "Configured" : "Not configured"}
                    </AiBadge>
                    {p.secret && (
                      <span className="font-mono text-xs text-slate-300">{p.secret.key_hint ?? "***"}</span>
                    )}
                  </div>
                  {p.secret && (
                    <p className="mt-1.5 text-xs text-slate-500">
                      v{p.secret.secret_version} · {p.secret.algorithm} · activated {formatTimestamp(p.secret.activated_at)}
                    </p>
                  )}
                </div>
                {p.secret &&
                  (confirming === p.id ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs text-slate-400">Remove this key?</span>
                      <button
                        type="button"
                        disabled={removing !== null}
                        onClick={() => void remove(p.id)}
                        aria-label={`Confirm remove key for ${p.name}`}
                        className={aiDangerButton}
                      >
                        Confirm
                      </button>
                      <button type="button" onClick={() => setConfirming(null)} className={aiGhostButton}>Cancel</button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirming(p.id)}
                      aria-label={`Remove key for ${p.name}`}
                      className={aiDangerButton}
                    >
                      Remove key
                    </button>
                  ))}
              </li>
            ))}
          </ul>
        )}
      </AiCard>
    </div>
  );
}
