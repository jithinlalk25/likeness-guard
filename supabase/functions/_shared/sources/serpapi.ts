// SerpApi: Google Lens (visual matches) and the engines that share its 250-searches-a-month pool:
// Bing Images, Bing Videos, Google Short videos, Bing reverse image, Google Play, Ads Transparency.
// Field mappings come from one recorded response per engine (neutral queries).
import { type ApiRequest, callApi } from "./fixtures.ts";
import { arr, type Candidate, httpUrl, obj, type SearchOpts, str } from "./types.ts";

export type SerpApiSource =
  | "lens" | "bing_images" | "bing_videos" | "google_short_videos" | "bing_reverse_image" | "google_play" | "ads_transparency";

const ENGINE: Record<SerpApiSource, string> = {
  lens: "google_lens",
  bing_images: "bing_images",
  bing_videos: "bing_videos",
  google_short_videos: "google_short_videos",
  bing_reverse_image: "bing_reverse_image",
  google_play: "google_play",
  ads_transparency: "google_ads_transparency_center",
};

/** `q` is the expanded query, or a reference photo URL for lens and bing_reverse_image. */
export function serpapiRequest(source: SerpApiSource, q: string, opts: SearchOpts = {}): ApiRequest {
  const u = new URL("https://serpapi.com/search.json");
  const set = (k: string, v: string) => u.searchParams.set(k, v);
  set("engine", ENGINE[source]);
  switch (source) {
    case "lens":
      set("type", "visual_matches"); // the default ("all") can return only an AI overview
      set("url", q), set("hl", "en"), set("country", "in");
      break;
    case "bing_images":
      set("q", q), set("cc", "IN"), set("count", "150");
      break;
    case "bing_videos":
      set("q", q), set("cc", "in");
      break;
    case "google_short_videos":
      set("q", q), set("gl", "in"), set("hl", "en");
      if (opts.recent) set("tbs", "qdr:w");
      break;
    case "bing_reverse_image":
      set("image_url", q), set("mkt", "en-IN");
      break;
    case "google_play":
      set("q", q), set("gl", "in"), set("hl", "en");
      break;
    case "ads_transparency":
      set("text", q), set("region", "2356"); // India
      break;
  }
  return { source, method: "GET", url: u.toString(), key: { env: "SERPAPI_API_KEY", param: "api_key" } };
}

const cand = (source: SerpApiSource, page: string | null, image: string | null, title: unknown, snippet: string | null, handle?: string | null): Candidate[] => {
  const url = page ?? image;
  return url ? [{ url, page_url: page, image_url: image, title: str(title), snippet, source, ...(handle ? { handle_norm: handle } : {}) }] : [];
};
const join = (...parts: unknown[]) => parts.map((p) => (typeof p === "number" ? String(p) : str(p))).filter(Boolean).join(" · ") || null;

export function parseSerpApi(source: SerpApiSource, json: unknown): Candidate[] {
  const d = obj(json);
  switch (source) {
    case "lens":
      return arr(d.visual_matches).flatMap((r) => {
        const o = obj(r);
        return cand(source, httpUrl(o.link), httpUrl(o.image) ?? httpUrl(o.thumbnail), o.title, str(o.source));
      });
    case "bing_images": // `link` is a Bing page; `source` is the host page and `original` the image
      return arr(d.images_results).flatMap((r) => {
        const o = obj(r);
        return cand(source, httpUrl(o.source), httpUrl(o.original), o.title, join(o.domain, o.description));
      });
    case "bing_videos": // shorts_results link to Bing, so only video_results are kept
      return arr(d.video_results).flatMap((r) => {
        const o = obj(r);
        return cand(source, httpUrl(o.link), httpUrl(o.thumbnail), o.title, join(o.source, o.channel, o.length, o.date));
      });
    case "google_short_videos":
      return arr(d.short_video_results).flatMap((r) => {
        const o = obj(r);
        return cand(source, httpUrl(o.link), httpUrl(o.thumbnail), o.title, join(o.source, o.channel, o.duration));
      });
    case "bing_reverse_image": // host pages are not given (links go to Bing): keep the image itself
      return arr(d.pages_with_this_image).flatMap((r) => {
        const o = obj(r);
        return cand(source, null, httpUrl(o.original), o.title, join(o.domain, o.date));
      });
    case "google_play":
      return arr(d.organic_results).flatMap((g) =>
        arr(obj(g).items).flatMap((r) => {
          const o = obj(r);
          const id = str(o.product_id)?.toLowerCase() ?? null;
          return cand(source, httpUrl(o.link), httpUrl(o.thumbnail), o.title, join(o.author, o.downloads, str(o.description)?.slice(0, 200)), id);
        })
      );
    case "ads_transparency":
      return arr(d.ad_creatives).flatMap((r) => {
        const o = obj(r);
        const shown = (t: unknown) => (typeof t === "number" ? new Date(t * 1000).toISOString().slice(0, 10) : null);
        return cand(source, httpUrl(o.details_link), httpUrl(o.image), o.advertiser,
          join(o.format, o.target_domain, shown(o.first_shown), shown(o.last_shown), o.total_days_shown && `${o.total_days_shown} days`));
      });
  }
}

export async function serpapiSearch(source: SerpApiSource, q: string, opts: SearchOpts = {}): Promise<Candidate[]> {
  return parseSerpApi(source, await callApi(serpapiRequest(source, q, opts)));
}

// Kept for older callers.
export const lensRequest = (photoUrl: string) => serpapiRequest("lens", photoUrl);
export const parseLens = (json: unknown) => parseSerpApi("lens", json);
export const lensSearch = (photoUrl: string) => serpapiSearch("lens", photoUrl);
