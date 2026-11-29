// GDELT DOC 2.0 article search (keyless): world press including machine-translated regional
// coverage, up to 250 articles per call. Results are news leads (articles about abuse), not targets.
// GDELT allows one request per 5 s per client; calls in one isolate are spaced 6 s apart.
import { SourceError } from "./fixtures.ts";
import { callOpen, type ExtraCandidate, httpUrl, type OpenRequest } from "./open_api.ts";
import { arr, obj, str } from "./types.ts";

const DOC_API = "https://api.gdeltproject.org/api/v2/doc/doc";
const CONTEXT_API = "https://api.gdeltproject.org/api/v2/context/context";
export const GDELT_MIN_GAP_MS = 6_000;

/** Neutral concern words: news about misuse of her likeness. */
export const GDELT_TERMS = ["deepfake", "morphed", "fake", '"AI generated"', "impersonation", "scam"];

/** Builds `("v1" OR "v2") (deepfake OR ...) sourcecountry:IN` from the name variants.
 *  GDELT matches English text (it translates regional press), so only Latin-script variants are used. */
export function gdeltQuery(variants: string[], opts: { country?: string; terms?: string[] } = {}): string {
  const latin = [...new Set(variants.filter((v) => /^[\x20-\x7e]+$/.test(v)).map((v) => v.replaceAll('"', "").trim()))]
    .filter((v) => v.length >= 3);
  if (latin.length === 0) throw new SourceError("no_name_variants");
  const names = latin.map((v) => (v.includes(" ") ? `"${v}"` : v));
  const terms = opts.terms ?? GDELT_TERMS;
  // GDELT rejects parentheses around a single term.
  const group = (xs: string[]) => (xs.length > 1 ? `(${xs.join(" OR ")})` : xs[0]);
  const parts = [group(names)];
  if (terms.length) parts.push(group(terms));
  if (opts.country) parts.push(`sourcecountry:${opts.country}`);
  return parts.join(" ");
}

export interface GdeltOpts {
  timespan?: string; // look-back window, e.g. "24h", "3d", "1w" (default 24h; Context API max 72h)
}

const timespan = (opts: GdeltOpts, def = "24h") => (opts.timespan && /^\d{1,3}[hdw]$/.test(opts.timespan) ? opts.timespan : def);

/** `q`: an expanded GDELT boolean query (see gdeltQuery). */
export function gdeltRequest(q: string, opts: GdeltOpts = {}): OpenRequest {
  const u = new URL(DOC_API);
  u.searchParams.set("query", q);
  u.searchParams.set("mode", "artlist");
  u.searchParams.set("format", "json");
  u.searchParams.set("maxrecords", "250");
  u.searchParams.set("timespan", timespan(opts));
  u.searchParams.set("sort", "datedesc");
  // Text, because GDELT answers query errors with a plain-text 200.
  return { source: "gdelt", method: "GET", url: u.toString(), format: "text", timeoutMs: 20_000, retry429: { tries: 1, waitMs: 10_000 } };
}

/** Context 2.0: the matching sentence of each article (used as the snippet). Max timespan 72 h. */
export function gdeltContextRequest(q: string, opts: GdeltOpts = {}): OpenRequest {
  const u = new URL(CONTEXT_API);
  u.searchParams.set("query", q);
  u.searchParams.set("mode", "artlist");
  u.searchParams.set("format", "json");
  u.searchParams.set("maxrecords", "200");
  u.searchParams.set("timespan", timespan(opts));
  u.searchParams.set("searchtype", "sentence");
  return { source: "gdelt", method: "GET", url: u.toString(), format: "text", timeoutMs: 20_000, retry429: { tries: 1, waitMs: 10_000 } };
}

/** GDELT returns `{}` for no results and plain text for query errors (never logged: it echoes the query). */
export function parseGdeltBody(body: unknown): unknown {
  if (typeof body !== "string") return body;
  const t = body.trim();
  if (!t) return {};
  try {
    return JSON.parse(t);
  } catch {
    throw new SourceError("gdelt_query_error");
  }
}

/** "20261124T101500Z" → ISO. */
export function gdeltDate(s: string | null): string | null {
  const m = s?.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/);
  return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
}

export function parseGdelt(json: unknown, sentences: Map<string, string> = new Map()): ExtraCandidate[] {
  const seen = new Set<string>();
  return arr(obj(json).articles).flatMap((r) => {
    const o = obj(r);
    const url = httpUrl(o.url);
    if (!url || seen.has(url)) return [];
    seen.add(url);
    return [{
      url,
      page_url: url,
      image_url: null, // socialimage is ignored on purpose
      title: str(o.title),
      snippet: sentences.get(url) ?? null,
      source: "gdelt" as const,
      published_at: gdeltDate(str(o.seendate)),
      tags: ["news_lead"],
    }];
  });
}

export function parseGdeltContext(json: unknown): Map<string, string> {
  const m = new Map<string, string>();
  for (const r of arr(obj(json).articles)) {
    const o = obj(r);
    const url = httpUrl(o.url);
    const s = str(o.sentence) ?? str(o.context);
    if (url && s && !m.has(url)) m.set(url, s.slice(0, 500));
  }
  return m;
}

let lastCall = 0;
async function paced<T>(fn: () => Promise<T>): Promise<T> {
  const wait = lastCall + GDELT_MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  try {
    return await fn();
  } finally {
    lastCall = Date.now();
  }
}

/** One DOC call (no paging: up to 250 articles). With `withContext`, a second paced Context call fills
 *  snippets, so it costs 2 calls; the scan uses the 1-call form. */
export async function gdeltSearch(q: string, opts: GdeltOpts = {}, withContext = false): Promise<ExtraCandidate[]> {
  const doc = parseGdeltBody(await paced(() => callOpen(gdeltRequest(q, opts))));
  let sentences = new Map<string, string>();
  if (withContext) {
    try {
      sentences = parseGdeltContext(parseGdeltBody(await paced(() => callOpen(gdeltContextRequest(q, opts)))));
    } catch {
      // snippets are optional
    }
  }
  return parseGdelt(doc, sentences);
}

/** Test hook: forget the pacing clock. */
export function resetGdeltPacing() {
  lastCall = 0;
}
