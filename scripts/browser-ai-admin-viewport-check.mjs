/**
 * Local real-browser viewport verification for the Phase 20 admin pages
 * (/admin/ai/knowledge, /admin/ai/support, /admin/ai/quota).
 * Uses Chrome DevTools Protocol over Node's built-in WebSocket (no extra deps)
 * with in-browser fetch fixtures, so no backend or production API is touched.
 *
 * Usage: node scripts/browser-ai-admin-viewport-check.mjs [baseUrl]
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:4173";
const CHROME = process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 9334;
const OUT = path.join(os.tmpdir(), "nexora-admin-browser-check");
fs.mkdirSync(OUT, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${path.join(OUT, "profile")}`,
    "about:blank",
  ],
  { stdio: "ignore" }
);

let ws;
let seq = 0;
const pending = new Map();

function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}

async function evaluate(expression) {
  const res = await send("Runtime.evaluate", {
    expression,
    returnByValue: true,
    awaitPromise: true,
  });
  if (res.exceptionDetails) {
    throw new Error(
      res.exceptionDetails.text + " " + JSON.stringify(res.exceptionDetails.exception?.description)
    );
  }
  return res.result.value;
}

async function screenshot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = path.join(OUT, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(data, "base64"));
  return file;
}

async function waitFor(expression, timeout = 9000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(expression)) return true;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900, mobile: false },
  { name: "desktop-1280", width: 1280, height: 800, mobile: false },
  { name: "tablet-768", width: 768, height: 1024, mobile: false },
  { name: "mobile-390", width: 390, height: 844, mobile: true },
];

const ROUTES = [
  {
    path: "/admin/ai/knowledge",
    name: "knowledge",
    marker: "AI knowledge base",
    expected: ["AI knowledge base", "Welcome to the Nexora AI assistant", "Refund policy draft", "Published (chat visible)"],
  },
  {
    path: "/admin/ai/support",
    name: "support",
    marker: "Support prompt & scope rules",
    expected: ["Support prompt & scope rules", "Built-in Nexora prompt", "63 / 63", "Product name"],
  },
  {
    path: "/admin/ai/quota",
    name: "quota",
    marker: "Dual-bucket quota & token debt operations",
    expected: ["Dual-bucket quota & token debt operations", "Global quota defaults", "Outstanding token debt", "u#12"],
    clickInspect: true,
  },
];

const results = [];
try {
  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      target = list.find((t) => t.type === "page");
      if (target) break;
    } catch {}
    await sleep(100);
  }
  if (!target) throw new Error("Chrome CDP target not available");

  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  ws.addEventListener("message", (evt) => {
    const msg = JSON.parse(evt.data);
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      msg.error ? p.reject(new Error(msg.error.message)) : p.resolve(msg.result);
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");

  // Deterministic in-browser fixtures for the admin console and Phase 20 APIs.
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const orig = window.fetch.bind(window);
      const json = (status, body) => Promise.resolve(new Response(JSON.stringify(body), {
        status, headers: { "Content-Type": "application/json" },
      }));
      const PERMISSIONS = [
        "dashboard.view", "tickets.view", "users.view", "mail.view", "email_domains.view",
        "admins.view", "audit.view", "admins.impersonate", "ai.providers.manage",
        "ai.models.manage", "ai.settings.manage", "ai.logs.view", "ai.usage.view",
        "ai.knowledge.view", "ai.knowledge.manage", "ai.prompt.manage",
        "ai.quota.view", "ai.quota.manage", "ai.quota.waive",
      ];
      const ME = {
        ok: true,
        admin: { id: 1, email: "owner@example.com", displayName: "Owner", role: "owner", mustChangePassword: false, auth: "session" },
        csrfToken: "fixture-csrf", expiresInSeconds: 3600, permissions: PERMISSIONS, actor: null, impersonation: null,
      };
      const ARTICLES = [
        { id: 1, slug: "welcome", title: "Welcome to the Nexora AI assistant", category: "general",
          tags: ["welcome", "nexora"], content: "Hello. I am the Nexora AI customer support assistant.",
          source: "product_documentation", source_ref: "README.md", source_version: "v18", status: "published",
          review_status: "approved", priority: 10, terms_indexed_at: "2027-01-01 00:00:00",
          published_at: "2027-01-01 00:00:00", created_at: "2027-01-01 00:00:00", updated_at: "2027-01-01 00:00:00",
          created_by_admin_id: 1, updated_by_admin_id: 1, chat_visible: true },
        { id: 2, slug: "refund-policy", title: "Refund policy draft", category: "billing",
          tags: ["refund"], content: "Draft content that is not yet published.",
          source: "manual", source_ref: null, source_version: null, status: "draft",
          review_status: "pending", priority: 100, terms_indexed_at: null, published_at: null,
          created_at: "2027-01-01 00:00:00", updated_at: "2027-01-01 00:00:00",
          created_by_admin_id: 1, updated_by_admin_id: null, chat_visible: false },
      ];
      const KNOWLEDGE_LIST = {
        ok: true, articles: ARTICLES,
        pagination: { page: 1, pageSize: 20, total: 2, totalPages: 1 },
        counts: { draft: 1, published: 1, disabled: 0, total: 2 },
        categories: [{ category: "general", count: 1 }, { category: "billing", count: 1 }],
        filters: { status: null, category: null, q: "" },
      };
      const RULES = [
        { id: 1, kind: "allow_keyword", pattern: "nexora", label: "Product name", enabled: true },
        { id: 2, kind: "allow_keyword", pattern: "login", label: "Sign-in", enabled: true },
        { id: 3, kind: "off_topic_keyword", pattern: "write a poem", label: "Creative writing", enabled: true },
        { id: 4, kind: "handoff_keyword", pattern: "refund", label: "Payment", enabled: true },
      ];
      const RULE_RESULT = {
        ok: true, rules: RULES,
        grouped: {
          allow_keyword: RULES.filter((r) => r.kind === "allow_keyword"),
          off_topic_keyword: RULES.filter((r) => r.kind === "off_topic_keyword"),
          handoff_keyword: RULES.filter((r) => r.kind === "handoff_keyword"),
        },
        kinds: ["allow_keyword", "off_topic_keyword", "handoff_keyword"],
      };
      const PROMPT = {
        ok: true, active_source: "built_in", override_enabled: false, override_usable: false,
        override_prompt: "", built_in_prompt: "You are the Nexora AI customer support assistant. Answer Nexora product questions only.",
        min_override_length: 40, max_prompt_length: 8000,
      };
      const GLOBAL = {
        daily_requests_per_user: 100, daily_tokens_per_user: 10000, daily_requests_global: 100000,
        max_output_tokens: 2048, quota_timezone: "UTC", chat_enabled: true, quota_day: "2027-01-01",
        next_reset_at: "2027-01-02T00:00:00.000Z", retry_after_seconds: 3600,
        policies: { inherit: 10, custom: 2, unlimited: 0, disabled: 0 },
        outstanding_debt_tokens: 2000, debtors_count: 1,
        supported_timezones: ["UTC", "Asia/Shanghai", "America/New_York"],
      };
      const OVERVIEW = {
        ok: true, checked_at: "2027-01-01 10:00:00",
        knowledge: { counts: { draft: 1, published: 1, disabled: 0, total: 2 }, categories: [{ category: "general", count: 1 }, { category: "billing", count: 1 }], indexed_terms: 42, index_articles: 2 },
        prompt: { active_source: "built_in", override_enabled: false, override_usable: false, built_in_length: 1200, override_length: 0 },
        scope_rules: { total: 63, enabled: 63, allow: 28, off_topic: 16, handoff: 19 },
        quota: GLOBAL,
        verification: { chat_enabled: true, prompt_active: true, published_articles: 1, quota_timezone: "UTC", quota_day: "2027-01-01" },
      };
      const DEBTS = {
        ok: true,
        summary: { debtors_count: 1, total_outstanding_debt_tokens: 2000, quota_day: "2027-01-01", timezone: "UTC" },
        debtors: [{ user_id: 12, user_ref: "u#12", debt_tokens: 2000, debt_opening_tokens: 0, allowance_tokens: 10000, used_tokens_today: 12000, latest_day: "2027-01-01", policy_mode: "custom", blocked_reason: "token_debt", days_until_clear: 1 }],
        history: [{ quota_day: "2027-01-01", granted_tokens: 10000, repaid_tokens: 0, waived_tokens: 0, adjusted_tokens: 0 }],
        pagination: { total: 1, limit: 20, offset: 0, has_more: false },
      };
      const TODAY = {
        quota_day: "2027-01-01", requests_used: 3, requests_limit: 100, requests_remaining: 97, requests_unlimited: false,
        tokens_used: 2500, tokens_allowance: 10000, tokens_balance: 7500, tokens_remaining: 7500,
        tokens_debt: 0, tokens_debt_opening: 0, adjustment_tokens: 0, waived_tokens: 0, tokens_unlimited: false,
      };
      const POLICY = {
        mode: "inherit", request_source: "global", token_source: "global",
        effective_requests_limit: 100, effective_tokens_limit: 10000,
        daily_requests_limit: null, daily_tokens_limit: null, updated_by_admin_id: null, updated_at: null,
      };
      const USER_ROW = {
        user_id: 12, user_ref: "u#12", account_status: "active", policy_mode: "inherit", policy: POLICY,
        today: TODAY, blocked: null, recovery: null, resets_at: "2027-01-02T00:00:00.000Z", timezone: "UTC",
      };
      const USERS = {
        ok: true, users: [USER_ROW],
        pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 }, filter: "all", q: "", global: GLOBAL,
      };
      const DETAIL = {
        ok: true, user_id: 12, user_ref: "u#12", account_status: "active", account_created_at: "2026-12-01 00:00:00",
        timezone: "UTC", quota_day: "2027-01-01", resets_at: "2027-01-02T00:00:00.000Z", policy: POLICY, today: TODAY,
        blocked: null, recovery: null,
        debt: { outstanding_tokens: 0, opening_tokens: 0, formed_day: null, repaid_total_tokens: 0, repaid_entries: 0, waived_total_tokens: 0, waived_entries: 0, adjusted_total_tokens: 0, adjusted_entries: 0, granted_total_tokens: 10000, used_total_tokens: 2500, usage_entries: 3 },
        buckets: [{ quota_day: "2027-01-01", allowance_tokens: 10000, debt_opening: 0, adjustment_tokens: 0, waived_tokens: 0, used_tokens: 2500, balance_tokens: 7500, debt_tokens: 0, policy_mode: "inherit", created_at: "2027-01-01 00:00:00", updated_at: "2027-01-01 00:00:00" }],
        ledger: [{ id: 1, quota_day: "2027-01-01", entry_type: "grant", amount: 10000, request_id: null, admin_id: null, admin_username: null, reason: "daily_allowance", idempotency_key: "grant:12:2027-01-01", created_at: "2027-01-01 00:00:00" }],
        reservations: [{ request_id: "req-1", conversation_id: null, quota_day: "2027-01-01", status: "committed", policy_mode: "inherit", daily_requests_limit: 100, daily_tokens_limit: 10000, charged_tokens: 800, usage_source: "provider", release_reason: null, settled_at: "2027-01-01 10:00:00", created_at: "2027-01-01 10:00:00", updated_at: "2027-01-01 10:00:00" }],
      };
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : new URL(input).toString();
        const u = new URL(url, location.origin);
        const p = u.pathname;
        if (p === "/api/admin/console/me") return json(200, ME);
        if (p === "/api/admin/console/ai/support/overview") return json(200, OVERVIEW);
        if (p === "/api/admin/console/ai/support/prompt") return json(200, PROMPT);
        if (p === "/api/admin/console/ai/scope-rules") return json(200, RULE_RESULT);
        if (p === "/api/admin/console/ai/knowledge/articles") return json(200, KNOWLEDGE_LIST);
        if (p === "/api/admin/console/ai/quota/global") return json(200, { ok: true, quota: GLOBAL });
        if (p === "/api/admin/console/ai/quota/debts") return json(200, DEBTS);
        if (p === "/api/admin/console/ai/quota/users/12") return json(200, DETAIL);
        if (p === "/api/admin/console/ai/quota/users") return json(200, USERS);
        return orig(input, init);
      };
    })();`,
  });

  for (const route of ROUTES) {
    for (const vp of VIEWPORTS) {
      await send("Emulation.setDeviceMetricsOverride", {
        width: vp.width,
        height: vp.height,
        deviceScaleFactor: 1,
        mobile: vp.mobile,
      });
      await send("Page.navigate", { url: `${BASE}${route.path}` });
      await waitFor(
        `document.body && document.body.innerText.includes(${JSON.stringify(route.marker)})`
      );
      await sleep(350);

      if (route.clickInspect) {
        const clicked = await evaluate(`(() => {
          const btn = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Inspect');
          if (!btn) return false;
          btn.click();
          return true;
        })()`);
        if (clicked) {
          await waitFor(`document.body.innerText.includes('Daily buckets (allowance / debt / usage)')`);
          await sleep(250);
        }
      }

      const metrics = await evaluate(`(() => {
        const text = document.body.innerText || "";
        const main = document.querySelector('main') || document.body;
        const r = main.getBoundingClientRect();
        const offenders = [];
        for (const el of document.querySelectorAll('main *')) {
          const rect = el.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0 && rect.right > window.innerWidth + 2) {
            // Ignore content clipped inside a horizontally scrollable container.
            let p = el.parentElement, scrollable = false;
            while (p) {
              const s = getComputedStyle(p);
              if (s.overflowX === 'auto' || s.overflowX === 'scroll' || s.overflowX === 'hidden') { scrollable = true; break; }
              p = p.parentElement;
            }
            if (!scrollable && offenders.length < 8) {
              offenders.push({ tag: el.tagName, cls: String(el.className || '').slice(0, 60), right: Math.round(rect.right) });
            }
          }
        }
        return {
          title: document.title,
          textLength: text.length,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
          mainRect: { x: Math.round(r.x), width: Math.round(r.width), height: Math.round(r.height) },
          offenders,
        };
      })()`);

      const checks = {};
      for (const needle of route.expected) {
        checks[needle] = await evaluate(
          `document.body.innerText.includes(${JSON.stringify(needle)})`
        );
      }
      const shot = await screenshot(`${route.name}-${vp.name}`);
      results.push({ route: route.path, viewport: vp.name, checks, metrics, screenshot: shot });
    }
  }

  const failed = results.filter(
    (item) =>
      item.metrics.pageOverflow ||
      item.metrics.offenders.length > 0 ||
      Object.values(item.checks).some((ok) => !ok)
  );
  console.log(JSON.stringify({ ok: failed.length === 0, outputDir: OUT, failed, results }, null, 2));
  if (failed.length > 0) process.exitCode = 1;
} catch (err) {
  console.error(JSON.stringify({ ok: false, error: String(err?.message || err) }));
  process.exitCode = 1;
} finally {
  try {
    ws?.close();
  } catch {}
  chrome.kill("SIGKILL");
}
