// Phase 15 — non-API network diagnostics on LXI (no HTTP request, no quota).
const dns = require("node:dns");
const net = require("node:net");

(async () => {
  const host = "acm.njfu.edu.cn";
  try {
    const a = await dns.promises.resolve4(host);
    console.log("A  (IPv4):", JSON.stringify(a));
  } catch (e) {
    console.log("A  resolve failed:", e.code ?? e.message);
  }
  try {
    const aaaa = await dns.promises.resolve6(host);
    console.log("AAAA (IPv6):", JSON.stringify(aaaa));
  } catch (e) {
    console.log("AAAA resolve failed:", e.code ?? e.message);
  }
  try {
    const all = await dns.promises.lookup(host, { all: true, order: "ipv4first" });
    console.log("lookup(all, ipv4first):", JSON.stringify(all));
  } catch (e) {
    console.log("lookup failed:", e.code ?? e.message);
  }

  const tryConn = (addr, fam) =>
    new Promise((res) => {
      const s = net.connect({ host: addr, port: 443, family: fam });
      const t0 = Date.now();
      const done = (ok, why) => {
        s.destroy();
        res({ addr, fam, ok, why, ms: Date.now() - t0 });
      };
      s.setTimeout(8000, () => done(false, "timeout"));
      s.on("connect", () => done(true, "tcp_connect_ok"));
      s.on("error", (e) => done(false, e.code ?? e.message));
    });

  const v4 = await dns.promises.resolve4(host).catch(() => []);
  const v6 = await dns.promises.resolve6(host).catch(() => []);
  if (v4[0]) console.log("TCP v4 443:", JSON.stringify(await tryConn(v4[0], 4)));
  if (v6[0]) console.log("TCP v6 443:", JSON.stringify(await tryConn(v6[0], 6)));

  // Reproduce the exact error shape the request saw: https.request without pinning.
  await new Promise((res) => {
    const https = require("node:https");
    const t0 = Date.now();
    const req = https.request({ host, path: "/", method: "HEAD" }, (r) => {
      console.log("unpinned https HEAD:", "status", r.statusCode, "at", Date.now() - t0, "ms");
      r.destroy();
      res();
    });
    req.on("error", (e) => {
      console.log(
        "unpinned https HEAD error at", Date.now() - t0, "ms:",
        "name=", e.constructor.name, "message=", JSON.stringify(e.message),
        "code=", e.code, "errors=", JSON.stringify((e.errors ?? []).map((x) => ({ code: x.code, message: x.message }))),
      );
      res();
    });
    req.end();
  });
})();
