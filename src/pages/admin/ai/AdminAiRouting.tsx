import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  adminAiModels,
  adminAiSettings,
  adminAiUpdateSettings,
  type AiModel,
  type AiSettings,
} from "../../../api/admin";
import {
  AiAlert,
  AiCard,
  AiLoading,
  AiPageHeader,
  aiButton,
  aiInput,
  aiLabel,
} from "../../../components/admin/ai/AiUi";

const FIELDS: Array<{
  key: keyof AiSettings;
  label: string;
  hint: string;
  min: number;
  max: number;
}> = [
  { key: "request_timeout_ms", label: "Request timeout (ms)", hint: "1000 – 120000", min: 1000, max: 120000 },
  { key: "max_output_tokens", label: "Max output tokens", hint: "1 – 32768", min: 1, max: 32768 },
  { key: "daily_requests_per_user", label: "Daily requests per user", hint: "1 – 10000", min: 1, max: 10000 },
  { key: "daily_tokens_per_user", label: "Daily tokens per user", hint: "1000 – 10000000", min: 1000, max: 10000000 },
  { key: "default_context_length", label: "Default context length", hint: "256 – 1000000", min: 256, max: 1000000 },
];

export default function AdminAiRouting() {
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [models, setModels] = useState<AiModel[]>([]);
  const [form, setForm] = useState<AiSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [saveError, setSaveError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError("");
    const [s, m] = await Promise.all([adminAiSettings(), adminAiModels()]);
    setLoading(false);
    if (!s.ok) {
      setLoadError(s.message);
      return;
    }
    if (!m.ok) {
      setLoadError(m.message);
      return;
    }
    setSettings(s.settings);
    setForm(s.settings);
    setModels(m.models);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving || !form) return;
    setNotice("");
    setSaveError("");
    setSaving(true);
    const result = await adminAiUpdateSettings(form);
    setSaving(false);
    if (!result.ok) {
      setSaveError(result.message);
      return;
    }
    setSettings(result.settings);
    setForm(result.settings);
    setNotice("Configuration saved. Changes take effect on the next request — no restart needed.");
  }

  return (
    <div className="space-y-6">
      <AiPageHeader
        eyebrow="AI · Routing"
        title="Routing configuration"
        description="Global switch, primary/fallback routing, failover and limits. Settings are read live from the database, so saving here applies immediately without restarting the backend."
      />

      {notice && <AiAlert kind="success">{notice}</AiAlert>}
      {saveError && <AiAlert>{saveError}</AiAlert>}

      {loading ? (
        <AiLoading label="Loading routing settings…" />
      ) : loadError || !form ? (
        <div className="space-y-3">
          <AiAlert>{loadError || "Settings are unavailable."}</AiAlert>
          <button type="button" onClick={() => void load()} className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800">
            Retry
          </button>
        </div>
      ) : (
        <form onSubmit={save} noValidate className="space-y-6">
          <AiCard title="Switches">
            <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
              <label htmlFor="ai-chat-enabled" className="flex items-start gap-3 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                <input
                  id="ai-chat-enabled"
                  type="checkbox"
                  checked={form.chat_enabled}
                  onChange={(e) => setForm({ ...form, chat_enabled: e.target.checked })}
                  className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-800"
                />
                <span>
                  <span className="block text-sm font-medium text-slate-100">Global AI switch</span>
                  <span className="mt-1 block text-xs text-slate-500">
                    When off, all user chat requests are refused. Currently {settings?.chat_enabled ? "on" : "off"} on the server.
                  </span>
                </span>
              </label>
              <label htmlFor="ai-fallback-enabled" className="flex items-start gap-3 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                <input
                  id="ai-fallback-enabled"
                  type="checkbox"
                  checked={form.auto_fallback_enabled}
                  onChange={(e) => setForm({ ...form, auto_fallback_enabled: e.target.checked })}
                  className="mt-0.5 h-4 w-4 rounded border-slate-600 bg-slate-800"
                />
                <span>
                  <span className="block text-sm font-medium text-slate-100">Automatic failover</span>
                  <span className="mt-1 block text-xs text-slate-500">
                    Allow the routing engine to retry explicitly recoverable errors on the fallback model.
                  </span>
                </span>
              </label>
            </div>
          </AiCard>

          <AiCard title="Models">
            <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
              <div>
                <label htmlFor="ai-routing-default" className={aiLabel}>Default model</label>
                <select
                  id="ai-routing-default"
                  value={form.default_model_id ?? ""}
                  onChange={(e) => setForm({ ...form, default_model_id: e.target.value ? Number(e.target.value) : null })}
                  className={aiInput}
                >
                  <option value="">Not configured</option>
                  {models.map((m) => <option key={m.id} value={m.id}>{m.display_name || m.model_id}</option>)}
                </select>
              </div>
              <div>
                <label htmlFor="ai-routing-fallback" className={aiLabel}>Fallback model</label>
                <select
                  id="ai-routing-fallback"
                  value={form.fallback_model_id ?? ""}
                  onChange={(e) => setForm({ ...form, fallback_model_id: e.target.value ? Number(e.target.value) : null })}
                  className={aiInput}
                >
                  <option value="">Not configured</option>
                  {models.map((m) => <option key={m.id} value={m.id}>{m.display_name || m.model_id}</option>)}
                </select>
              </div>
            </div>
          </AiCard>

          <AiCard title="Limits">
            <div className="grid gap-4 px-5 py-4 sm:grid-cols-2">
              {FIELDS.map((field) => (
                <div key={field.key}>
                  <label htmlFor={`ai-setting-${field.key}`} className={aiLabel}>{field.label}</label>
                  <input
                    id={`ai-setting-${field.key}`}
                    type="number"
                    min={field.min}
                    max={field.max}
                    value={String(form[field.key] ?? "")}
                    onChange={(e) =>
                      setForm({ ...form, [field.key]: e.target.value === "" ? 0 : Number(e.target.value) })
                    }
                    className={aiInput}
                  />
                  <p className="mt-1.5 text-xs text-slate-500">{field.hint}</p>
                </div>
              ))}
            </div>
          </AiCard>

          <div className="flex flex-wrap items-center gap-3">
            <button type="submit" disabled={saving} className={aiButton}>
              {saving ? "Saving…" : "Save configuration"}
            </button>
            <button type="button" onClick={() => { setForm(settings); setNotice(""); setSaveError(""); }} className="rounded-lg border border-slate-700 px-3 py-2 text-sm text-slate-200 hover:bg-slate-800">
              Discard changes
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
