import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  adminAiAddModel,
  adminAiDeleteModel,
  adminAiModels,
  adminAiProviders,
  adminAiTestModel,
  adminAiUpdateModel,
  adminAiUpdateSettings,
  type AiModel,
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

const SUGGESTED_MODELS = ["deepseek-flash", "glm-5.3"];

export default function AdminAiModels() {
  const [models, setModels] = useState<AiModel[]>([]);
  const [providers, setProviders] = useState<AiProvider[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");
  const [testResult, setTestResult] = useState("");
  const [busyId, setBusyId] = useState<number | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [confirming, setConfirming] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({
    providerId: "",
    modelId: "",
    displayName: "",
    enabled: false,
    notes: "",
  });

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    const [m, p] = await Promise.all([adminAiModels(), adminAiProviders()]);
    setLoading(false);
    if (!m.ok) {
      setLoadError(m.message);
      return;
    }
    if (!p.ok) {
      setLoadError(p.message);
      return;
    }
    setModels(m.models);
    setProviders(p.providers);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  function resetForm() {
    setForm({ providerId: "", modelId: "", displayName: "", enabled: false, notes: "" });
    setEditing(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setNotice("");
    setActionError("");
    if (!form.providerId || !form.modelId.trim()) {
      setActionError("Select a provider and enter a model identifier.");
      return;
    }
    setSaving(true);
    const result = editing
      ? await adminAiUpdateModel(editing, {
          displayName: form.displayName.trim() || form.modelId.trim(),
          enabled: form.enabled,
          notes: form.notes,
        })
      : await adminAiAddModel({
          providerId: Number(form.providerId),
          modelId: form.modelId.trim(),
          displayName: form.displayName.trim() || form.modelId.trim(),
          enabled: form.enabled,
          notes: form.notes,
        });
    setSaving(false);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setNotice(editing ? "Model updated." : "Model registered. Run a test before enabling it.");
    resetForm();
    await load();
  }

  async function toggle(model: AiModel) {
    if (busyId !== null) return;
    setBusyId(model.id);
    setActionError("");
    const result = await adminAiUpdateModel(model.id, { enabled: !model.enabled });
    setBusyId(null);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setNotice(`${model.display_name || model.model_id} ${model.enabled ? "disabled" : "enabled"}.`);
    await load();
  }

  async function test(model: AiModel) {
    if (busyId !== null) return;
    setBusyId(model.id);
    setTestResult("");
    const result = await adminAiTestModel(model.id);
    setBusyId(null);
    if (!result.ok) {
      setTestResult(`Test failed: ${result.message}`);
      return;
    }
    setTestResult(
      result.model_available
        ? `${model.model_id} is available (HTTP ${result.http_status ?? "—"}).`
        : `${model.model_id} is not available (HTTP ${result.http_status ?? "—"})${
            result.error_code ? ` · ${result.error_code}` : ""
          }`
    );
  }

  async function setRouting(kind: "default_model_id" | "fallback_model_id", modelId: number | null) {
    if (busyId !== null) return;
    setBusyId(-1);
    setActionError("");
    const result = await adminAiUpdateSettings({ [kind]: modelId });
    setBusyId(null);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setNotice(`${kind === "default_model_id" ? "Default" : "Fallback"} model updated.`);
    await load();
  }

  async function remove(model: AiModel) {
    if (busyId !== null) return;
    setBusyId(model.id);
    setActionError("");
    const result = await adminAiDeleteModel(model.id);
    setBusyId(null);
    setConfirming(null);
    if (!result.ok) {
      setActionError(result.message);
      return;
    }
    setNotice(`${model.display_name || model.model_id} deleted.`);
    if (editing === model.id) resetForm();
    await load();
  }

  const currentDefault = models.find((m) => m.is_default);
  const currentFallback = models.find((m) => m.is_fallback);

  return (
    <div className="space-y-6">
      <AiPageHeader
        eyebrow="AI · Models"
        title="Model management"
        description="Register models against a provider, test availability, enable scheduling, and choose the default and fallback models. Disabled models never participate in routing."
      />

      {notice && <AiAlert kind="success">{notice}</AiAlert>}
      {actionError && <AiAlert>{actionError}</AiAlert>}
      {testResult && <AiAlert kind="info">{testResult}</AiAlert>}

      <AiCard title="Routing roles">
        <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
          <div>
            <label htmlFor="ai-default-model" className={aiLabel}>Default model</label>
            <select
              id="ai-default-model"
              value={currentDefault?.id ?? ""}
              disabled={busyId !== null || models.length === 0}
              onChange={(e) => void setRouting("default_model_id", e.target.value ? Number(e.target.value) : null)}
              className={aiInput}
            >
              <option value="">Not configured</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>{m.display_name || m.model_id}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ai-fallback-model" className={aiLabel}>Fallback model</label>
            <select
              id="ai-fallback-model"
              value={currentFallback?.id ?? ""}
              disabled={busyId !== null || models.length === 0}
              onChange={(e) => void setRouting("fallback_model_id", e.target.value ? Number(e.target.value) : null)}
              className={aiInput}
            >
              <option value="">Not configured</option>
              {models.map((m) => (
                <option key={m.id} value={m.id}>{m.display_name || m.model_id}</option>
              ))}
            </select>
          </div>
        </div>
      </AiCard>

      <form onSubmit={submit} noValidate className="space-y-4 rounded-xl border border-slate-800 bg-slate-900 p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-semibold">{editing ? "Edit model" : "Add model"}</h2>
          {editing && (
            <button type="button" onClick={resetForm} className={aiGhostButton}>Cancel edit</button>
          )}
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="ai-model-provider" className={aiLabel}>Provider</label>
            <select
              id="ai-model-provider"
              value={form.providerId}
              disabled={editing !== null}
              onChange={(e) => setForm({ ...form, providerId: e.target.value })}
              className={aiInput}
            >
              <option value="">Select a provider</option>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>{p.display_name || p.name}</option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="ai-model-id" className={aiLabel}>Upstream model ID</label>
            <input
              id="ai-model-id"
              list="ai-njfu-model-suggestions"
              value={form.modelId}
              disabled={editing !== null}
              onChange={(e) => setForm({ ...form, modelId: e.target.value })}
              placeholder="deepseek-flash"
              className={aiInput}
            />
            <datalist id="ai-njfu-model-suggestions">
              {SUGGESTED_MODELS.map((id) => <option key={id} value={id} />)}
            </datalist>
            <p className="mt-1.5 text-xs text-slate-500">
              First phase: deepseek-flash, glm-5.3. The server rejects unregistered NJFU models.
            </p>
          </div>
          <div>
            <label htmlFor="ai-model-display" className={aiLabel}>Display name</label>
            <input
              id="ai-model-display"
              value={form.displayName}
              onChange={(e) => setForm({ ...form, displayName: e.target.value })}
              placeholder="DeepSeek Flash"
              className={aiInput}
            />
          </div>
          <div className="flex items-end">
            <label htmlFor="ai-model-enabled" className="flex items-center gap-2 text-sm text-slate-200">
              <input
                id="ai-model-enabled"
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
                className="h-4 w-4 rounded border-slate-600 bg-slate-800"
              />
              Enabled
            </label>
          </div>
        </div>
        <button type="submit" disabled={saving} className={aiButton}>
          {saving ? "Saving…" : editing ? "Save changes" : "Add model"}
        </button>
      </form>

      <AiCard title="Registered models" aside={<span className="text-xs text-slate-500">{loading ? "Loading…" : `${models.length} total`}</span>}>
        {loading ? (
          <AiLoading label="Loading models…" />
        ) : loadError ? (
          <div className="space-y-3 p-5">
            <AiAlert>{loadError}</AiAlert>
            <button type="button" onClick={() => void load()} className={aiGhostButton}>Retry</button>
          </div>
        ) : models.length === 0 ? (
          <AiEmpty>No models registered. Add deepseek-flash and glm-5.3 against the NJFU provider.</AiEmpty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-slate-950/60 text-xs uppercase tracking-wide text-slate-500">
                <tr>
                  <th scope="col" className="px-5 py-3 font-medium">Model</th>
                  <th scope="col" className="px-5 py-3 font-medium">Provider</th>
                  <th scope="col" className="px-5 py-3 font-medium">Role</th>
                  <th scope="col" className="px-5 py-3 font-medium">State</th>
                  <th scope="col" className="px-5 py-3 font-medium">Verified</th>
                  <th scope="col" className="px-5 py-3 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {models.map((m) => (
                  <tr key={m.id}>
                    <td className="px-5 py-3">
                      <p className="font-medium text-slate-100">{m.display_name || m.model_id}</p>
                      <p className="mt-0.5 font-mono text-xs text-slate-500">{m.model_id}</p>
                    </td>
                    <td className="px-5 py-3 text-xs text-slate-400">{m.provider_name ?? `Provider #${m.provider_id}`}</td>
                    <td className="px-5 py-3">
                      <div className="flex flex-wrap gap-1.5">
                        {m.is_default && <AiBadge tone="good">Default</AiBadge>}
                        {m.is_fallback && <AiBadge tone="neutral">Fallback</AiBadge>}
                        {!m.is_default && !m.is_fallback && <span className="text-xs text-slate-500">—</span>}
                      </div>
                    </td>
                    <td className="px-5 py-3">
                      <AiBadge tone={m.enabled ? "good" : "warn"}>{m.enabled ? "Enabled" : "Disabled"}</AiBadge>
                    </td>
                    <td className="whitespace-nowrap px-5 py-3 text-xs text-slate-500">
                      {formatTimestamp(m.last_verified_at)}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <div className="flex flex-wrap items-center justify-end gap-1.5">
                        <button type="button" disabled={busyId !== null} onClick={() => void toggle(m)} className={aiGhostButton}>
                          {m.enabled ? "Disable" : "Enable"}
                        </button>
                        <button type="button" disabled={busyId !== null} onClick={() => void test(m)} className={aiGhostButton}>
                          Test
                        </button>
                        {!m.is_default && (
                          <button type="button" disabled={busyId !== null} onClick={() => void setRouting("default_model_id", m.id)} className={aiGhostButton}>
                            Set default
                          </button>
                        )}
                        {!m.is_fallback && (
                          <button type="button" disabled={busyId !== null} onClick={() => void setRouting("fallback_model_id", m.id)} className={aiGhostButton}>
                            Set fallback
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busyId !== null}
                          onClick={() => {
                            setEditing(m.id);
                            setForm({
                              providerId: String(m.provider_id),
                              modelId: m.model_id,
                              displayName: m.display_name,
                              enabled: m.enabled,
                              notes: m.notes ?? "",
                            });
                          }}
                          className={aiGhostButton}
                        >
                          Edit
                        </button>
                        {confirming === m.id ? (
                          <>
                            <button
                              type="button"
                              disabled={busyId !== null}
                              onClick={() => void remove(m)}
                              aria-label={`Confirm delete ${m.model_id}`}
                              className={aiDangerButton}
                            >
                              Confirm
                            </button>
                            <button type="button" onClick={() => setConfirming(null)} className={aiGhostButton}>Cancel</button>
                          </>
                        ) : (
                          <button
                            type="button"
                            onClick={() => setConfirming(m.id)}
                            aria-label={`Delete ${m.model_id}`}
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
