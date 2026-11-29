// urlscan.io Search API (free account, URLSCAN_API_KEY): pages other people already scanned, which
// finds cloaked, short-lived scam pre-landers Google never indexes. SEARCH ONLY: this client never
// submits scans (public scans would publish URLs) and never fetches screenshots or result DOMs.
// Free terms: personal, non-commercial use (fits the hackathon prototype only).
import { SourceError } from "./fixtures.ts";
import { callOpen, type ExtraCandidate, httpUrl, keyAvailable, type OpenRequest } from "./open_api.ts";
import { arr, obj, str } from "./types.ts";

const API = "https://urlscan.io/api/v1/search/";
const KEY = { env: "URLSCAN_API_KEY", header: "API-Key" };

export const urlscanEnabled = () => keyAvailable({ key: KEY });

const phrase = (s: string) => `"${s.replace(/["\\]/g, " ").trim()}"`;

/** Pages whose title names her, scanned in the last day (or `days`). */
export function urlscanTitleQuery(variant: string, days = 1): string {
  return `page.title:${phrase(variant)} AND date:>now-${Math.max(1, Math.floor(days))}d`;
}

/** Pivot: other scans on a domain already tied to a case. */
export function urlscanDomainQuery(domain: string): string {
  if (!/^[a-z0-9.-]{3,253}$/i.test(domain)) throw new SourceError("bad_domain");
  return `page.domain:${domain.toLowerCase()}`;
}

/** Pivot: scans that loaded a known kit resource. */
export function urlscanHashQuery(sha256: string): string {
  if (!/^[a-f0-9]{64}$/i.test(sha256)) throw new SourceError("bad_hash");
  return `hash:${sha256.toLowerCase()}`;
}

/** `q`: a urlscan query (see the builders above); `searchAfter`: the previous result's `next`. */
export function urlscanRequest(q: string, searchAfter?: string | null): OpenRequest {
  const u = new URL(API);
  u.searchParams.set("q", q);
  u.searchParams.set("size", "100");
  if (searchAfter) u.searchParams.set("search_after", searchAfter);
  return { source: "urlscan", method: "GET", url: u.toString(), key: KEY, timeoutMs: 20_000, retries: 1 };
}

export function parseUrlscan(json: unknown): ExtraCandidate[] {
  const seen = new Set<string>();
  return arr(obj(json).results).flatMap((r) => {
    const o = obj(r);
    const page = obj(o.page);
    const task = obj(o.task);
    const finalUrl = httpUrl(page.url);
    const submitted = httpUrl(task.url);
    const url = finalUrl ?? submitted;
    if (!url || seen.has(url)) return [];
    seen.add(url);
    const redirected = submitted && finalUrl && new URL(submitted).hostname !== new URL(finalUrl).hostname;
    const time = str(task.time);
    return [{
      url,
      page_url: submitted,
      image_url: null,
      title: str(page.title),
      snippet: [str(page.domain), str(page.ip), str(page.asn), str(page.country), redirected ? "redirected off-domain" : null]
        .filter(Boolean).join(" · ") || null,
      source: "urlscan" as const,
      published_at: time && !isNaN(Date.parse(time)) ? new Date(time).toISOString() : null,
      ...(redirected ? { tags: ["redirected"] } : {}),
    }];
  });
}

/** The `search_after` value for the next page, from the last result's sort key. */
export function urlscanNext(json: unknown): string | null {
  const o = obj(json);
  if (o.has_more !== true) return null;
  const results = arr(o.results);
  const sort = arr(obj(results[results.length - 1]).sort);
  return sort.length ? sort.map(String).join(",") : null;
}

export interface UrlscanResult {
  candidates: ExtraCandidate[];
  next: string | null;
}

/** One search call (counts against the 1,000 searches/day free quota). */
export async function urlscanSearch(q: string, searchAfter?: string | null): Promise<UrlscanResult> {
  const json = await callOpen(urlscanRequest(q, searchAfter));
  return { candidates: parseUrlscan(json), next: urlscanNext(json) };
}
