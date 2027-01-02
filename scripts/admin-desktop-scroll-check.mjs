/**
 * Real-browser (Blink/CDP) verification of the Desktop Admin console's
 * independent left/right scroll panes.
 *
 * Uses Chrome DevTools Protocol over Node's built-in WebSocket (no extra deps),
 * with in-page fetch fixtures so no backend, production DB or credentials are
 * touched. Scrolling is performed with real mouse-wheel events
 * (Input.dispatchMouseEvent / synthesizeScrollGesture), not by assigning
 * scrollTop in JS (except for deliberate test setup / boundary positioning).
 *
 * Desktop is emulated with Emulation.setDeviceMetricsOverride(mobile:false).
 * A mobile regression pass confirms the < 1024px layout is untouched.
 *
 * Usage: node scripts/admin-desktop-scroll-check.mjs [baseUrl]
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const BASE = process.argv[2] || "http://127.0.0.1:4173";
const CHROME = process.env.CHROME_PATH || "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
const PORT = Number(process.env.CDP_PORT || 9414);
const OUT = path.join(os.tmpdir(), "nx-admin-desktop-scroll-check");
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
const consoleErrors = [];
const exceptions = [];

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
      res.exceptionDetails.text +
        " " +
        JSON.stringify(res.exceptionDetails.exception?.description)
    );
  }
  return res.result.value;
}

async function waitFor(expression, timeout = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await evaluate(expression)) return true;
    await sleep(120);
  }
  throw new Error(`Timed out waiting for: ${expression}`);
}

async function screenshot(name) {
  const { data } = await send("Page.captureScreenshot", { format: "png" });
  const file = path.join(OUT, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(data, "base64"));
  return file;
}

const STATE = `(() => {
  const nav = document.querySelector('.admin-nav');
  const main = document.querySelector('.admin-main');
  const shell = document.querySelector('.admin-shell');
  const body = document.querySelector('.admin-body');
  const info = (el) => {
    if (!el) return null;
    const s = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    return {
      scrollTop: Math.round(el.scrollTop),
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
      overflowX: s.overflowX,
      overflowY: s.overflowY,
      overscroll: s.overscrollBehavior,
      minHeight: s.minHeight,
      height: s.height,
      flexDirection: s.flexDirection,
      rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    };
  };
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    doc: {
      scrollTop: Math.round(document.documentElement.scrollTop || window.scrollY),
      scrollHeight: document.documentElement.scrollHeight,
      clientHeight: document.documentElement.clientHeight,
      scrollWidth: document.documentElement.scrollWidth,
      overflowY: getComputedStyle(document.documentElement).overflowY,
    },
    shell: info(shell),
    body: info(body),
    nav: info(nav),
    main: info(main),
    path: location.pathname,
    links: nav ? nav.querySelectorAll('a').length : 0,
  };
})()`;

const state = () => evaluate(STATE);
const results = [];
function check(name, ok, detail) {
  results.push({ name, ok: Boolean(ok), detail });
}

async function setViewport(width, height, mobile = false) {
  await send("Emulation.setDeviceMetricsOverride", {
    width,
    height,
    deviceScaleFactor: 1,
    mobile,
  });
  await send("Emulation.setTouchEmulationEnabled", {
    enabled: mobile,
    maxTouchPoints: mobile ? 5 : 1,
  });
  await sleep(250);
}

async function navigate(route, marker) {
  await send("Page.navigate", { url: `${BASE}${route}` });
  await waitFor(`document.body && document.body.innerText.includes(${JSON.stringify(marker)})`);
  await sleep(400);
}

async function setScrolls(navTop, mainTop) {
  await evaluate(`(() => {
    const n = document.querySelector('.admin-nav'), m = document.querySelector('.admin-main');
    if (n) n.scrollTop = ${JSON.stringify(navTop)} === "max" ? n.scrollHeight : ${JSON.stringify(navTop)};
    if (m) m.scrollTop = ${JSON.stringify(mainTop)} === "max" ? m.scrollHeight : ${JSON.stringify(mainTop)};
    window.scrollTo({ top: 0, behavior: 'instant' });
    return true;
  })()`);
  await sleep(150);
}

const resetScrolls = () => setScrolls(0, 0);

/** Real mouse-wheel scrolling over one pane (positive deltaY = scroll down). */
async function wheel(pane, dir, distance = 300, opts = {}) {
  const s = await state();
  const el = pane === "nav" ? s.nav : s.main;
  if (!el) throw new Error(`missing pane ${pane}`);
  const x = Math.round(el.rect.x + el.rect.w / 2);
  const y = Math.round(el.rect.y + Math.min(el.rect.h / 2, el.rect.h - 20));
  const count = opts.count || 1;
  const delta = (dir === "down" ? 1 : -1) * Math.round(distance / count);
  for (let i = 0; i < count; i += 1) {
    await send("Input.dispatchMouseEvent", {
      type: "mouseWheel",
      x,
      y,
      deltaX: 0,
      deltaY: delta,
    });
    if (count > 1) await sleep(opts.stepDelay || 12);
  }
  await sleep(opts.settle === undefined ? 450 : opts.settle);
  return state();
}

/** Smooth mouse gesture (CDP synthesises it as a real input gesture). */
async function smoothGesture(pane, dir, distance = 300) {
  const s = await state();
  const el = pane === "nav" ? s.nav : s.main;
  const x = Math.round(el.rect.x + el.rect.w / 2);
  const y = Math.round(el.rect.y + Math.min(el.rect.h / 2, el.rect.h - 20));
  await send("Input.synthesizeScrollGesture", {
    x,
    y,
    xDistance: 0,
    yDistance: dir === "down" ? -distance : distance,
    gestureSourceType: "mouse",
    speed: 1000,
  });
  await sleep(500);
  return state();
}

try {
  let target;
  for (let i = 0; i < 60; i++) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${PORT}/json/list`)).json();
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
      return;
    }
    if (msg.method === "Runtime.exceptionThrown") {
      exceptions.push(String(msg.params?.exceptionDetails?.text || "exception"));
    }
    if (msg.method === "Log.entryAdded" && msg.params?.entry?.level === "error") {
      consoleErrors.push(String(msg.params.entry.text || "").slice(0, 250));
    }
    if (msg.method === "Runtime.consoleAPICalled" && msg.params?.type === "error") {
      consoleErrors.push(
        (msg.params.args || []).map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 250)
      );
    }
  });

  await send("Page.enable");
  await send("Runtime.enable");
  await send("Log.enable");

  // Deterministic in-page fixtures: 40 activity rows make <main> taller than
  // the pane; `/admin?short=1` renders the short variant. All nav links are
  // visible so the sidebar is scrollable too. No backend calls are made.
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const orig = window.fetch.bind(window);
      const json = (status, body) => Promise.resolve(new Response(JSON.stringify(body), {
        status, headers: { "Content-Type": "application/json" },
      }));
      const PERMISSIONS = [
        "dashboard.view","tickets.view","users.view","mail.view","email_domains.view",
        "admins.view","audit.view","admins.impersonate","ai.logs.view","ai.providers.manage",
        "ai.models.manage","ai.settings.manage","ai.usage.view","ai.knowledge.view",
        "ai.knowledge.manage","ai.prompt.manage","ai.quota.view","ai.quota.manage","ai.quota.waive",
      ];
      const ME = {
        ok: true,
        admin: { id: 1, email: "owner@example.com", displayName: "Owner", role: "owner", mustChangePassword: false, auth: "session" },
        csrfToken: "fixture-csrf", expiresInSeconds: 3600, permissions: PERMISSIONS,
        actor: null, impersonation: null,
      };
      const LONG_ACTIVITY = Array.from({ length: 40 }, (_, i) => ({
        id: i + 1, actor: "owner@example.com", action: "ticket.updated #" + (i + 1), at: "2027-01-02 10:00:00",
      }));
      window.fetch = (input, init) => {
        const u = new URL(typeof input === "string" ? input : new URL(input).toString(), location.origin);
        const p = u.pathname;
        if (p === "/api/admin/console/me" || p === "/api/admin/auth/me") return json(200, ME);
        if (p === "/api/admin/console/dashboard") return json(200, {
          ok: true,
          tickets: { total: 42, new: 3, open: 12, resolved: 27, today: 2 },
          mail: { sent: 100, failed: 1, today: 4, failedToday: 0 },
          recentActivity: location.search.includes("short=1") ? [] : LONG_ACTIVITY,
        });
        if (p === "/api/admin/console/tickets") return json(200, { ok: true, total: 0, tickets: [] });
        return orig(input, init);
      };
    })();`,
  });

  /* ---------------- DESKTOP 1440 x 900 ---------------- */
  await setViewport(1440, 900);
  await navigate("/admin", "Overview");
  const d0 = await state();

  check("desktop: shell is a bounded, non-scrolling flex column",
    d0.shell.overflowY === "hidden" && d0.shell.flexDirection === "column" &&
      Math.abs(d0.shell.rect.h - d0.innerHeight) <= 2,
    { shell: d0.shell });
  check("desktop: document has no scrollable overflow",
    d0.doc.scrollHeight <= d0.doc.clientHeight + 1 && d0.doc.scrollWidth <= d0.innerWidth + 1,
    { doc: d0.doc, innerWidth: d0.innerWidth });
  check("desktop: original geometry (224px sidebar left, main right) preserved",
    d0.nav.rect.x < d0.main.rect.x && Math.abs(d0.nav.rect.w - 224) <= 2 &&
      d0.main.rect.w > 700 && d0.body.flexDirection === "row",
    { nav: d0.nav.rect, main: d0.main.rect, bodyDirection: d0.body.flexDirection });
  check("desktop: both columns are real independent scroll containers",
    d0.nav.overflowY === "auto" && d0.main.overflowY === "auto" &&
      d0.nav.overscroll.includes("contain") && d0.main.overscroll.includes("contain") &&
      d0.nav.minHeight === "0px" && d0.main.minHeight === "0px" &&
      d0.body.minHeight === "0px" && d0.body.overflowY === "hidden",
    { nav: d0.nav, main: d0.main, body: d0.body });
  check("desktop: both columns have their own scrollable content and boundaries",
    d0.nav.scrollHeight > d0.nav.clientHeight + 20 &&
      d0.main.scrollHeight > d0.main.clientHeight + 20,
    { nav: [d0.nav.scrollHeight, d0.nav.clientHeight], main: [d0.main.scrollHeight, d0.main.clientHeight] });

  // Calibrate real wheel input.
  await resetScrolls();
  const cal = await wheel("main", "down", 300);
  check("desktop: mouse-wheel calibration (scroll down increases scrollTop)", cal.main.scrollTop > 20, {
    scrollTop: cal.main.scrollTop,
  });

  // A: scrolling the sidebar must not move the main column.
  await resetScrolls();
  const a = await wheel("nav", "down", 320);
  check("desktop: sidebar wheel scroll moves only the sidebar",
    a.nav.scrollTop > 20 && a.main.scrollTop === 0 && a.doc.scrollTop === 0,
    { nav: a.nav.scrollTop, main: a.main.scrollTop, doc: a.doc.scrollTop });

  // B: scrolling the main column must not move the sidebar.
  await resetScrolls();
  const b = await wheel("main", "down", 420);
  check("desktop: main-column wheel scroll moves only the main column",
    b.main.scrollTop > 20 && b.nav.scrollTop === 0 && b.doc.scrollTop === 0,
    { main: b.main.scrollTop, nav: b.nav.scrollTop, doc: b.doc.scrollTop });

  // C: both panes keep independent positions simultaneously (also smooth gesture).
  await resetScrolls();
  await wheel("nav", "down", 220);
  const c = await smoothGesture("main", "down", 420);
  check("desktop: both columns hold independent scroll positions at once",
    c.nav.scrollTop > 20 && c.main.scrollTop > 20 &&
      Math.abs(c.nav.scrollTop - c.main.scrollTop) > 10 && c.doc.scrollTop === 0,
    { nav: c.nav.scrollTop, main: c.main.scrollTop, doc: c.doc.scrollTop });

  // D: top/bottom boundaries — no scroll chaining; opposite pane left at a
  // NON-ZERO offset so an unchanged position is meaningful.
  await setScrolls("max", 180);
  const beforeBottom = await state();
  const dBot = await wheel("nav", "down", 400);
  check("desktop: sidebar at bottom does not chain to main/document",
    dBot.nav.scrollTop >= beforeBottom.nav.scrollTop - 2 &&
      dBot.main.scrollTop === beforeBottom.main.scrollTop && beforeBottom.main.scrollTop > 100 &&
      dBot.doc.scrollTop === 0,
    { nav: dBot.nav.scrollTop, expectedAtLeast: beforeBottom.nav.scrollTop,
      main: dBot.main.scrollTop, mainBefore: beforeBottom.main.scrollTop, doc: dBot.doc.scrollTop });

  await setScrolls(0, 180);
  const dTop = await wheel("nav", "up", 400);
  check("desktop: sidebar at top does not chain to main/document",
    dTop.nav.scrollTop === 0 && dTop.main.scrollTop === 180 && dTop.doc.scrollTop === 0,
    { nav: dTop.nav.scrollTop, main: dTop.main.scrollTop, doc: dTop.doc.scrollTop });

  await setScrolls(120, "max");
  const beforeMainBottom = await state();
  const eBot = await wheel("main", "down", 400);
  check("desktop: main column at bottom does not chain to sidebar/document",
    eBot.main.scrollTop >= beforeMainBottom.main.scrollTop - 2 &&
      eBot.nav.scrollTop === beforeMainBottom.nav.scrollTop && beforeMainBottom.nav.scrollTop > 50 &&
      eBot.doc.scrollTop === 0,
    { main: eBot.main.scrollTop, expectedAtLeast: beforeMainBottom.main.scrollTop,
      nav: eBot.nav.scrollTop, navBefore: beforeMainBottom.nav.scrollTop, doc: eBot.doc.scrollTop });

  await setScrolls(120, 0);
  const eTop = await wheel("main", "up", 400);
  check("desktop: main column at top does not chain to sidebar/document",
    eTop.main.scrollTop === 0 && eTop.nav.scrollTop === 120 && eTop.doc.scrollTop === 0,
    { main: eTop.main.scrollTop, nav: eTop.nav.scrollTop, doc: eTop.doc.scrollTop });

  // E: continuous rapid wheel bursts stay inside their own pane.
  await resetScrolls();
  const f = await wheel("main", "down", 900, { count: 12, stepDelay: 8, settle: 700 });
  check("desktop: rapid continuous wheel bursts stay inside the main column",
    f.main.scrollTop > 400 && f.nav.scrollTop === 0 && f.doc.scrollTop === 0,
    { main: f.main.scrollTop, nav: f.nav.scrollTop, doc: f.doc.scrollTop });
  const g = await wheel("nav", "down", 600, { count: 10, stepDelay: 8, settle: 700 });
  check("desktop: rapid continuous wheel bursts stay inside the sidebar",
    g.nav.scrollTop > 100 && g.main.scrollTop === f.main.scrollTop && g.doc.scrollTop === 0,
    { nav: g.nav.scrollTop, mainBefore: f.main.scrollTop, mainAfter: g.main.scrollTop, doc: g.doc.scrollTop });

  // F: menu / page switching via real sidebar link clicks.
  await setScrolls(120, 400);
  const clicked = await evaluate(`(() => {
    const a = document.querySelector('.admin-nav a[href="/admin/tickets"]');
    if (!a) return false; a.click(); return true;
  })()`);
  await waitFor(`location.pathname === "/admin/tickets"`);
  await sleep(500);
  const h = await state();
  check("desktop: menu/page switch resets main to top and keeps sidebar position",
    clicked && h.path === "/admin/tickets" && h.main.scrollTop === 0 &&
      h.nav.scrollTop === 120 && h.doc.scrollTop === 0,
    { path: h.path, main: h.main.scrollTop, nav: h.nav.scrollTop });
  const h2 = await wheel("nav", "down", 260);
  check("desktop: page switch keeps both columns independent",
    h2.nav.scrollTop > 120 && h2.main.scrollTop === 0 && h2.doc.scrollTop === 0,
    { nav: h2.nav.scrollTop, main: h2.main.scrollTop, doc: h2.doc.scrollTop });

  // G: viewport changes (window resize / different monitors).
  for (const vp of [{ w: 1280, h: 800 }, { w: 1024, h: 768 }, { w: 1920, h: 1080 }]) {
    await setViewport(vp.w, vp.h);
    await navigate("/admin", "Overview");
    await resetScrolls();
    const v = await wheel("nav", "down", 240);
    const sidebarScrollable = v.nav.scrollHeight > v.nav.clientHeight + 20;
    const v2 = await wheel("main", "down", 240);
    check(`desktop: viewport ${vp.w}x${vp.h} keeps columns independent`,
      v.main.scrollTop === 0 && v2.main.scrollTop > 0 &&
        (sidebarScrollable ? v2.nav.scrollTop > 0 : v2.nav.scrollTop === 0) &&
        v2.doc.scrollTop === 0 && Math.abs(v2.shell.rect.h - vp.h) <= 2 &&
        v2.doc.scrollWidth <= vp.w + 1,
      { shellH: v2.shell.rect.h, sidebarScrollable, nav: v2.nav.scrollTop,
        navScrollHeight: v.nav.scrollHeight, navClientHeight: v.nav.clientHeight,
        main: v2.main.scrollTop, docScrollWidth: v2.doc.scrollWidth, doc: v2.doc.scrollTop });
  }

  // H: content shorter than one screen.
  await setViewport(1440, 900);
  await navigate("/admin?short=1", "Overview");
  const short0 = await state();
  check("desktop: short-content page leaves the main column without vertical overflow",
    short0.main.scrollHeight <= short0.main.clientHeight + 1,
    { scrollHeight: short0.main.scrollHeight, clientHeight: short0.main.clientHeight });
  await resetScrolls();
  const shortNav = await wheel("nav", "down", 300);
  const shortMain = await wheel("main", "down", 300);
  check("desktop: short-content page still has no cross-column scroll chaining",
    shortNav.main.scrollTop === 0 && shortMain.main.scrollTop === 0 &&
      shortMain.nav.scrollTop === shortNav.nav.scrollTop && shortMain.doc.scrollTop === 0,
    { nav: shortMain.nav.scrollTop, main: shortMain.main.scrollTop, doc: shortMain.doc.scrollTop });
  const desktopShot = await screenshot("desktop-1440");

  /* ---------------- MOBILE REGRESSION (untouched) ---------------- */
  await setViewport(390, 844, true);
  await navigate("/admin", "Overview");
  const m0 = await state();
  check("mobile regression: original document-level layout unchanged",
    m0.shell.overflowY === "visible" && m0.body.flexDirection === "column" &&
      m0.nav.overflowX === "auto" && m0.main.overflowY === "visible" &&
      m0.body.overflowY === "visible",
    { shellOverflow: m0.shell.overflowY, bodyDirection: m0.body.flexDirection,
      navOverflowX: m0.nav.overflowX, mainOverflowY: m0.main.overflowY });
  await evaluate(`(() => { window.scrollTo({ top: 150, behavior: 'instant' }); return true; })()`);
  await sleep(250);
  const m1 = await state();
  check("mobile regression: original document scrolling still works",
    m1.doc.scrollTop >= 140 && m1.doc.scrollHeight > m1.doc.clientHeight,
    { docScrollTop: m1.doc.scrollTop, scrollHeight: m1.doc.scrollHeight, clientHeight: m1.doc.clientHeight });
  const mobileShot = await screenshot("mobile-390-regression");

  const failed = results.filter((r) => !r.ok);
  const summary = {
    ok: failed.length === 0 && exceptions.length === 0,
    base: BASE,
    total: results.length,
    passed: results.length - failed.length,
    failed,
    exceptions,
    consoleErrors: consoleErrors.slice(0, 20),
    screenshots: { desktopShot, mobileShot },
    results,
  };
  console.log(JSON.stringify(summary, null, 2));
  if (!summary.ok) process.exitCode = 1;
} catch (err) {
  console.error(JSON.stringify({ ok: false, error: String(err?.message || err), results }, null, 2));
  process.exitCode = 1;
} finally {
  try {
    ws?.close();
  } catch {}
  chrome.kill("SIGKILL");
}
