// YouTube Data API: search.list (its own 100/day bucket) + videos.list (1 unit) for full titles,
// descriptions and channel ids. The thumbnail is the image; the watch page is the page.
// Depth modes: relevanceLanguage + native-script queries, short videos, channel search, and
// channels.list forHandle probes for handle-squatting (1 unit each, from the 10,000-unit pool).
import { type ApiRequest, callApi } from "./fixtures.ts";
import { arr, type Candidate, obj, type SearchOpts, type SearchResult, str } from "./types.ts";

const API = "https://www.googleapis.com/youtube/v3";
const KEY = { env: "YOUTUBE_API_KEY", header: "x-goog-api-key" }; // header, never in the URL

export function youtubeSearchRequest(q: string, opts: SearchOpts = {}): ApiRequest {
  const u = new URL(`${API}/search`);
  u.searchParams.set("part", "snippet");
  u.searchParams.set("type", opts.kind ?? "video");
  u.searchParams.set("maxResults", "50"); // same 100-unit cost as 25
  u.searchParams.set("regionCode", "IN");
  u.searchParams.set("safeSearch", "none"); // the default ("moderate") hides age-restricted videos
  u.searchParams.set("order", opts.recent && opts.kind !== "channel" ? "date" : "relevance");
  u.searchParams.set("q", q);
  if (opts.lang) u.searchParams.set("relevanceLanguage", opts.lang);
  if (opts.duration && opts.kind !== "channel") u.searchParams.set("videoDuration", opts.duration);
  if (opts.recent && opts.since) u.searchParams.set("publishedAfter", new Date(opts.since).toISOString());
  if (opts.pageToken) u.searchParams.set("pageToken", opts.pageToken);
  return { source: "youtube", method: "GET", url: u.toString(), key: KEY };
}

export function youtubeVideosRequest(ids: string[]): ApiRequest {
  const u = new URL(`${API}/videos`);
  u.searchParams.set("part", "snippet");
  u.searchParams.set("id", ids.join(","));
  return { source: "youtube", method: "GET", url: u.toString(), key: KEY };
}

export function parseSearchIds(json: unknown): string[] {
  const ids = arr(obj(json).items).map((r) => str(obj(obj(r).id).videoId));
  return [...new Set(ids.filter((id): id is string => !!id && /^[\w-]{6,20}$/.test(id)))];
}

export function parseVideos(json: unknown): Candidate[] {
  return arr(obj(json).items).flatMap((r) => {
    const o = obj(r);
    const id = str(o.id);
    if (!id) return [];
    const s = obj(o.snippet);
    const channel = str(s.channelTitle);
    const desc = str(s.description)?.slice(0, 500) ?? null;
    const page = `https://www.youtube.com/watch?v=${id}`;
    return [{
      url: page,
      page_url: page,
      image_url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
      title: str(s.title),
      snippet: [channel, desc].filter(Boolean).join(" · ") || null,
      source: "youtube" as const,
      handle_norm: str(s.channelId)?.toLowerCase() ?? null,
    }];
  });
}

/** Channel results of a type=channel search (filtered by kind: a non-default order can mix types). */
export function parseChannelSearch(json: unknown, source: "youtube" | "youtube_handles" = "youtube"): Candidate[] {
  return arr(obj(json).items).flatMap((r) => {
    const o = obj(r);
    const id = obj(o.id);
    const channelId = id.kind === "youtube#channel" ? str(id.channelId) : null;
    if (!channelId) return [];
    const s = obj(o.snippet);
    const page = `https://www.youtube.com/channel/${channelId}`;
    return [{
      url: page,
      page_url: page,
      image_url: str(obj(obj(s.thumbnails).high).url),
      title: str(s.title) ?? str(s.channelTitle),
      snippet: str(s.description)?.slice(0, 300) ?? null,
      source,
      handle_norm: channelId.toLowerCase(),
    }];
  });
}

export async function youtubeSearch(q: string, opts: SearchOpts = {}): Promise<SearchResult> {
  const json = await callApi(youtubeSearchRequest(q, opts));
  if (opts.kind === "channel") return { candidates: parseChannelSearch(json), next: str(obj(json).nextPageToken) };
  const ids = parseSearchIds(json);
  const next = str(obj(json).nextPageToken);
  if (ids.length === 0) return { candidates: [], next };
  return { candidates: parseVideos(await callApi(youtubeVideosRequest(ids))), next };
}

// ---------------------------------------------------------------- handle-squat probes

const SUFFIXES = ["official", "fc", "fans", "fanclub", "fanpage", "ai", "hot", "updates", "edits", "tv", "world",
  "army", "page", "videos", "hd", "clips", "status", "news", "1", "007"];
const PREFIXES = ["real", "the", "iam", "its", "official"];

/** Plausible squatted handles for a Latin-script name: joined / dotted / underscored, with common
 *  prefixes and suffixes (about 80). Lower-case, without "@". */
export function handlePermutations(name: string): string[] {
  const parts = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter(Boolean);
  if (parts.length === 0) return [];
  const bases = [...new Set([parts.join(""), parts.join("."), parts.join("_")])];
  const out = new Set<string>();
  for (const b of bases) {
    out.add(b);
    for (const s of SUFFIXES) out.add(`${b}${b.includes(".") ? "." : b.includes("_") ? "_" : ""}${s}`);
    for (const p of PREFIXES) out.add(`${p}${b.includes(".") ? "." : b.includes("_") ? "_" : ""}${b}`);
  }
  return [...out].filter((h) => h.length >= 3 && h.length <= 30);
}

export function channelByHandleRequest(handle: string): ApiRequest {
  const u = new URL(`${API}/channels`);
  u.searchParams.set("part", "snippet,statistics");
  u.searchParams.set("forHandle", `@${handle}`);
  return { source: "youtube_handles", method: "GET", url: u.toString(), key: KEY };
}

export function parseChannels(json: unknown): Candidate[] {
  return arr(obj(json).items).flatMap((r) => {
    const o = obj(r);
    const id = str(o.id);
    if (!id) return [];
    const s = obj(o.snippet);
    const stats = obj(o.statistics);
    const page = `https://www.youtube.com/channel/${id}`;
    const subs = typeof stats.subscriberCount === "string" ? `${stats.subscriberCount} subscribers` : null;
    const snippet = [str(s.customUrl), subs, str(s.description)?.slice(0, 200)].filter(Boolean).join(" · ") || null;
    return [{
      url: page,
      page_url: page,
      image_url: str(obj(obj(s.thumbnails).high).url),
      title: str(s.title),
      snippet,
      source: "youtube_handles" as const,
      handle_norm: id.toLowerCase(),
    }];
  });
}

/** Probes every permutation of `name` (one channels.list call each) and returns the channels that exist. */
export async function youtubeHandleProbe(name: string): Promise<SearchResult> {
  const found: Candidate[] = [];
  for (const h of handlePermutations(name)) found.push(...parseChannels(await callApi(channelByHandleRequest(h))));
  return { candidates: found };
}
