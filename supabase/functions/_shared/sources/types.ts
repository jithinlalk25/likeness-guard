export type SourceName =
  | "serper_web" | "serper_images" | "serper_videos" | "serper_news"
  | "youtube" | "youtube_handles"
  | "lens" | "brightdata_lens" | "brightdata_shorts" | "brightdata_bing" | "exa"
  | "bing_images" | "bing_videos" | "google_short_videos" | "bing_reverse_image" | "google_play" | "ads_transparency"
  | "dailymotion" | "gdelt" | "rss" | "huggingface" | "wordpress" | "urlscan" | "fishaudio" | "vision";

/** A search result, normalised across sources. `url` is the page URL when there is one, else the image URL. */
export interface Candidate {
  url: string;
  page_url: string | null;
  image_url: string | null;
  title: string | null;
  snippet: string | null;
  source: SourceName;
  handle_norm?: string | null; // set when the API names the account (YouTube channel id, Play product id...)
  tags?: string[]; // source labels, e.g. news_lead, likeness_model, voice_model, partial_match
}

/** Options for one search call. Rotation slots and a query row's `opts` both feed into this. */
export interface SearchOpts {
  recent?: boolean; // past week (Google) or newest first (YouTube)
  since?: string; // ISO time: only results published after this (YouTube publishedAfter, Exa, scout2 sources)
  page?: number; // Google result page, 1-based
  pageToken?: string; // next-page token
  hl?: string; // interface language (Serper)
  lang?: string; // YouTube relevanceLanguage
  duration?: "short" | "medium" | "long"; // YouTube videoDuration
  kind?: "video" | "channel"; // YouTube result type
  tab?: "exact_matches" | "visual_matches"; // Bright Data Lens tab
  country?: string; // GDELT sourcecountry (e.g. "IN"); unset = worldwide
  feeds?: "alerts" | "factcheck"; // RSS: Google Alerts feeds (secret) or fact-checker feeds
  language?: string; // Fish Audio model language
}

export interface SearchResult {
  candidates: Candidate[];
  next?: string | null; // token for the next page, when the API gives one
}

export const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
export const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? v as Record<string, unknown> : {});
export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** An http(s) URL, or null (drops data: URIs and other junk). */
export const httpUrl = (v: unknown): string | null => {
  const s = str(v);
  return s && /^https?:\/\//i.test(s) ? s : null;
};
