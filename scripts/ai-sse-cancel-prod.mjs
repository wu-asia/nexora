/** Deliberate mid-stream cancel test — aborts after first content event. */
const BASE = "https://alexmike.lxi.be";
const COOKIE = process.env.NEXORA_COOKIE_TOKEN;
const CSRF = process.env.NEXORA_CSRF_TOKEN;
const t0 = Date.now();
const controller = new AbortController();
const res = await fetch(`${BASE}/api/ai/chat/stream`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Cookie: `nexora_user=${COOKIE}`,
    "X-CSRF-Token": CSRF,
  },
  body: JSON.stringify({
    message: "请用三句话介绍一下南京林业大学的校史。",
  }),
  signal: controller.signal,
});
console.log(JSON.stringify({ http_status: res.status, content_type: res.headers.get("content-type") }));
const decoder = new TextDecoder("utf-8");
let buffer = "";
const reader = res.body.getReader();
const events = [];
try {
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n\n")) >= 0) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const type = /^event: (.+)$/m.exec(frame)?.[1] ?? "?";
      events.push(type);
      console.log(`EVENT@${Date.now() - t0}ms ${type}`);
      if (type === "content_delta" && !controller.signal.aborted) {
        controller.abort();
        console.log("CLIENT_ABORT@now");
      }
    }
  }
} catch (e) {
  console.log("read_ended:", e?.name);
}
console.log(JSON.stringify({ events, total_ms: Date.now() - t0 }));
