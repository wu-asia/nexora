/**
 * SSRF-safe URL validation and outbound HTTP probing for AI providers.
 *
 * Defences (all enforced on every hop, including redirects):
 *   1. Host allowlist — only configured provider hosts may be used; a client
 *      cannot submit an arbitrary Base URL even if it resolves to a public IP.
 *   2. HTTPS only in production (plain HTTP is a non-production opt-in for
 *      local mock upstream tests), default port 443 only.
 *   3. No embedded credentials, no query string or fragment in Base URLs.
 *   4. Rejects localhost, private/loopback/link-local/CGNAT/reserved IPv4 and
 *      non-global IPv6, IPv4-mapped private addresses, cloud metadata hosts,
 *      and internal DNS suffixes.
 *   5. Resolves every DNS A/AAAA record and rejects if ANY address is unsafe.
 *   6. Pins the vetted IP in the outbound request's `lookup` callback so DNS
 *      cannot be re-resolved to a different address between check and connect.
 *   7. Manual redirect handling capped at MAX_REDIRECTS with full re-validation
 *      and Authorization stripping on cross-origin redirects.
 *
 * No plaintext credential is ever logged or returned in a probe result.
 */

import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { AppError } from "./errors.js";

const MAX_REDIRECTS = 2;
const MAX_RESPONSE_BYTES = 64 * 1024;

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".arpa", ".home.arpa"];
const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "metadata",
  "metadata.google.internal",
  "instance-data",
  "ip6-localhost",
  "ip6-loopback",
]);

function blockedError() {
  return new AppError("ai_provider_url_blocked", {
    status: 400,
    message: "The provider URL is not allowed by the network policy.",
    fields: {
      baseUrl: "Use an approved HTTPS provider Base URL.",
    },
  });
}

function timeoutError() {
  return new AppError("ai_provider_timeout", {
    status: 504,
    message: "The provider connection timed out.",
  });
}

function ipv4ToInt(ip) {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return -1;
  }
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
}

function inCidr4(ip, base, prefix) {
  const value = ipv4ToInt(ip);
  if (value < 0) return false;
  const network = ipv4ToInt(base);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (value & mask) === (network & mask);
}

const BLOCKED_IPV4_RANGES = [
  ["0.0.0.0", 8],          // "this" network
  ["10.0.0.0", 8],         // RFC1918 private
  ["100.64.0.0", 10],      // CGNAT / shared address space
  ["127.0.0.0", 8],        // loopback
  ["169.254.0.0", 16],     // link-local + cloud metadata (169.254.169.254)
  ["172.16.0.0", 12],      // RFC1918 private
  ["192.0.0.0", 24],       // IETF protocol assignments
  ["192.0.2.0", 24],       // TEST-NET-1
  ["192.168.0.0", 16],     // RFC1918 private
  ["198.18.0.0", 15],      // benchmarking
  ["198.51.100.0", 24],    // TEST-NET-2
  ["203.0.113.0", 24],     // TEST-NET-3
  ["224.0.0.0", 4],        // multicast + reserved (224.0.0.0/4)
];

function isLoopbackIp(address) {
  return address === "127.0.0.1" || address === "::1";
}

function isPublicIpv4(ip) {
  return BLOCKED_IPV4_RANGES.every(([base, prefix]) => !inCidr4(ip, base, prefix));
}

function isPublicIpv6(ip) {
  const lower = ip.toLowerCase().split("%")[0];
  if (!net.isIPv6(lower)) return false;
  // IPv4-mapped / IPv4-compatible addresses must satisfy the IPv4 policy.
  if (lower.startsWith("::ffff:")) {
    const embedded = lower.slice(7);
    return net.isIPv4(embedded) && isPublicIpv4(embedded);
  }
  if (lower === "::" || lower === "::1") return false;
  // Global unicast only (2000::/3), excluding well-known non-global ranges.
  const first = Number.parseInt(lower.split(":")[0], 16);
  if (!(first >= 0x2000 && first <= 0x3fff)) return false;
  if (lower.startsWith("2001:db8:")) return false; // documentation
  if (lower.startsWith("2002:")) return false;     // 6to4 (may embed private IPv4)
  if (lower.startsWith("64:ff9b:")) return false;  // NAT64
  return true;
}

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return isPublicIpv4(address);
  if (family === 6) return isPublicIpv6(address);
  return false;
}

function normalizeAllowedHosts(rawHosts) {
  if (Array.isArray(rawHosts)) return rawHosts;
  if (typeof rawHosts === "string") {
    return rawHosts.split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  }
  return ["acm.njfu.edu.cn"];
}

/**
 * Validates a provider Base URL and resolves its vetted IP.
 *
 * @param {string} raw
 * @param {object} [options]
 * @param {string[]|string} [options.allowedHosts]
 * @param {boolean} [options.allowInsecure]  non-production opt-in only
 * @param {boolean} [options.allowQuery]     probe endpoints may append paths
 * @param {(host: string) => Promise<Array<{address: string, family: number}>>} [options.resolveHost]
 */
export async function validateProviderUrl(raw, options = {}) {
  const allowedHosts = normalizeAllowedHosts(options.allowedHosts);
  const allowInsecure = options.allowInsecure === true;
  const resolveHost = options.resolveHost || ((host) => dns.lookup(host, { all: true, verbatim: true }));

  if (typeof raw !== "string" || raw.trim() === "") throw blockedError();
  let parsed;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw blockedError();
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== "https:" && !(allowInsecure && protocol === "http:")) {
    throw blockedError();
  }
  if (parsed.username || parsed.password) throw blockedError();
  if (!options.allowQuery && (parsed.search || parsed.hash)) throw blockedError();

  // Production requires the standard HTTPS port; dev opt-in permits local
  // ephemeral ports for mock upstream servers.
  if (parsed.port && protocol === "https:" && parsed.port !== "443" && !allowInsecure) {
    throw blockedError();
  }

  let hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (hostname.endsWith(".")) hostname = hostname.slice(0, -1);
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || BLOCKED_SUFFIXES.some((s) => hostname.endsWith(s))) {
    throw blockedError();
  }
  if (!allowedHosts.includes(hostname)) throw blockedError();

  const literalFamily = net.isIP(hostname);
  let addresses;
  if (literalFamily) {
    addresses = [{ address: hostname, family: literalFamily }];
  } else {
    try {
      addresses = await resolveHost(hostname);
    } catch {
      throw blockedError();
    }
  }
  if (!Array.isArray(addresses) || addresses.length === 0) throw blockedError();

  for (const entry of addresses) {
    const address = entry?.address;
    if (typeof address !== "string" || !isPublicAddress(address)) {
      // Loopback is tolerated ONLY under the explicit non-production opt-in,
      // and only for loopback addresses — never RFC1918 or link-local.
      if (!(allowInsecure && isLoopbackIp(address))) throw blockedError();
    }
  }

  // Prefer IPv4 when the host resolves to both families: production hosts
  // without IPv6 routing (e.g. LXI) would otherwise pin the unreachable AAAA
  // answer and fail fast. Prefer-not-force — AAAA-only hosts keep using IPv6.
  let chosen = addresses[0];
  if (options.forceIpv4 && !literalFamily) {
    const ipv4 = addresses.find((entry) => net.isIP(entry?.address) === 4);
    if (ipv4) chosen = ipv4;
  }

  const normalized = new URL(parsed.toString());
  normalized.hash = "";
  if (!options.allowQuery) normalized.search = "";
  normalized.pathname = normalized.pathname.replace(/\/+$/, "") || "/";

  return {
    url: normalized.toString(),
    hostname,
    address: chosen.address,
    family: chosen.family === 6 ? 6 : 4,
  };
}

/** Classifies a low-level socket error into a non-secret transport layer. */
export function transportLayer(error) {
  const codes = new Set();
  if (error?.code) codes.add(String(error.code).toUpperCase());
  if (error?.cause?.code) codes.add(String(error.cause.code).toUpperCase());
  if (Array.isArray(error?.errors)) {
    for (const inner of error.errors) {
      if (inner?.code) codes.add(String(inner.code).toUpperCase());
    }
  }
  const has = (prefixes) => [...codes].some((code) => prefixes.some((p) => code === p || code.startsWith(p)));
  if (has(["ENOTFOUND", "EAI_AGAIN", "ENODATA", "ESERVFAIL"])) return "dns_failure";
  if (has(["ERR_TLS", "ERR_SSL", "ERR_CERT", "CERT_"])) return "tls_failure";
  if (
    has([
      "ENETUNREACH",
      "EHOSTUNREACH",
      "ECONNREFUSED",
      "ECONNRESET",
      "ECONNABORTED",
      "EPIPE",
      "EACCES",
      "ETIMEDOUT",
    ])
  ) {
    return "tcp_failure";
  }
  return "network_failure";
}

function unreachableError(error) {
  return new AppError("ai_provider_unreachable", {
    status: 502,
    message: "The provider could not be reached.",
    details: { layer: transportLayer(error) },
  });
}

function requestOnce(target, { method, headers, body, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.startsWith("https:");
    const transport = isHttps ? https : http;
    // Stage telemetry (non-secret): TCP/TLS connect and time-to-first-byte,
    // so a slow reply can be attributed to the network leg vs the model.
    let connectMs = null;
    let ttfbMs = null;
    const startedAt = Date.now();
    // Pin the already-vetted DNS answer into the socket so a rebinding
    // response cannot redirect the TCP connection to another address.
    const lookup = (_hostname, options, callback) => {
      // Node >= 20 requests `all: true` answers; returning a bare address in
      // that mode produces ERR_INVALID_IP_ADDRESS.
      if (options && options.all === true) {
        callback(null, [{ address: target.address, family: target.family }]);
      } else {
        callback(null, target.address, target.family);
      }
    };
    const req = transport.request(
      target.url,
      {
        method,
        headers,
        lookup,
        servername: net.isIP(target.hostname) ? undefined : target.hostname,
        rejectUnauthorized: true,
        timeout: timeoutMs,
      },
      (res) => {
        ttfbMs = Date.now() - startedAt;
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size <= MAX_RESPONSE_BYTES) chunks.push(chunk);
          else res.destroy();
        });
        res.on("end", () => {
          cleanupSignal();
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
            connectMs,
            ttfbMs,
          });
        });
        res.on("error", (error) => {
          cleanupSignal();
          reject(error);
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      reject(timeoutError());
    });
    req.on("error", (error) => {
      cleanupSignal();
      if (error?.code === "ai_provider_timeout" || error?.code === "AI_PROVIDER_TIMEOUT") reject(error);
      else reject(unreachableError(error));
    });
    // Caller cancellation (e.g. a gateway deadline) surfaces as the same
    // timeout taxonomy: no response arrived, so the outcome is ambiguous.
    // Connect timing: socket assignment -> TCP connect -> (optional) TLS.
    let connectStartedAt = null;
    req.on("socket", (socket) => {
      connectStartedAt = Date.now();
      socket.once("connect", () => {
        connectMs = Date.now() - connectStartedAt;
      });
      socket.once("secureConnect", () => {
        connectMs = Date.now() - connectStartedAt;
      });
    });
    let onAbort = null;
    const cleanupSignal = () => {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    };
    if (signal) {
      if (signal.aborted) {
        reject(timeoutError());
        return;
      }
      onAbort = () => {
        req.destroy(timeoutError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    if (body) req.write(body);
    req.end();
  });
}

/**
 * Streaming variant of requestOnce: resolves as soon as the response HEADERS
 * arrive and hands the raw response stream to the caller, so SSE events can
 * be consumed incrementally instead of buffering the whole body.
 *
 * The caller owns the stream afterwards: it must consume/destroy it and apply
 * its own idle timeout. Cancellation during the connect phase still works via
 * the AbortSignal; after resolve() the caller controls the socket.
 */
function requestOnceStream(target, { method, headers, body, timeoutMs, signal }) {
  return new Promise((resolve, reject) => {
    const isHttps = target.url.startsWith("https:");
    const transport = isHttps ? https : http;
    let connectMs = null;
    let ttfbMs = null;
    const startedAt = Date.now();
    // Same DNS pin as requestOnce (all:true-safe callback shape).
    const lookup = (_hostname, options, callback) => {
      if (options && options.all === true) {
        callback(null, [{ address: target.address, family: target.family }]);
      } else {
        callback(null, target.address, target.family);
      }
    };
    const req = transport.request(
      target.url,
      {
        method,
        headers,
        lookup,
        servername: net.isIP(target.hostname) ? undefined : target.hostname,
        rejectUnauthorized: true,
        timeout: timeoutMs,
      },
      (res) => {
        ttfbMs = Date.now() - startedAt;
        cleanupSignal();
        resolve({
          status: res.statusCode || 0,
          headers: res.headers,
          stream: res,
          request: req,
          connectMs,
          ttfbMs,
        });
      }
    );
    req.on("timeout", () => {
      req.destroy();
      reject(timeoutError());
    });
    req.on("error", (error) => {
      cleanupSignal();
      if (error?.code === "ai_provider_timeout" || error?.code === "AI_PROVIDER_TIMEOUT") reject(error);
      else reject(unreachableError(error));
    });
    let connectStartedAt = null;
    req.on("socket", (socket) => {
      connectStartedAt = Date.now();
      socket.once("connect", () => {
        connectMs = Date.now() - connectStartedAt;
      });
      socket.once("secureConnect", () => {
        connectMs = Date.now() - connectStartedAt;
      });
    });
    let onAbort = null;
    const cleanupSignal = () => {
      if (signal && onAbort) signal.removeEventListener("abort", onAbort);
    };
    if (signal) {
      if (signal.aborted) {
        reject(timeoutError());
        return;
      }
      onAbort = () => {
        req.destroy(timeoutError());
      };
      signal.addEventListener("abort", onAbort, { once: true });
    }
    if (body) req.write(body);
    req.end();
  });
}

/**
 * Streaming outbound fetch with the full SSRF control set (host allowlist,
 * DNS pin with IPv4 preference, TLS verification). Completion POSTs never
 * follow redirects (maxRedirects defaults to 0), so this resolves after a
 * single validated hop; the response stream is returned unconsumed.
 */
export async function safeProviderFetchStream(rawUrl, options = {}) {
  const started = Date.now();
  const method = options.method || "GET";
  const timeoutMs = options.timeoutMs || 10000;
  const maxRedirects = options.maxRedirects ?? 0;
  if (maxRedirects !== 0) {
    // Streaming + redirect re-following would leak the authenticated stream;
    // completion calls must not redirect anyway (callUpstream forces 0).
    throw blockedError();
  }
  const headers = { Accept: "application/json", ...(options.headers || {}) };
  const body = options.body || null;
  const target = await validateProviderUrl(rawUrl, {
    ...options,
    allowQuery: true,
  });
  const response = await requestOnceStream(target, {
    method,
    headers,
    body,
    timeoutMs,
    signal: options.signal,
  });
  return {
    status: response.status,
    headers: response.headers,
    stream: response.stream,
    request: response.request,
    finalUrl: target.url,
    latencyMs: Date.now() - started,
    connectMs: response.connectMs ?? null,
    ttfbMs: response.ttfbMs ?? null,
  };
}

/**
 * Performs an outbound probe with strict SSRF controls and capped redirects.
 * Returns a non-secret result object safe to send to an Owner console client.
 */
export async function safeProviderFetch(rawUrl, options = {}) {
  const started = Date.now();
  const method = options.method || "GET";
  const timeoutMs = options.timeoutMs || 10000;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  let headers = { Accept: "application/json", ...(options.headers || {}) };
  let body = options.body || null;
  let url = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const target = await validateProviderUrl(url, {
      ...options,
      allowQuery: true,
    });
    const response = await requestOnce(target, {
      method,
      headers,
      body,
      timeoutMs,
      signal: options.signal,
    });

    if (
      response.status >= 300 &&
      response.status < 400 &&
      typeof response.headers?.location === "string"
    ) {
      // Exceeding the redirect budget is a policy failure, never a silent
      // "unreachable" result that hides the redirect chain.
      if (hop >= maxRedirects) throw blockedError();
      const next = new URL(response.headers.location, target.url).toString();
      // Strip credentials on every redirect; on cross-origin redirects also
      // drop any Authorization header.
      const nextHost = new URL(next).hostname.toLowerCase();
      if (nextHost !== target.hostname) {
        headers = Object.fromEntries(
          Object.entries(headers).filter(([key]) => key.toLowerCase() !== "authorization")
        );
      }
      url = next;
      body = null;
      continue;
    }

    return {
      ok: response.status >= 200 && response.status < 300,
      status: response.status,
      body: response.body,
      finalUrl: target.url,
      latencyMs: Date.now() - started,
      connectMs: response.connectMs ?? null,
      ttfbMs: response.ttfbMs ?? null,
      redirects: hop,
    };
  }

  throw blockedError();
}
