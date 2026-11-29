// Fetching untrusted URLs (search results, manual "Add URL") without reaching internal networks.
// Every hop (redirects are followed by hand, at most 5) must be http(s) on port 80/443, have a public
// host name, and resolve (A + AAAA) only to globally routable addresses. Bodies are capped.
// safeFetch never throws. Residual risk: fetch() resolves the name again (DNS rebinding between our
// check and the connection); acceptable here because nothing secret is reachable from the function.

export const USER_AGENT = "LikenessGuardBot/0.1 (impersonation monitoring for one public figure; read-only)";

export interface SafeFetchOptions {
  timeoutMs?: number; // whole request, all hops (default 8 s)
  maxBytes?: number; // body cap (default 1 MB)
  method?: "GET" | "HEAD";
  headers?: Record<string, string>;
  as?: "text" | "bytes"; // body type (default text)
  /** Read the body only when the final content-type matches (e.g. /html/). Otherwise body is null. */
  onlyTypes?: RegExp;
}

export interface SafeFetchResult {
  ok: boolean; // final response was 2xx
  status: number; // 0 when no response (blocked, DNS, network, timeout)
  finalUrl: string;
  headers: Headers | null;
  body: string | Uint8Array | null;
  truncated: boolean;
  error?: string; // short code: bad_url, blocked_scheme, blocked_port, blocked_host, dns_failed,
  //                 dns_no_address, blocked_address, too_many_redirects, timeout, network
}

export interface SafeFetchDeps {
  resolve?: (host: string, signal: AbortSignal) => Promise<string[]>;
  fetch?: typeof fetch;
}

const MAX_REDIRECTS = 5;

// ------------------------------------------------------------------ IP classification

/** Parses dotted IPv4 into 4 bytes, or null. */
export function parseIPv4(s: string): number[] | null {
  const m = s.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return null;
  const b = m.slice(1).map(Number);
  return b.every((x) => x <= 255) ? b : null;
}

/** Parses IPv6 (with ::, embedded IPv4 and %zone) into 16 bytes, or null. */
export function parseIPv6(input: string): number[] | null {
  let s = input.replace(/^\[|\]$/g, "").replace(/%.*$/, "").toLowerCase();
  if (!s.includes(":")) return null;
  let tail: number[] = [];
  const v4 = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (v4) {
    const b = parseIPv4(v4[2]);
    if (!b) return null;
    tail = b;
    s = v4[1] + "0:0"; // placeholder groups, replaced below
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const groups = (h: string) => (h === "" ? [] : h.split(":"));
  const head = groups(halves[0]);
  const rest = halves.length === 2 ? groups(halves[1]) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  const bytes: number[] = [];
  for (const g of all) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const n = parseInt(g, 16);
    bytes.push(n >> 8, n & 0xff);
  }
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

const inV4 = (b: number[], net: number[], bits: number) => {
  for (let i = 0; i < 4; i++) {
    const take = Math.max(0, Math.min(8, bits - i * 8));
    const mask = take === 0 ? 0 : (0xff << (8 - take)) & 0xff;
    if ((b[i] & mask) !== (net[i] & mask)) return false;
  }
  return true;
};

// Special-purpose IPv4 ranges (IANA registry) that are not globally reachable.
const V4_BLOCKED: [number[], number][] = [
  [[0, 0, 0, 0], 8], [[10, 0, 0, 0], 8], [[100, 64, 0, 0], 10], [[127, 0, 0, 0], 8],
  [[169, 254, 0, 0], 16], [[172, 16, 0, 0], 12], [[192, 0, 0, 0], 24], [[192, 0, 2, 0], 24],
  [[192, 31, 196, 0], 24], [[192, 52, 193, 0], 24], [[192, 88, 99, 0], 24], [[192, 168, 0, 0], 16],
  [[192, 175, 48, 0], 24], [[198, 18, 0, 0], 15], [[198, 51, 100, 0], 24], [[203, 0, 113, 0], 24],
  [[224, 0, 0, 0], 4], [[240, 0, 0, 0], 4],
];

export function isGlobalIPv4(b: number[]): boolean {
  return !V4_BLOCKED.some(([net, bits]) => inV4(b, net, bits));
}

export function isGlobalIPv6(b: number[]): boolean {
  const zero = (from: number, to: number) => b.slice(from, to).every((x) => x === 0);
  // IPv4-mapped ::ffff:a.b.c.d, IPv4-compatible ::a.b.c.d, NAT64 64:ff9b::a.b.c.d -> judge the IPv4 part
  // (compatible and NAT64 forms are rejected outright: no public site needs them).
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return isGlobalIPv4(b.slice(12));
  if (zero(0, 12)) return false; // ::, ::1, ::a.b.c.d
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b) return false; // 64:ff9b::/96 and /48
  // Only global unicast 2000::/3, minus special ranges inside it.
  if ((b[0] & 0xe0) !== 0x20) return false; // also covers fc00::/7, fe80::/10, fec0::/10, ff00::/8, 100::/64
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] < 0x02) return false; // 2001::/23 (Teredo, benchmarking, ORCHID...)
  if (b[0] === 0x20 && b[1] === 0x01 && b[2] === 0x0d && b[3] === 0xb8) return false; // 2001:db8::/32 docs
  if (b[0] === 0x20 && b[1] === 0x02) return false; // 2002::/16 6to4
  if (b[0] === 0x3f && b[1] === 0xff && (b[2] & 0xf0) === 0x00) return false; // 3fff::/20 docs
  return true;
}

/** true only for a parseable, globally routable IPv4 or IPv6 address. */
export function isGlobalIp(ip: string): boolean {
  const v4 = parseIPv4(ip);
  if (v4) return isGlobalIPv4(v4);
  const v6 = parseIPv6(ip);
  return v6 ? isGlobalIPv6(v6) : false;
}

// ------------------------------------------------------------------ URL checks

const BLOCKED_SUFFIXES = [
  "localhost", "local", "internal", "intranet", "lan", "home", "corp", "private", "localdomain", "arpa", "test",
  "invalid", "example",
];

export type HostCheck = { ok: true; host: string; ip: boolean } | { ok: false; error: string };

/** Checks scheme, port and host name of one hop (no DNS). */
export function checkUrl(raw: string): HostCheck {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, error: "bad_url" };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: "blocked_scheme" };
  if (u.port !== "" && u.port !== "80" && u.port !== "443") return { ok: false, error: "blocked_port" };
  if (u.username || u.password) return { ok: false, error: "bad_url" };
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) return isGlobalIp(host) ? { ok: true, host, ip: true } : { ok: false, error: "blocked_address" };
  if (parseIPv4(host)) return isGlobalIp(host) ? { ok: true, host, ip: true } : { ok: false, error: "blocked_address" };
  if (!host.includes(".")) return { ok: false, error: "blocked_host" };
  const tld = host.slice(host.lastIndexOf(".") + 1);
  if (BLOCKED_SUFFIXES.includes(tld) || /^\d+$/.test(tld)) return { ok: false, error: "blocked_host" };
  return { ok: true, host, ip: false };
}

// ------------------------------------------------------------------ DNS

class DnsError extends Error {}

/** A and AAAA via Deno.resolveDns; falls back to DNS-over-HTTPS if the runtime can't resolve. */
export async function resolveHost(host: string, signal: AbortSignal): Promise<string[]> {
  const kinds = ["A", "AAAA"] as const;
  if (typeof Deno.resolveDns === "function") {
    const res = await Promise.allSettled(kinds.map((k) => Deno.resolveDns(host, k, { signal })));
    const addrs = res.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
    const hardFail = res.some((r) => r.status === "rejected" && !(r.reason instanceof Deno.errors.NotFound));
    if (addrs.length || !hardFail) return addrs;
    if (signal.aborted) throw new DnsError("timeout");
  }
  return resolveDoh(host, signal);
}

async function resolveDoh(host: string, signal: AbortSignal): Promise<string[]> {
  const out: string[] = [];
  for (const [type, code] of [["A", 1], ["AAAA", 28]] as const) {
    const res = await fetch(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
      headers: { accept: "application/dns-json" },
      signal,
    });
    if (!res.ok) throw new DnsError("dns_failed");
    const j = await res.json() as { Answer?: { type: number; data: string }[] };
    for (const a of j.Answer ?? []) if (a.type === code) out.push(a.data);
  }
  return out;
}

// ------------------------------------------------------------------ fetch

async function readCapped(res: Response, maxBytes: number): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (!res.body) return { bytes: new Uint8Array(0), truncated: false };
  const reader = res.body.getReader();
  const buf = new Uint8Array(maxBytes);
  let size = 0;
  let truncated = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = maxBytes - size;
    buf.set(value.subarray(0, room), size);
    size += Math.min(room, value.length);
    if (value.length > room || size >= maxBytes) {
      truncated = value.length > room;
      break;
    }
  }
  await reader.cancel().catch(() => {});
  return { bytes: buf.subarray(0, size), truncated };
}

export async function safeFetch(
  url: string,
  opts: SafeFetchOptions = {},
  deps: SafeFetchDeps = {},
): Promise<SafeFetchResult> {
  const signal = AbortSignal.timeout(opts.timeoutMs ?? 8_000);
  const resolve = deps.resolve ?? resolveHost;
  const doFetch = deps.fetch ?? fetch;
  const fail = (finalUrl: string, error: string, status = 0): SafeFetchResult =>
    ({ ok: false, status, finalUrl, headers: null, body: null, truncated: false, error });

  let current = url;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const check = checkUrl(current);
      if (!check.ok) return fail(current, check.error);
      if (!check.ip) {
        let addrs: string[];
        try {
          addrs = await resolve(check.host, signal);
        } catch (e) {
          return fail(current, signal.aborted ? "timeout" : e instanceof DnsError ? e.message : "dns_failed");
        }
        if (!addrs.length) return fail(current, "dns_no_address");
        if (!addrs.every(isGlobalIp)) return fail(current, "blocked_address");
      }
      const res = await doFetch(current, {
        method: opts.method ?? "GET",
        redirect: "manual",
        signal,
        headers: { "user-agent": USER_AGENT, ...opts.headers },
      });
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        await res.body?.cancel();
        current = new URL(loc, current).toString();
        continue;
      }
      const type = res.headers.get("content-type") ?? "";
      const wanted = opts.method !== "HEAD" && (!opts.onlyTypes || opts.onlyTypes.test(type));
      if (!wanted) {
        await res.body?.cancel();
        return { ok: res.ok, status: res.status, finalUrl: current, headers: res.headers, body: null, truncated: false };
      }
      const { bytes, truncated } = await readCapped(res, opts.maxBytes ?? 1_000_000);
      const body = opts.as === "bytes" ? bytes : new TextDecoder().decode(bytes);
      return { ok: res.ok, status: res.status, finalUrl: current, headers: res.headers, body, truncated };
    }
    return fail(current, "too_many_redirects");
  } catch (e) {
    const name = (e as Error)?.name;
    return fail(current, signal.aborted || name === "TimeoutError" || name === "AbortError" ? "timeout" : "network");
  }
}
