import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  adminAiCreateScopeRule,
  adminAiDeleteScopeRule,
  adminAiScopeRules,
  adminAiSupportOverview,
  adminAiSupportPrompt,
  adminAiUpdateScopeRule,
  adminAiUpdateSupportPrompt,
  type AiScopeRule,
  type AiScopeRuleListResult,
  type AiSupportOverview,
  type AiSupportPrompt,
} from "../../../api/admin";
import {
  AiAlert,
  AiBadge,
  AiCard,
  AiEmpty,
  AiLoading,
  AiPageHeader,
  aiButton,
  aiGhostButton,
  aiInput,
  aiLabel,
  formatCount,
} from "../../../components/admin/ai/AiUi";

const KIND_LABELS: Record<AiScopeRule["kind"], string> = {
  allow_keyword: "Nexora allow keyword",
  off_topic_keyword: "Off-topic keyword",
  handoff_keyword: "Human handoff keyword",
};

/**
 * Owner-only prompt override and scope-rule management. Rule changes
 * invalidate the server cache immediately, so the next chat turn uses them
 * without a deploy.
 */
export default function AdminAiSupport() {
  const [overview, setOverview] = useState<AiSupportOverview | null>(null);
  const [prompt, setPrompt] = useState<AiSupportPrompt | null>(null);
  const [rules, setRules] = useState<AiScopeRuleListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [promptText, setPromptText] = useState("");
  const [promptEnabled, setPromptEnabled] = useState(false);
  const [savingPrompt, setSavingPrompt] = useState(false);

  const [ruleKind, setRuleKind] = useState<AiScopeRule["kind"]>("off_topic_keyword");
  const [rulePattern, setRulePattern] = useState("");
  const [ruleLabel, setRuleLabel] = useState("");
  const [savingRule, setSavingRule] = useState(false);
  const [confirmRuleId, setConfirmRuleId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const [overviewRes, promptRes, rulesRes] = await Promise.all([
      adminAiSupportOverview(),
      adminAiSupportPrompt(),
      adminAiScopeRules(),
    ]);
    setLoading(false);
    if (!overviewRes.ok) setError(overviewRes.message);
    else setOverview(overviewRes);
    if (!promptRes.ok) {
      setError(promptRes.message);
    } else {
      setPrompt(promptRes);
      setPromptText(promptRes.override_prompt);
      setPromptEnabled(promptRes.override_enabled);
    }
    if (!rulesRes.ok) setError(rulesRes.message);
    else setRules(rulesRes);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function savePrompt(next: { prompt?: string | null; enabled?: boolean }, successText: string) {
    setError("");
    setNotice("");
    setSavingPrompt(true);
    const result = await adminAiUpdateSupportPrompt(next);
    setSavingPrompt(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setPrompt(result);
    setPromptText(result.override_prompt);
    setPromptEnabled(result.override_enabled);
    setNotice(successText);
  }

  function submitPrompt(event: FormEvent) {
    event.preventDefault();
    void savePrompt(
      { prompt: promptText, enabled: promptEnabled },
      promptEnabled
        ? "Support prompt override saved and enabled. It takes effect on the next chat request."
        : "Support prompt saved. The built-in Nexora support prompt remains active."
    );
  }

  function clearOverride() {
    setPromptText("");
    setPromptEnabled(false);
    void savePrompt({ prompt: null, enabled: false }, "Prompt override cleared. The built-in prompt is active.");
  }

  async function addRule(event: FormEvent) {
    event.preventDefault();
    setError("");
    setNotice("");
    setSavingRule(true);
    const result = await adminAiCreateScopeRule({
      kind: ruleKind,
      pattern: rulePattern.trim(),
      label: ruleLabel.trim() || undefined,
    });
    setSavingRule(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setRulePattern("");
    setRuleLabel("");
    setNotice(`Rule "${result.rule.pattern}" added to ${KIND_LABELS[result.rule.kind]}. Effective immediately.`);
    await load();
  }

  async function toggleRule(rule: AiScopeRule) {
    setError("");
    setNotice("");
    const result = await adminAiUpdateScopeRule(rule.id, { enabled: !rule.enabled });
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice(`Rule "${rule.pattern}" ${result.rule.enabled ? "enabled" : "disabled"}.`);
    await load();
  }

  async function deleteRule(rule: AiScopeRule) {
    if (confirmRuleId !== rule.id) {
      setConfirmRuleId(rule.id);
      return;
    }
    setError("");
    const result = await adminAiDeleteScopeRule(rule.id);
    setConfirmRuleId(null);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setNotice(`Rule "${rule.pattern}" deleted.`);
    await load();
  }

  const grouped = rules?.grouped;

  return (
    <div className="space-y-6">
      <AiPageHeader
        eyebrow="AI · Support governance"
        title="Support prompt & scope rules"
        description="Owner-only controls for the Nexora-only customer-service boundary. The built-in prompt always enforces scope; an override can only replace it when explicitly enabled, and deterministic rules still run before any model call."
      />

      {error && <AiAlert>{error}</AiAlert>}
      {notice && <AiAlert kind="success">{notice}</AiAlert>}

      {loading && !overview ? (
        <AiLoading label="Loading support operations…" />
      ) : (
        overview && (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <p className="text-xs text-slate-500">Active system prompt</p>
              <p className="mt-2 text-sm font-semibold text-slate-100">
                {overview.prompt.active_source === "owner_override" ? "Owner override" : "Built-in Nexora prompt"}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                {formatCount(overview.prompt.built_in_length)} / {formatCount(overview.prompt.override_length)} chars
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <p className="text-xs text-slate-500">Published knowledge</p>
              <p className="mt-2 text-2xl font-semibold text-emerald-300">{overview.knowledge.counts.published}</p>
              <p className="mt-1 text-xs text-slate-500">
                {formatCount(overview.knowledge.indexed_terms)} indexed terms
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <p className="text-xs text-slate-500">Scope rules</p>
              <p className="mt-2 text-2xl font-semibold text-slate-100">
                {overview.scope_rules.enabled} / {overview.scope_rules.total}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                allow {overview.scope_rules.allow} · off-topic {overview.scope_rules.off_topic} · handoff{" "}
                {overview.scope_rules.handoff}
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-900 p-4">
              <p className="text-xs text-slate-500">Quota day / chat switch</p>
              <p className="mt-2 text-sm font-semibold text-slate-100">
                {overview.quota.quota_day} · {overview.quota.quota_timezone}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Chat {overview.verification.chat_enabled ? "enabled" : "disabled"} · prompt{" "}
                {overview.verification.prompt_active ? "ready" : "missing"}
              </p>
            </div>
          </div>
        )
      )}

      <div className="grid gap-6 xl:grid-cols-2">
        <AiCard
          title="System prompt override"
          aside={
            prompt && (
              <AiBadge tone={prompt.active_source === "owner_override" ? "good" : "neutral"}>
                {prompt.active_source === "owner_override" ? "override active" : "built-in active"}
              </AiBadge>
            )
          }
        >
          {!prompt ? (
            <AiLoading label="Loading prompt…" />
          ) : (
            <form onSubmit={submitPrompt} className="space-y-4 px-5 py-4">
              <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs text-slate-400">
                <p className="font-medium text-slate-300">Built-in Nexora support prompt</p>
                <p className="mt-1 leading-relaxed">{prompt.built_in_prompt}</p>
              </div>
              <div>
                <label htmlFor="ai-support-prompt" className={aiLabel}>
                  Owner override prompt ({promptText.length}/{prompt.max_prompt_length} chars)
                </label>
                <textarea
                  id="ai-support-prompt"
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  rows={10}
                  maxLength={prompt.max_prompt_length}
                  placeholder="Leave empty to use the built-in Nexora-only prompt."
                  className={aiInput}
                />
                <p className="mt-1 text-xs text-slate-500">
                  Minimum {prompt.min_override_length} characters when non-empty. The override only replaces the system
                  prompt when enabled; service-scope rules and knowledge-base safeguards remain enforced server-side.
                </p>
              </div>
              <label className="flex items-start gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={promptEnabled}
                  onChange={(e) => setPromptEnabled(e.target.checked)}
                  className="mt-0.5"
                />
                Use this override as the active system prompt
              </label>
              <div className="flex flex-wrap gap-2">
                <button
                  type="submit"
                  disabled={savingPrompt || (promptText.trim().length > 0 && promptText.trim().length < prompt.min_override_length)}
                  className={aiButton}
                >
                  {savingPrompt ? "Saving…" : "Save prompt"}
                </button>
                <button type="button" onClick={clearOverride} disabled={savingPrompt} className={aiGhostButton}>
                  Clear override
                </button>
              </div>
            </form>
          )}
        </AiCard>

        <AiCard title="Add scope rule">
          <form onSubmit={addRule} className="space-y-4 px-5 py-4">
            <p className="text-xs text-slate-400">
              Rules are matched deterministically against the user message before any provider call. Off-topic rules
              refuse unrelated requests; allow rules permit mixed Nexora questions; handoff rules guide users to Tickets.
            </p>
            <div>
              <label htmlFor="ai-rule-kind" className={aiLabel}>Rule type</label>
              <select
                id="ai-rule-kind"
                value={ruleKind}
                onChange={(e) => setRuleKind(e.target.value as AiScopeRule["kind"])}
                className={aiInput}
              >
                {(Object.keys(KIND_LABELS) as Array<AiScopeRule["kind"]>).map((kind) => (
                  <option key={kind} value={kind}>{KIND_LABELS[kind]}</option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="ai-rule-pattern" className={aiLabel}>Keyword / pattern</label>
              <input
                id="ai-rule-pattern"
                value={rulePattern}
                onChange={(e) => setRulePattern(e.target.value)}
                required
                maxLength={80}
                placeholder="e.g. write a poem"
                className={aiInput}
              />
            </div>
            <div>
              <label htmlFor="ai-rule-label" className={aiLabel}>Label (optional)</label>
              <input
                id="ai-rule-label"
                value={ruleLabel}
                onChange={(e) => setRuleLabel(e.target.value)}
                maxLength={80}
                className={aiInput}
              />
            </div>
            <button type="submit" disabled={savingRule || !rulePattern.trim()} className={aiButton}>
              {savingRule ? "Adding…" : "Add rule"}
            </button>
          </form>
        </AiCard>
      </div>

      {!rules ? (
        <AiLoading label="Loading scope rules…" />
      ) : (
        (Object.keys(KIND_LABELS) as Array<AiScopeRule["kind"]>).map((kind) => {
          const list = grouped?.[kind] ?? [];
          return (
            <AiCard key={kind} title={`${KIND_LABELS[kind]} (${list.length})`}>
              {list.length === 0 ? (
                <AiEmpty>No rules of this type.</AiEmpty>
              ) : (
                <ul className="divide-y divide-slate-800">
                  {list.map((rule) => (
                    <li key={rule.id} className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm">
                      <div className="min-w-0">
                        <p className="font-mono text-slate-100">{rule.pattern}</p>
                        <p className="text-xs text-slate-500">{rule.label || "—"}</p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <AiBadge tone={rule.enabled ? "good" : "neutral"}>
                          {rule.enabled ? "enabled" : "disabled"}
                        </AiBadge>
                        <button type="button" onClick={() => void toggleRule(rule)} className={aiGhostButton}>
                          {rule.enabled ? "Disable" : "Enable"}
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteRule(rule)}
                          className="rounded-lg border border-rose-500/40 px-2.5 py-1 text-xs text-rose-300 hover:bg-rose-500/10"
                        >
                          {confirmRuleId === rule.id ? "Confirm delete" : "Delete"}
                        </button>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </AiCard>
          );
        })
      )}
    </div>
  );
}
