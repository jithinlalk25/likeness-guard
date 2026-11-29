// Evidence helpers for the Clerk and the Watcher. Text and headers only: image bytes are never
// stored (the Watcher may hash an image URL's bytes in memory to see if the content was replaced).
//  - canonicalJson + sha256Hex: every evidence row is hashed over its canonical JSON.
//  - probe(): HEAD, then a capped GET, through safeFetch (public hosts only).
//  - rdapLookup(): registrar, dates and abuse contact through the rdap.org bootstrap.
//  - youtubeLookup(): video status through the YouTube Data API (videos.list, 1 quota unit per call).
//  - judgeLive(): pure liveness verdict (HTTP status, soft-404 text, content hash change).
import { extractPage } from "./html.ts";
import { safeFetch, USER_AGENT } from "./safe_fetch.ts";
import { type ApiRequest, callApi } from "./sources/fixtures.ts";
import { arr, obj, str } from "./sources/types.ts";

// ------------------------------------------------------------------ hashing

/** JSON with object keys sorted at every level and no whitespace (stable input for hashing). */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v ?? null);
  if (v instanceof Date) return JSON.stringify(v.toISOString());
  if (Array.isArray(v)) return `[${v.map((x) => canonicalJson(x === undefined ? null : x)).join(",")}]`;
  const o = v as Record<string, unknown>;
  const keys = Object.keys(o).filter((k) => o[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const hash = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** item.pdq arrives as 256 characters of 0/1; notices show it as 64 hex digits. */
export function pdqBitsToHex(bits: string | null): string | null {
  if (!bits || !/^[01]{256}$/.test(bits)) return null;
  let out = "";
  for (let i = 0; i < 256; i += 4) out += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return out;
}

/** Manifest hash: SHA-256 over the ordered evidence hashes, one per line, then the DB timestamp. */
export function manifestInput(evidenceHashes: string[], dbTime: string): string {
  return [...evidenceHashes, dbTime].join("\n");
}

/** RFC 7231 HTTP date ("Mon, 23 Nov 2026 10:00:00 GMT") to ISO, or null. */
export function httpDateToIso(s: string | null | undefined): string | null {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

// Second-level labels under country TLDs that are not registrable on their own (example.co.in).
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "ac", "edu", "nic", "res", "gen", "firm", "ind"]);

/** The registered domain for RDAP (m.blog.example.co.in -> example.co.in). Naive but enough here. */
export function registrableDomain(host: string): string {
  const parts = host.toLowerCase().replace(/\.$/, "").split(".");
  if (parts.length <= 2) return parts.join(".");
  const tld = parts[parts.length - 1];
  const sld = parts[parts.length - 2];
  const n = tld.length === 2 && SECOND_LEVEL.has(sld) ? 3 : 2;
  return parts.slice(-n).join(".");
}

// ------------------------------------------------------------------ fetching

const KEEP_HEADERS = ["date", "server", "content-type", "content-length", "last-modified", "etag"];

export interface ProbeResult {
  requested_url: string;
  final_url: string;
  status: number; // 0 = blocked, DNS failure, network error or timeout
  method: "HEAD" | "GET";
  headers: Record<string, string | null>;
  captured_at: string;
  error: string | null;
  /** HTML pages only (GET): extracted title and text, capped. */
  page: { title: string | null; description: string | null; text: string } | null;
  /** SHA-256 of the body bytes read (GET), and whether the cap cut it short. */
  body_sha256: string | null;
  truncated: boolean;
}

export interface ProbeOptions {
  timeoutMs?: number;
  /** Read the body with GET: "html" = only HTML pages, "any" = also images (for hash checks), "none" = never. */
  body?: "html" | "any" | "none";
  maxBytes?: number;
}

const NEVER = /(?!)/;

/**
 * HEAD for status and headers, then a capped GET when the body is wanted or HEAD was refused.
 * Uses safeFetch (public hosts only, redirects checked hop by hop). Never throws.
 */
export async function probe(url: string, opts: ProbeOptions = {}): Promise<ProbeResult> {
  const { timeoutMs = 8_000, body = "html", maxBytes = 512_000 } = opts;
  const captured_at = new Date().toISOString();
  let r = await safeFetch(url, { method: "HEAD", timeoutMs });
  let method: "HEAD" | "GET" = "HEAD";
  const type = r.headers?.get("content-type") ?? "";
  const headRefused = r.headers != null && r.status >= 400;
  const wantBody = body === "any" ? r.status < 400 : body === "html" && /html/i.test(type);
  if (r.headers && (wantBody || headRefused)) {
    const onlyTypes = body === "any" ? undefined : body === "html" ? /html/i : NEVER;
    r = await safeFetch(url, { method: "GET", timeoutMs, maxBytes, as: "bytes", onlyTypes });
    method = "GET";
  }
  const headers = Object.fromEntries(KEEP_HEADERS.map((k) => [k, r.headers?.get(k) ?? null]));
  const bytes = r.ok && r.body instanceof Uint8Array ? r.body : null;
  let page: ProbeResult["page"] = null;
  if (bytes && /html/i.test(headers["content-type"] ?? "")) {
    const p = extractPage(new TextDecoder().decode(bytes), r.finalUrl);
    page = { title: p.title, description: p.description, text: p.text };
  }
  return {
    requested_url: url, final_url: r.finalUrl, status: r.status, method, headers, captured_at,
    error: r.error ?? null, page, body_sha256: bytes ? await sha256Hex(bytes) : null, truncated: r.truncated,
  };
}

/**
 * Does an HTTP status prove the content's state? 2xx/3xx show it, and 404/410/451 show it is gone.
 * 401, 403, 429, 5xx (blocks, rate limits, outages) and network failures (0) prove nothing.
 */
export function isCaptureStatus(status: number): boolean {
  return (status >= 200 && status < 400) || status === 404 || status === 410 || status === 451;
}

// ------------------------------------------------------------------ YouTube

/** Video id from a YouTube watch, short, live, embed or youtu.be URL. */
export function youtubeId(raw: string): string | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  let id: string | null = null;
  if (host === "youtu.be") id = u.pathname.split("/")[1] || null;
  else if (host === "youtube.com" || host === "youtube-nocookie.com") {
    id = u.pathname === "/watch" ? u.searchParams.get("v") : u.pathname.match(/^\/(shorts|live|embed)\/([^/?#]+)/)?.[2] ?? null;
  }
  return id && /^[\w-]{6,20}$/.test(id) ? id : null;
}

export interface YoutubeVideo {
  id: string;
  found: boolean; // false = not returned by the API: removed, private or never existed
  title: string | null;
  channel_title: string | null;
  channel_id: string | null;
  published_at: string | null;
  privacy_status: string | null; // public | unlisted | private
  upload_status: string | null;
}

export type YoutubeLookup =
  | { ok: true; fetched_at: string; videos: Map<string, YoutubeVideo> }
  | { ok: false; error: string };

export function youtubeStatusRequest(ids: string[]): ApiRequest {
  const u = new URL("https://www.googleapis.com/youtube/v3/videos");
  u.searchParams.set("part", "snippet,status");
  u.searchParams.set("id", ids.join(","));
  return { source: "youtube", method: "GET", url: u.toString(), key: { env: "YOUTUBE_API_KEY", param: "key" } };
}

/** Pure: one entry per requested id; ids the API did not return are `found: false`. */
export function parseYoutubeStatus(json: unknown, ids: string[]): Map<string, YoutubeVideo> {
  const out = new Map<string, YoutubeVideo>();
  for (const r of arr(obj(json).items)) {
    const o = obj(r);
    const id = str(o.id);
    if (!id) continue;
    const sn = obj(o.snippet);
    const st = obj(o.status);
    out.set(id, {
      id, found: true, title: str(sn.title), channel_title: str(sn.channelTitle), channel_id: str(sn.channelId),
      published_at: str(sn.publishedAt), privacy_status: str(st.privacyStatus), upload_status: str(st.uploadStatus),
    });
  }
  for (const id of ids) {
    if (!out.has(id)) {
      out.set(id, {
        id, found: false, title: null, channel_title: null, channel_id: null, published_at: null,
        privacy_status: null, upload_status: null,
      });
    }
  }
  return out;
}

/** videos.list for up to 50 ids in one call (1 quota unit). Never throws. */
export async function youtubeLookup(ids: string[]): Promise<YoutubeLookup> {
  const unique = [...new Set(ids)].slice(0, 50);
  if (!unique.length) return { ok: true, fetched_at: new Date().toISOString(), videos: new Map() };
  try {
    const json = await callApi(youtubeStatusRequest(unique));
    return { ok: true, fetched_at: new Date().toISOString(), videos: parseYoutubeStatus(json, unique) };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message.slice(0, 40) : "error" };
  }
}

/** Liveness from the API: present and public or unlisted = live; missing or private = down. */
export function youtubeLive(v: YoutubeVideo): LiveVerdict {
  if (!v.found) return { state: "down", reason: "youtube_not_found" };
  if (v.privacy_status === "private") return { state: "down", reason: "youtube_private" };
  if (v.upload_status && !["processed", "uploaded"].includes(v.upload_status)) {
    return { state: "down", reason: `youtube_${v.upload_status}` };
  }
  return { state: "live", reason: `youtube_${v.privacy_status ?? "found"}` };
}

// ------------------------------------------------------------------ RDAP

export interface RdapResult {
  domain: string;
  source: string;
  registrar: string | null;
  registered: string | null;
  expires: string | null;
  last_changed: string | null;
  abuse_email: string | null;
  abuse_phone: string | null;
  status: string[];
  error: string | null;
}

type Vcard = [string, Record<string, unknown>, string, unknown][];
interface RdapEntity {
  roles?: string[];
  vcardArray?: [string, Vcard];
  entities?: RdapEntity[];
}

function vcardValue(e: RdapEntity | undefined, field: string): string | null {
  const v = e?.vcardArray?.[1]?.find((x) => x[0] === field)?.[3];
  if (typeof v !== "string") return null;
  return v.replace(/^mailto:|^tel:/i, "").trim() || null;
}

function findRole(entities: RdapEntity[] | undefined, role: string): RdapEntity | undefined {
  for (const e of entities ?? []) {
    if (e.roles?.includes(role)) return e;
    const inner = findRole(e.entities, role);
    if (inner) return inner;
  }
  return undefined;
}

/** Pure: pulls registrar, dates and abuse contact out of an RDAP domain response. */
export function parseRdap(domain: string, source: string, j: Record<string, unknown>): RdapResult {
  const events = (j.events as { eventAction?: string; eventDate?: string }[] | undefined) ?? [];
  const ev = (a: string) => events.find((e) => e.eventAction === a)?.eventDate ?? null;
  const entities = j.entities as RdapEntity[] | undefined;
  const registrar = findRole(entities, "registrar");
  const abuse = findRole(registrar?.entities, "abuse") ?? findRole(entities, "abuse");
  return {
    domain, source,
    registrar: vcardValue(registrar, "fn"),
    registered: ev("registration"),
    expires: ev("expiration"),
    last_changed: ev("last changed"),
    abuse_email: vcardValue(abuse, "email")?.toLowerCase() ?? null,
    abuse_phone: vcardValue(abuse, "tel"),
    status: Array.isArray(j.status) ? (j.status as string[]).slice(0, 10) : [],
    error: null,
  };
}

/** RDAP lookup through the rdap.org bootstrap (it redirects to the registry's server). */
export async function rdapLookup(host: string, timeoutMs = 6_000): Promise<RdapResult> {
  const domain = registrableDomain(host);
  const source = `https://rdap.org/domain/${domain}`;
  const empty: RdapResult = {
    domain, source, registrar: null, registered: null, expires: null, last_changed: null,
    abuse_email: null, abuse_phone: null, status: [], error: null,
  };
  try {
    const res = await fetch(source, {
      signal: AbortSignal.timeout(timeoutMs),
      headers: { accept: "application/rdap+json, application/json", "user-agent": USER_AGENT },
    });
    if (!res.ok) {
      await res.body?.cancel();
      return { ...empty, error: `http_${res.status}` };
    }
    return parseRdap(domain, source, await res.json());
  } catch (e) {
    return { ...empty, error: e instanceof DOMException && e.name === "TimeoutError" ? "timeout" : "network" };
  }
}

// ------------------------------------------------------------------ liveness

// Text that platforms show on a 200 page when the content is gone ("soft 404").
const GONE = [
  "page not found", "page isn't available", "page is not available", "page isn’t available",
  "this content isn't available", "this content isn’t available", "content not available",
  "content is no longer available", "video unavailable", "this video isn't available",
  "this video has been removed", "video has been removed", "account suspended", "account has been suspended",
  "this account doesn't exist", "this account doesn’t exist", "user not found", "post not found",
  "404 not found", "error 404", "no longer available", "has been removed for violating",
];

export function looksGone(page: { title: string | null; text: string } | null): boolean {
  if (!page) return false;
  const s = `${page.title ?? ""} ${page.text.slice(0, 3000)}`.toLowerCase();
  return GONE.some((g) => s.includes(g));
}

export interface LiveVerdict {
  state: "live" | "down" | "unknown";
  reason: string;
}

/**
 * Pure liveness verdict for one probe. 404/410/451 and soft-404 pages are down; an image whose
 * bytes no longer match the Verifier's SHA-256 was replaced (down). Login walls, blocks (401/403/429),
 * server errors and network failures are unknown: the state is left as it was.
 */
export function judgeLive(p: ProbeResult, knownSha256: string | null): LiveVerdict {
  if (p.status === 0) return { state: "unknown", reason: p.error ?? "network" };
  if ([404, 410, 451].includes(p.status)) return { state: "down", reason: `http_${p.status}` };
  if (p.status >= 400) return { state: "unknown", reason: `http_${p.status}` };
  if (p.status >= 300) return { state: "unknown", reason: "redirect" };
  if (/\/(accounts\/)?log[_-]?in\b|\/signin\b|\/challenge\b/i.test(new URL(p.final_url).pathname)) {
    return { state: "unknown", reason: "login_wall" };
  }
  if (looksGone(p.page)) return { state: "down", reason: "soft_404" };
  const isImage = /^image\//i.test(p.headers["content-type"] ?? "");
  if (isImage && knownSha256 && p.body_sha256 && !p.truncated && p.body_sha256 !== knownSha256.toLowerCase()) {
    return { state: "down", reason: "content_changed" };
  }
  return { state: "live", reason: `http_${p.status}` };
}
