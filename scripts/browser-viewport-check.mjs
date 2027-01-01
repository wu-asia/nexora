/**
 * Local real-browser viewport verification for the AI chat dock.
 * Uses Chrome DevTools Protocol over Node's built-in WebSocket (no extra deps).
 *
 * Usage: node scripts/browser-viewport-check.mjs [baseUrl]
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:4173";
const CHROME = process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = 9333;
const OUT = path.join(os.tmpdir(), "nexora-browser-check");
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
  if (res.exceptionDetails) throw new Error(res.exceptionDetails.text + " " + JSON.stringify(res.exceptionDetails.exception?.description));
  return res.result.value;
}

async function screenshot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = path.join(OUT, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(data, "base64"));
  return file;
}

async function waitFor(expression, timeout = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(expression)) return true;
    await sleep(100);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

const CLICK = (label) => `(() => {
  const el = [...document.querySelectorAll('button, a')].find(x => (x.getAttribute('aria-label') || x.textContent || '').trim() === ${JSON.stringify(label)});
  if (!el) return false;
  el.click();
  return true;
})()`;

const VISIBLE_CHECK = (label) => `(() => {
  const el = [...document.querySelectorAll('button')].find(x => (x.getAttribute('aria-label') || x.textContent || '').trim() === ${JSON.stringify(label)});
  if (!el) return { found: false };
  const r = el.getBoundingClientRect();
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const hit = document.elementFromPoint(cx, cy);
  return {
    found: true,
    rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
    clickable: el === hit || el.contains(hit),
    hitTag: hit?.tagName || null,
    hitLabel: hit?.getAttribute?.('aria-label') || null,
  };
})()`;

const VIEWPORTS = [
  { name: "desktop-1440", width: 1440, height: 900, mobile: false },
  { name: "desktop-1280", width: 1280, height: 800, mobile: false },
  { name: "tablet-768", width: 768, height: 1024, mobile: false },
  { name: "mobile-390", width: 390, height: 844, mobile: true },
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
  // Local fixtures for the signed-in chat UI: the preview build points at the
  // production API base, so intercept account/AI reads instead of hitting it.
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const orig = window.fetch.bind(window);
      const json = (status, body) => Promise.resolve(new Response(JSON.stringify(body), {
        status, headers: { "Content-Type": "application/json" },
      }));
      const USER = { id: 7, email: "ada@example.com", displayName: "Ada Lovelace", emailVerified: true };
      const CONVS = [
        { conversationId: "c1", title: "Short title", status: "active", messageCount: 2, totalTokens: 42, model: "deepseek-flash", lastMessageAt: "2026-12-30 10:00:00", createdAt: "2026-12-30 09:00:00", updatedAt: "2026-12-30 10:00:00" },
        { conversationId: "c2", title: "A very long conversation title that should be truncated cleanly on narrow mobile screens without overflowing the history drawer", status: "active", messageCount: 8, totalTokens: 314, model: "deepseek-flash", lastMessageAt: "2026-12-30 11:00:00", createdAt: "2026-12-30 09:00:00", updatedAt: "2026-12-30 11:00:00" },
      ];
      const QUOTA = {
        ok: true, quota_day: "2026-12-30", timezone: "UTC",
        resets_at: "2026-12-31T00:00:00.000Z", retry_after_seconds: 3600,
        policy_mode: "inherit",
        requests: { used: 2, limit: 5, remaining: 3, unlimited: false },
        tokens: { used: 2500, allowance: 10000, balance: 7500, remaining: 7500, debt: 0, unlimited: false },
        blocked: null, recovery: null, chat_enabled: true, can_send: true,
      };
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : new URL(input).toString();
        if (url.includes("/api/auth/me")) return json(200, { ok: true, user: USER });
        if (url.includes("/api/user/tickets")) return json(200, { ok: true, total: 0, tickets: [] });
        if (url.includes("/api/ai/chat/quota")) return json(200, QUOTA);
        if (url.includes("/api/ai/conversations/") && url.includes("/messages")) {
          return json(200, { ok: true, conversationId: "c1", messages: [
            { messageId: "m1", role: "user", content: "Hello", status: "completed", model: null, provider: null, promptTokens: null, completionTokens: null, totalTokens: null, latencyMs: null, errorCode: null, createdAt: "2026-12-30 09:00:00", updatedAt: "2026-12-30 09:00:00" },
            { messageId: "m2", role: "assistant", content: "Hi! Here is a **bold** answer and a code block:\\n\\n\`\`\`ts\\nconst ok = true;\\n\`\`\`", status: "completed", model: "deepseek-flash", provider: "njfu", promptTokens: 8, completionTokens: 12, totalTokens: 20, latencyMs: 300, errorCode: null, createdAt: "2026-12-30 09:00:01", updatedAt: "2026-12-30 09:00:01" },
          ], total: 2, limit: 100, offset: 0 });
        }
        if (url.includes("/api/ai/conversations")) return json(200, { ok: true, conversations: CONVS, total: CONVS.length });
        return orig(input, init);
      };
    })();`,
  });

  for (const vp of VIEWPORTS) {
    await send("Emulation.setDeviceMetricsOverride", {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 1,
      mobile: vp.mobile,
    });
    await send("Page.navigate", { url: BASE });
    await waitFor(`!!document.querySelector('button[aria-label="Open Nexora AI chat"]') && !!document.querySelector('header nav')`);
    await sleep(150);

    const entry = await evaluate(`(() => {
      const launcher = document.querySelector('button[aria-label="Open Nexora AI chat"]');
      if (!launcher) return { missing: true, url: location.href, body: document.body?.innerHTML?.slice(0, 400) };
      const r = launcher.getBoundingClientRect();
      return {
        navAiLinks: [...document.querySelectorAll('header a')].filter(a => a.getAttribute('href') === '/ai-chat').length,
        launcherCount: document.querySelectorAll('button[aria-label="Open Nexora AI chat"]').length,
        launcherRound: getComputedStyle(launcher).borderRadius,
        launcherSize: [Math.round(r.width), Math.round(r.height)],
        launcherText: launcher.textContent.trim(),
      };
    })()`);

    await evaluate(CLICK("Open Nexora AI chat"));
    await waitFor(`document.querySelector('[data-testid="ai-chat-panel"]')?.getAttribute('aria-hidden') === 'false'`);
    await sleep(400);

    console.error("STEP", vp.name, "entry", JSON.stringify(entry));
    const panel = await evaluate(`(() => {
      const p = document.querySelector('[data-testid="ai-chat-panel"]');
      if (!p) return { missing: true, url: location.href, body: document.body?.innerHTML?.slice(0, 500) };
      const r = p.getBoundingClientRect();
      return {
        rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
        parentIsBody: p.parentElement === document.body,
        zIndex: getComputedStyle(p).zIndex,
        bodyOverflow: document.body.style.overflow,
        scrollWidth: document.documentElement.scrollWidth,
        viewportWidth: innerWidth,
      };
    })()`);

    const closeOpen = await evaluate(VISIBLE_CHECK("Close AI chat panel"));
    const quotaStrip = await evaluate(`(() => {
      const strip = document.querySelector('[data-testid="ai-quota-strip"]');
      const panel = document.querySelector('[data-testid="ai-chat-panel"]');
      if (!strip || !panel) return { found: false };
      const r = strip.getBoundingClientRect();
      const pr = panel.getBoundingClientRect();
      const sendBtn = panel.querySelector('button[type="submit"]');
      return {
        found: true,
        text: strip.innerText.replace(/\\s+/g, ' ').trim(),
        rect: { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) },
        insidePanel: r.left >= pr.left - 1 && r.right <= pr.right + 1 && r.bottom <= pr.bottom + 1,
        requests: document.querySelector('[data-testid="ai-quota-requests"]')?.innerText || null,
        tokens: document.querySelector('[data-testid="ai-quota-tokens"]')?.innerText || null,
        reset: document.querySelector('[data-testid="ai-quota-reset"]')?.innerText || null,
        sendDisabled: sendBtn ? sendBtn.disabled : null,
      };
    })()`);
    const shotOpen = await screenshot(`${vp.name}-open`);

    await evaluate(CLICK("Toggle conversation list"));
    await sleep(200);
    const historyClose = await evaluate(VISIBLE_CHECK("Close conversation history"));
    const history = await evaluate(`(() => {
      const h = document.querySelector('[aria-label="Conversation history"]');
      const r = h.getBoundingClientRect();
      return { display: getComputedStyle(h).display, width: Math.round(r.width) };
    })()`);
    const shotHistory = await screenshot(`${vp.name}-history`);

    await evaluate(CLICK("Close conversation history"));
    await sleep(150);
    const afterHistoryClose = await evaluate(`(() => ({
      historyDisplay: getComputedStyle(document.querySelector('[aria-label="Conversation history"]')).display,
      panelHidden: document.querySelector('[data-testid="ai-chat-panel"]').getAttribute('aria-hidden'),
      bodyOverflow: document.body.style.overflow,
    }))()`);

    await evaluate(CLICK("Close AI chat panel"));
    await sleep(350);
    const afterClose = await evaluate(`(() => ({
      panelHidden: document.querySelector('[data-testid="ai-chat-panel"]').getAttribute('aria-hidden'),
      launcherVisible: !!document.querySelector('button[aria-label="Open Nexora AI chat"]'),
      bodyOverflow: document.body.style.overflow,
    }))()`);

    results.push({
      viewport: vp.name,
      entry,
      panel,
      quotaStrip,
      closeOpen,
      history,
      historyClose,
      afterHistoryClose,
      afterClose,
      screenshots: [shotOpen, shotHistory],
    });
  }
  console.log(JSON.stringify({ ok: true, outputDir: OUT, results }, null, 2));
} catch (err) {
  console.error(JSON.stringify({ ok: false, error: String(err?.message || err) }));
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  chrome.kill("SIGKILL");
}
