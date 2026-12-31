import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  adminAiAddProvider,
  adminAiDeleteProvider,
  adminAiProviders,
  adminAiTestProvider,
  adminAiUpdateProvider,
  type AiProvider,
  type AiProviderInput,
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
 * First-phase default is NJFU AI Hub. The prefilled endpoint is a suggestion
 * only: the NJFU API contract has not been verified, so no automatic request
 * is made and the Owner must run "Test connection" before enabling.
 */
const NJFU_DEFAULTS: AiProviderInput = {
  name: "njfu-ai-hub",
  displayName: "NJFU AI Hub",
  providerType: "njfu-ai-hub",
  protocol: "openai-compatible",
  baseUrl: "https://acm.njfu.edu.cn/aihub/api/v1",
  enabled: false,
  timeoutMs: 15000,
};

const EMPTY: AiProviderInput = {
  name: "",
  displayName: "",
  providerType: "njfu-ai-hub",
  protocol: "openai-compatible",
  baseUrl: "",
  enabled: false,
  timeoutMs: 15000,
};

export default function AdminAiProviders() {
  const [providers, setProviders] = useState<AiProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [form, setForm] = useState<AiProviderInput>(EMPTY);
  const [editing, setEditing] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [testResult, setTestResult] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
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
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function resetForm() {
    setForm(EMPTY);
    setEditing(null);
    setNotice("");
    setActionError("");
    setTestResult("");
  }

  function startEdit(provider: AiProvider) {
    setEditing(provider.id);
    setForm({
      name: provider.name,
      displayName: provider.display_name,
      providerType: provider.provider_type,
      protocol: provider.protocol,
      baseUrl: provider.base_url,
      enabled: provider.enabled,
      timeoutMs: provider.timeout_ms,
      notes: provider.notes ?? "",
    });
    setNotice("");
    setActionError("");
    setTestResult("");
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setNotice("");
    setActionError("");
    setSaving(true);
    const body: AiProviderInput = {
      name: form.name.trim(),
      displayName: form.displayName?.trim() || form.name.trim(),
      providerType: form.providerType || "njfu-ai-hub",
      baseUrl: form.baseUrl.trim(),
      protocol: form.protocol,
      enabled: Boolean(form.enabled),
      timeoutMs: Number(form.timeoutMs) || 15000,
    };
    if (form.notes !== undefined) body.notes = form.notes;
    const result = editing
      ? await adminAiUpdateProvider(editing, body)
      : await adminAiAddProvider(body);
    setSaving(false);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setNotice(editing ? "Provider updated." : "Provider created.");
    resetForm();
    await load();
  }

  async function toggle(provider: AiProvider) {
    if (busyId !== null) return;
    setBusyId(provider.id);
    setActionError("");
    setNotice("");
    const result = await adminAiUpdateProvider(provider.id, { enabled: !provider.enabled });
    setBusyId(null);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setNotice(`${provider.display_name || provider.name} ${provider.enabled ? "disabled" : "enabled"}.`);
    await load();
  }

  async function test(provider: AiProvider) {
    if (busyId !== null) return;
    setBusyId(provider.id);
    setTestResult("");
    setActionError("");
    const result = await adminAiTestProvider(provider.id);
    setBusyId(null);
    if (!result.ok) {
      setTestResult(`Test failed: ${result.message}`);
      return;
    }
    setTestResult(
      result.reachable
        ? `Reachable (HTTP ${result.http_status ?? "—"}). Models: ${
            result.models?.length ? result.models.join(", ") : "none reported"
          }`
        : `Not reachable (HTTP ${result.http_status ?? "—"})${
            result.error_code ? ` · ${result.error_code}` : ""
          }`
    );
  }

  async function remove(provider: AiProvider) {
    if (busyId !== null) return;
    setBusyId(provider.id);
    setActionError("");
    const result = await adminAiDeleteProvider(provider.id);
    setBusyId(null);
    setConfirming(null);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setNotice(`${provider.display_name || provider.name} deleted.`);
    if (editing === provider.id) resetForm();
    await load();
  }

  return (
    <div className="space-y-6">
      <AiPageHeader
        eyebrow="AI · Providers"
        title="Provider management"
        description="Configure upstream AI providers. The first phase supports NJFU AI Hub only; arbitrary hosts are rejected by the server-side outbound allowlist. API keys are managed separately."
        actions={
          <Link to="/admin/ai/api-keys" className={aiGhostButton}>
            Manage API keys →
          </Link>
        }
      />

      {notice && <AiAlert kind="success">{notice}</AiAlert>}
      {actionError && <AiAlert>{actionError}</AiAlert>}
      {testResult && <AiAlert kind="info">{testResult}</AiAlert>}

      <form onSubmit={submit} noValidate className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{editing ? "Edit provider" : "Add provider"}</h2>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                resetForm();
                setForm(NJFU_DEFAULTS);
              }}
              className={aiGhostButton}
            >
              Use NJFU AI Hub defaults
            </button>
            {editing && (
              <button type="button" onClick={resetForm} className={aiGhostButton}>
                Cancel edit
              </button>
            )}
          </div>
        </div>
        <p className="text-xs text-slate-500">
          The NJFU endpoint is a suggested value, not a verified API contract. Run “Test connection”
          before enabling a provider, and set its key under API key management.
        </p>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="ai-provider-name" className={aiLabel}>Name</label>
            <input
              id="ai-provider-name"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              placeholder="njfu-ai-hub"
              className={aiInput}
            />
          </div>
          <div>
            <label htmlFor="ai-provider-display" className={aiLabel}>Display name</label>
            <input
              id="ai-provider-display"
              value={form.displayName ?? ""}
              onChange={(e) => setForm({ ...form, displayName: e.target.value })}
              placeholder="NJFU AI Hub"
              className={aiInput}
            />
          </div>
          <div className="sm:col-span-2">
            <label htmlFor="ai-provider-url" className={aiLabel}>Base URL</label>
            <input
              id="ai-provider-url"
              value={form.baseUrl}
              onChange={(e) => setForm({ ...form, baseUrl: e.target.value })}
              placeholder="https://acm.njfu.edu.cn/aihub/api/v1"
              className={aiInput}
            />
          </div>
          <div>
            <label htmlFor="ai-provider-type" className={aiLabel}>Provider type</label>
            <select
              id="ai-provider-type"
              value={form.providerType}
              onChange={(e) => setForm({ ...form, providerType: e.target.value })}
              className={aiInput}
            >
              <option value="njfu-ai-hub">njfu-ai-hub</option>
            </select>
          </div>
          <div>
            <label htmlFor="ai-provider-protocol" className={aiLabel}>Protocol</label>
            <select
              id="ai-provider-protocol"
              value={form.protocol}
              onChange={(e) => setForm({ ...form, protocol: e.target.value })}
              className={aiInput}
            >
              <option value="openai-compatible">openai-compatible</option>
              <option value="anthropic-compatible">anthropic-compatible</option>
            </select>
          </div>
          <div>
            <label htmlFor="ai-provider-timeout" className={aiLabel}>Timeout (ms)</label>
            <input
              id="ai-provider-timeout"
              type="number"
              min={1000}
              max={120000}
              value={form.timeoutMs ?? 15000}
              onChange={(e) => setForm({ ...form, timeoutMs: Number(e.target.value) })}
              className={aiInput}
            />
          </div>
          <div className="flex items-end">
            <label htmlFor="ai-provider-enabled" className="flex items-center gap-2 text-sm text-slate-200">
              <input
                id="ai-provider-enabled"
                type="checkbox"
                checked={Boolean(form.enabled)}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                className="h-4 w-4 rounded border-slate-600 bg-slate-800"
              />
              Enabled
            </label>
          </div>
        </div>
        <button type="submit" disabled={saving} className={aiButton}>
          {saving ? "Saving…" : editing ? "Save changes" : "Add provider"}
        </button>
      </form>

      <AiCard title="Configured providers" aside={<span className="text-xs text-slate-500">{loading ? "Loading…" : `${providers.length} total`}</span>}>
        {loading ? (
          <AiLoading label="Loading providers…" />
        ) : loadError ? (
          <div className="space-y-3 p-5">
            <AiAlert>{loadError}</AiAlert>
            <button type="button" onClick={() => void load()} className={aiGhostButton}>Retry</button>
          </div>
        ) : providers.length === 0 ? (
          <AiEmpty>No providers configured. Use the NJFU AI Hub defaults above to add the first one.</AiEmpty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-slate-950/60 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="px-5 py-3 font-medium">Provider</th>
                  <th scope="col" className="px-5 py-3 font-medium">Base URL</th>
                  <th scope="col" className="px-5 py-3 font-medium">State</th>
                  <th scope="col" className="px-5 py-3 font-medium">Key</th>
                  <th scope="col" className="px-5 py-3 font-medium">Checked</th>
                  <th scope="col" className="px-5 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {providers.map((p) => (
                  <tr key={p.id}>
                    <td className="px-5 py-3">
                      <p className="font-medium text-slate-100">{p.display_name || p.name}</p>
                      <p className="mt-0.5 font-mono text-xs text-slate-500">{p.name} · {p.protocol}</p>
                    </td>
                    <td className="max-w-[220px] truncate px-5 py-3 font-mono text-xs text-slate-400" title={p.base_url}>
                      {p.base_url}
                    </td>
                    <td className="px-5 py-3">
                      <AiBadge tone={p.enabled ? "good" : "warn"}>{p.enabled ? "Enabled" : "Disabled"}</AiBadge>
                    </td>
                    <td className="px-5 py-3 font-mono text-xs text-slate-300">
                      {p.secret?.key_hint ?? "—"}
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">
                      {formatTimestamp(p.last_checked_at)}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <button type="button" disabled={busyId !== null} onClick={() => void toggle(p)} className={aiGhostButton}>
                          {p.enabled ? "Disable" : "Enable"}
                        </button>
                        <button type="button" disabled={busyId !== null} onClick={() => void test(p)} className={aiGhostButton}>
                          Test
                        </button>
                        <button type="button" disabled={busyId !== null} onClick={() => startEdit(p)} className={aiGhostButton}>
                          Edit
                        </button>
                        {confirming === p.id ? (
                          <>
                            <button
                              type="button"
                              disabled={busyId !== null}
                              onClick={() => void remove(p)}
                              aria-label={`Confirm delete ${p.name}`}
                              className={aiDangerButton}
                            >
                              Confirm
                            </button>
                            <button type="button" onClick={() => setConfirming(null)} className={aiGhostButton}>
                              Cancel
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirming(p.id)}
                            aria-label={`Delete ${p.name}`}
                            className={aiDangerButton}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AiCard>
    </div>
  );
}
