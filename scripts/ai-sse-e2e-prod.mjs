/**
 * Production E2E SSE acceptance — exactly ONE real streaming request through
 * the public URL (LXI reverse proxy included). Times each event arrival to
 * detect proxy buffering. Credentials via env, never written to disk.
 */
const BASE = "https://alexmike.lxi.be";
const COOKIE = process.env.NEXORA_COOKIE_TOKEN;
const CSRF = process.env.NEXORA_CSRF_TOKEN;
if (!COOKIE || !CSRF) {
  console.error("missing env credentials");
  process.exit(1);
}

const t0 = Date.now();
const res = await fetch(`${BASE}/api/ai/chat/stream`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Cookie: `nexora_user=${COOKIE}`,
    "X-CSRF-Token": CSRF,
  },
  body: JSON.stringify({ message: "请只回复：OK" }),
  signal: AbortSignal.timeout(120_000),
});

console.log(JSON.stringify({
  http_status: res.status,
  content_type: res.headers.get("content-type"),
  cache_control: res.headers.get("cache-control"),
  x_accel_buffering: res.headers.get("x-accel-buffering"),
  ttfb_ms: Date.now() - t0,
}));

if (!res.ok || !(res.headers.get("content-type") ?? "").includes("text/event-stream")) {
  console.log("body:", (await res.text()).slice(0, 500));
  process.exit(0);
}

const decoder = new TextDecoder("utf-8");
let buffer = "";
let events = [];
const reader = res.body.getReader();
let done = false;
while (!done) {
  const { done: d, value } = await reader.read();
  if (d) break;
  const at = Date.now() - t0;
  buffer += decoder.decode(value, { stream: true });
  let idx;
  while ((idx = buffer.indexOf("\n\n")) >= 0) {
    const frame = buffer.slice(0, idx);
    buffer = buffer.slice(idx + 2);
    const ev = { at_ms: at, raw: frame.trim() };
    events.push(ev);
    console.log(`EVENT@${at}ms ${frame.replace(/\n/g, " | ").slice(0, 220)}`);
  }
}
console.log(JSON.stringify({ total_events: events.length, total_ms: Date.now() - t0 }));
