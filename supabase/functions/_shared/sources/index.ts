// One entry point for the Scout: the registry of search sources and how to run one query on each.
import { brightdataLensRequest, brightdataLensSearch, brightdataSearch, brightdataSearchRequest } from "./brightdata.ts";
import { exaRequest, exaSearch } from "./exa.ts";
import { type ApiRequest, getMode, hasFixture, SourceError } from "./fixtures.ts";
import { type SerpApiSource, serpapiRequest, serpapiSearch } from "./serpapi.ts";
import { resolveGoogleGoto, type SerperKind, serperRequest, serperSearch } from "./serper.ts";
import type { Candidate, SearchOpts, SearchResult, SourceName } from "./types.ts";
import { channelByHandleRequest, handlePermutations, youtubeHandleProbe, youtubeSearch, youtubeSearchRequest } from "./youtube.ts";
import { isGoogleGoto } from "../url.ts";
import { getSql } from "../db.ts";
import { getNameVariants } from "../redact.ts";
import { dailymotionRequest, dailymotionSearch } from "./dailymotion.ts";
import { fishAudioList, fishAudioRequest } from "./fishaudio.ts";
import { gdeltQuery, gdeltRequest, gdeltSearch } from "./gdelt.ts";
import { hfFullTextSearch, hfRepoRequest, hfRepoSearch, hfSlugs } from "./huggingface.ts";
import { type ExtraCandidate, hasOpenFixture, type OpenRequest } from "./open_api.ts";
import { FACT_CHECK_FEEDS, feedRequest, googleAlertFeeds, pollFeed } from "./rss.ts";
import { urlscanRequest, urlscanSearch, urlscanTitleQuery } from "./urlscan.ts";
import { visionRequest, visionWebDetection } from "./vision.ts";
import { wordpressRequest, wordpressSearch } from "./wordpress.ts";

export type { Candidate, SearchOpts, SearchResult, SourceName } from "./types.ts";

/** How a source turns a query row into calls. */
export interface SourceDef {
  label: string;
  /** name: template with {name}; photo: a reference photo URL; raw: the template as is. */
  input: "name" | "photo" | "raw";
  perRun: number; // query rows per run
  /** Budget units one search spends (one per API call); spent before calling. */
  cost: (q: string, opts: SearchOpts) => number;
  /** Each round through the name variants uses the next slot (deeper pages, then recent only). */
  slots?: SearchOpts[];
  search: (q: string, opts: SearchOpts) => Promise<SearchResult>;
  /** The first request a search makes, so replay can check for a recording. */
  first?: (q: string, opts: SearchOpts) => ApiRequest;
  /** Replay check for sources on the open_api helper. */
  recorded?: (q: string, opts: SearchOpts) => Promise<boolean>;
  /** Follow a next-page token only when a page brought at least this many new items. */
  followMinNew?: number;
}

const one = () => 1;
const wrap = (f: (q: string, o: SearchOpts) => Promise<Candidate[]>) => async (q: string, o: SearchOpts) => ({ candidates: await f(q, o) });
const serper = (kind: SerperKind, label: string, cost: number, slots: SearchOpts[]): SourceDef => ({
  label, input: "name", perRun: 1, cost: () => cost, slots,
  search: wrap((q, o) => serperSearch(kind, q, o)),
  first: (q, o) => serperRequest(kind, q, o),
});
const serpapi = (source: SerpApiSource, label: string, input: "name" | "photo", slots?: SearchOpts[]): SourceDef => ({
  label, input, perRun: 1, cost: one, slots,
  search: wrap((q, o) => serpapiSearch(source, q, o)),
  first: (q, o) => serpapiRequest(source, q, o),
});

export const SOURCES: Partial<Record<SourceName, SourceDef>> = {
  // Serper: 1 credit per web/video/news page (Google gives ~10 per page whatever `num` says);
  // 2 credits for 100 images (quotes dropped: free accounts reject quoted queries with num > 10).
  serper_web: serper("serper_web", "Google web", 1, [{}, { page: 2 }, { page: 3 }, { recent: true }]),
  serper_images: serper("serper_images", "Google Images", 2, [{}, { recent: true }]),
  serper_videos: serper("serper_videos", "Google Videos", 1, [{}, { page: 2 }, { recent: true }]),
  serper_news: serper("serper_news", "Google News", 1, [{ recent: true, hl: "en" }, { recent: true, hl: "hi" }]),
  youtube: {
    label: "YouTube", input: "name", perRun: 1, cost: one, slots: [{}, { recent: true }],
    search: youtubeSearch, first: youtubeSearchRequest,
  },
  youtube_handles: {
    label: "YouTube handle probes", input: "name", perRun: 1,
    cost: (q) => handlePermutations(q).length,
    search: (q) => youtubeHandleProbe(q),
    first: (q) => channelByHandleRequest(handlePermutations(q)[0] ?? "x"),
  },
  lens: serpapi("lens", "Google Lens", "photo"),
  brightdata_lens: {
    label: "Google Lens (Bright Data)", input: "photo", perRun: 40, cost: one, // every photo × 2 tabs, daily
    search: wrap(brightdataLensSearch), first: brightdataLensRequest,
  },
  brightdata_shorts: { // Reels, TikTok and Shorts in one tab; 1 credit per call
    label: "Google Short videos (Bright Data)", input: "name", perRun: 1, cost: one, slots: [{ recent: true }, {}],
    search: wrap((q, o) => brightdataSearch("brightdata_shorts", q, o)),
    first: (q, o) => brightdataSearchRequest("brightdata_shorts", q, o),
  },
  brightdata_bing: { // a second index, plus the search ads on the page; 1 credit per call
    label: "Bing web (Bright Data)", input: "name", perRun: 1, cost: one, slots: [{}, { page: 2 }],
    search: wrap((q, o) => brightdataSearch("brightdata_bing", q, o)),
    first: (q, o) => brightdataSearchRequest("brightdata_bing", q, o),
  },
  exa: { label: "Exa", input: "name", perRun: 1, cost: one, slots: [{}, { recent: true }], search: wrap(exaSearch), first: exaRequest },
  bing_images: serpapi("bing_images", "Bing Images", "name"),
  bing_videos: serpapi("bing_videos", "Bing Videos", "name"),
  google_short_videos: serpapi("google_short_videos", "Google Short videos", "name", [{ recent: true }, {}]),
  bing_reverse_image: serpapi("bing_reverse_image", "Bing reverse image", "photo"),
  google_play: serpapi("google_play", "Google Play", "name"),
  ads_transparency: serpapi("ads_transparency", "Google Ads Transparency", "name"),
};

// ---------------------------------------------------------------- keyless and feed sources (open_api.ts)

const asCands = (cs: ExtraCandidate[]): Candidate[] => cs.map(({ published_at: _p, ...c }) => c as Candidate);
const openRecorded = (f: (q: string, o: SearchOpts) => OpenRequest | null) => (q: string, o: SearchOpts) => {
  const req = f(q, o);
  return req ? hasOpenFixture(req) : Promise.resolve(false);
};
const sinceDate = (o: SearchOpts) => (o.since ? new Date(o.since) : undefined);
const gdeltText = (o: SearchOpts) => gdeltQuery(getNameVariants(), o.country ? { country: o.country } : {});
const feedsFor = (o: SearchOpts) => (o.feeds === "factcheck" ? FACT_CHECK_FEEDS : googleAlertFeeds());
const HF_TYPES = ["models", "spaces"] as const;
const slugsOf = (q: string) => { // hfSlugs throws for non-Latin names; templates pin opts.script = Latin
  try {
    return hfSlugs(q);
  } catch {
    return [];
  }
};
async function referencePhotos(): Promise<string[]> {
  const rows = await getSql()<{ source_url: string }[]>`select source_url from public.reference_face`;
  return rows.map((r) => r.source_url);
}

Object.assign(SOURCES, {
  dailymotion: { // keyless, 100 newest per call; terms are OR-ed, so the name match downstream filters
    label: "Dailymotion", input: "name", perRun: 1, cost: one, slots: [{ recent: true }, {}],
    search: async (q, o) => ({ candidates: asCands((await dailymotionSearch(q, { createdAfter: sinceDate(o) })).candidates) }),
    recorded: openRecorded((q, o) => dailymotionRequest(q, { createdAfter: sinceDate(o) })),
  },
  gdelt: { // keyless news index; builds its own query from all Latin variants (template is just "{name}")
    label: "GDELT news", input: "raw", perRun: 1, cost: one,
    search: async (_q, o) => ({ candidates: asCands(await gdeltSearch(gdeltText(o), { timespan: "24h" })) }),
    recorded: openRecorded((_q, o) => gdeltRequest(gdeltText(o), { timespan: "24h" })),
  },
  rss: { // one GET per feed: Google Alerts feeds (secret list) or fact-checker feeds (must name her)
    label: "Google Alerts", input: "raw", perRun: 2, cost: (_q, o) => feedsFor(o).length,
    search: async (_q, o) => {
      const out: Candidate[] = [];
      const opts = o.feeds === "factcheck" ? { requireName: true, tags: ["news_lead"] } : {};
      for (const f of feedsFor(o)) out.push(...asCands(await pollFeed(f, { ...opts, since: sinceDate(o) })));
      return { candidates: out };
    },
    recorded: openRecorded((_q, o) => (feedsFor(o)[0] ? feedRequest(feedsFor(o)[0]) : null)),
  },
  huggingface: { // likeness models / voice models: repo-id search per slug + full-text card search
    label: "Hugging Face", input: "name", perRun: 1,
    cost: (q) => slugsOf(q).length * HF_TYPES.length + 2,
    search: async (q) => {
      const out: Candidate[] = [];
      for (const slug of slugsOf(q)) for (const t of HF_TYPES) out.push(...asCands(await hfRepoSearch(slug, t)));
      out.push(...asCands(await hfFullTextSearch(`"${q}"`, "model")), ...asCands(await hfFullTextSearch(`"${q}"`, "space")));
      return { candidates: out };
    },
    recorded: openRecorded((q) => (slugsOf(q)[0] ? hfRepoRequest(slugsOf(q)[0], "models") : null)),
  },
  wordpress: {
    label: "WordPress.com", input: "name", perRun: 1, cost: one, followMinNew: 10,
    search: async (q, o) => {
      const r = await wordpressSearch(q, o.pageToken ?? null);
      return { candidates: asCands(r.candidates), next: r.next };
    },
    recorded: openRecorded((q, o) => wordpressRequest(q, o.pageToken ?? null)),
  },
  urlscan: { // search only, never submits scans; needs URLSCAN_API_KEY
    label: "urlscan.io", input: "name", perRun: 1, cost: one,
    search: async (q) => ({ candidates: asCands((await urlscanSearch(urlscanTitleQuery(q, 1))).candidates) }),
    recorded: openRecorded((q) => urlscanRequest(urlscanTitleQuery(q, 1))),
  },
  fishaudio: { // voice-clone models by title; needs FISH_AUDIO_API_KEY
    label: "Fish Audio", input: "name", perRun: 1, cost: one,
    search: async (q, o) => ({ candidates: asCands((await fishAudioList(o.language ? { language: o.language } : { title: q })).candidates) }),
    recorded: openRecorded((q, o) => fishAudioRequest(o.language ? { language: o.language } : { title: q })),
  },
  vision: { // Web Detection on Subject A's own reference photos only; needs GOOGLE_CLOUD_VISION_API_KEY
    label: "Cloud Vision", input: "photo", perRun: 10, cost: one,
    search: async (q) => ({ candidates: asCands(await visionWebDetection(q, await referencePhotos())) }),
    recorded: openRecorded((q) => visionRequest(q, [q])),
  },
} satisfies Partial<Record<SourceName, SourceDef>>);

export const SOURCE_LABEL = (s: SourceName): string => SOURCES[s]?.label ?? s;

/** Runs one search; resolves Google /goto links (header only) and drops what can't be resolved. */
export async function searchSource(source: SourceName, q: string, opts: SearchOpts = {}): Promise<SearchResult> {
  const def = SOURCES[source];
  if (!def) throw new SourceError("not_wired");
  const r = await def.search(q, opts);
  if (!r.candidates.some((c) => isGoogleGoto(c.url))) return r;
  const live = getMode() === "live" || getMode() === "record";
  const out = await Promise.all(r.candidates.map(async (c) => {
    if (!isGoogleGoto(c.url)) return c;
    const target = live ? await resolveGoogleGoto(c.url) : null;
    return target ? { ...c, url: target, page_url: target } : null;
  }));
  return { ...r, candidates: out.filter((c): c is Candidate => c !== null) };
}

/** True when replay has a recording for this search. */
export function hasRecording(source: SourceName, q: string, opts: SearchOpts = {}): Promise<boolean> {
  const def = SOURCES[source];
  if (def?.recorded) return def.recorded(q, opts);
  return def?.first ? hasFixture(def.first(q, opts)) : Promise.resolve(false);
}

export interface QueryRow {
  id: string;
  template: string; // contains {name}; a reference photo URL for photo sources
  runs: number;
  last_run_at?: Date | null;
  opts?: Record<string, unknown> | null; // per-template options (lang, script, kind, duration, hl, tab)
}

const SCRIPTS = new Set(["Latin", "Devanagari", "Tamil", "Telugu", "Malayalam", "Kannada", "Bengali", "Gurmukhi", "Gujarati", "Oriya"]);
const inScript = (v: string, script: string) => new RegExp(`^[\\p{Script=${script}}\\p{M}\\s\\p{P}]+$`, "u").test(v);

/** Variants used in search queries: Latin and Devanagari by default (all variants still count for redaction).
 *  A template with opts.script uses that script's variant, falling back to Latin when there is none. */
export function searchVariants(variants: string[], script?: string): string[] {
  if (script && SCRIPTS.has(script)) {
    const own = variants.filter((v) => inScript(v, script));
    if (own.length) return own;
    return variants.filter((v) => inScript(v, "Latin"));
  }
  return variants.filter((v) => inScript(v, "Latin") || inScript(v, "Devanagari"));
}

/** Expands {name} with one variant and picks the slot, rotating by the query's run count. */
export function expandQuery(source: SourceName, q: QueryRow, allVariants: string[]): { text: string; opts: SearchOpts } {
  const def = SOURCES[source];
  const { script, ...rowOpts } = (q.opts ?? {}) as SearchOpts & { script?: string };
  if (!def || def.input !== "name") return { text: q.template, opts: rowOpts };
  const variants = searchVariants(allVariants, script);
  if (variants.length === 0) throw new SourceError("no_name_variants");
  const text = q.template.replaceAll("{name}", variants[q.runs % variants.length]);
  const slots = def.slots ?? [{}];
  const opts: SearchOpts = { ...slots[Math.floor(q.runs / variants.length) % slots.length], ...rowOpts };
  if (opts.recent && q.last_run_at) opts.since = new Date(q.last_run_at.getTime() - 3600_000).toISOString();
  return { text, opts };
}
