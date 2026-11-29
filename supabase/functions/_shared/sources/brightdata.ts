// Bright Data SERP API: Google Lens, exact-match and visual-match tabs (5,000 free credits a month,
// 1 per request). Only Subject A's own non-sexual reference photos are ever sent. Needs
// BRIGHTDATA_API_KEY and BRIGHTDATA_SERP_ZONE; the source stays disabled until they are set.
import { type ApiRequest, callApi } from "./fixtures.ts";
import { arr, type Candidate, httpUrl, obj, type SearchOpts, str } from "./types.ts";

export function brightdataLensRequest(photoUrl: string, opts: SearchOpts = {}): ApiRequest {
  const lens = new URL("https://lens.google.com/uploadbyurl");
  lens.searchParams.set("url", photoUrl);
  lens.searchParams.set("brd_json", "1");
  lens.searchParams.set("brd_lens", opts.tab ?? "exact_matches");
  lens.searchParams.set("hl", "en");
  lens.searchParams.set("gl", "in");
  return {
    source: "brightdata_lens",
    method: "POST",
    url: "https://api.brightdata.com/request",
    body: { zone: Deno.env.get("BRIGHTDATA_SERP_ZONE") ?? "serp_api1", url: lens.toString(), format: "raw" },
    key: { env: "BRIGHTDATA_API_KEY", header: "Authorization", prefix: "Bearer " },
  };
}

/** exact_matches[] (exact tab) or visual_matches[] / images[] (visual tab). Base64 images are dropped. */
export function parseBrightdataLens(json: unknown): Candidate[] {
  const d = obj(json);
  return [...arr(d.exact_matches), ...arr(d.visual_matches), ...arr(d.images)].flatMap((r) => {
    const o = obj(r);
    const page = httpUrl(o.link);
    const image = httpUrl(o.image_url) ?? httpUrl(o.image);
    const url = page ?? image;
    const rank = typeof o.rank === "number" ? `#${o.rank}` : null;
    const snippet = [str(o.source), rank].filter(Boolean).join(" · ") || null;
    return url ? [{ url, page_url: page, image_url: image, title: str(o.title), snippet, source: "brightdata_lens" as const }] : [];
  });
}

export async function brightdataLensSearch(photoUrl: string, opts: SearchOpts = {}): Promise<Candidate[]> {
  return parseBrightdataLens(await callApi(brightdataLensRequest(photoUrl, opts)));
}

// ---------------------------------------------------------------- search pages (same zone, 1 credit each)
// Measured 28 Nov: Lens cannot read photos hosted on Wikimedia through this route, so the zone is used
// for two search surfaces we had no route to: Google's Short videos tab (Reels, TikTok, Shorts) and
// Bing web, a second index that also shows search ads.

export type BrightdataSearchKind = "brightdata_shorts" | "brightdata_bing";

export function brightdataSearchRequest(kind: BrightdataSearchKind, q: string, opts: SearchOpts = {}): ApiRequest {
  let page: URL;
  if (kind === "brightdata_shorts") {
    page = new URL("https://www.google.com/search");
    page.searchParams.set("q", q);
    page.searchParams.set("udm", "39"); // the Short videos tab
    page.searchParams.set("gl", "in");
    page.searchParams.set("hl", "en");
    if (opts.recent) page.searchParams.set("tbs", "qdr:w");
  } else {
    page = new URL("https://www.bing.com/search");
    page.searchParams.set("q", q);
    page.searchParams.set("cc", "IN");
    page.searchParams.set("setlang", "en");
    if (opts.page && opts.page > 1) page.searchParams.set("first", String((opts.page - 1) * 10 + 1));
  }
  page.searchParams.set("brd_json", "1");
  return {
    source: kind,
    method: "POST",
    url: "https://api.brightdata.com/request",
    body: { zone: Deno.env.get("BRIGHTDATA_SERP_ZONE") ?? "serp_api1", url: page.toString(), format: "raw" },
    key: { env: "BRIGHTDATA_API_KEY", header: "Authorization", prefix: "Bearer " },
  };
}

/** Short videos: `thumbnail` is an inline data URI, so there is no image URL to check (text signals only).
 *  Instagram and Facebook links come as google.com/goto redirects; searchSource resolves them. */
export function parseBrightdataSearch(kind: BrightdataSearchKind, json: unknown): Candidate[] {
  const d = obj(json);
  if (kind === "brightdata_shorts") {
    return arr(d.short_videos).flatMap((r) => {
      const o = obj(r);
      const link = httpUrl(o.link);
      const snippet = [str(o.source), str(o.duration)].filter(Boolean).join(" · ") || null;
      return link ? [{ url: link, page_url: link, image_url: null, title: str(o.title), snippet, source: kind }] : [];
    });
  }
  const organic = arr(d.organic).flatMap((r) => {
    const o = obj(r);
    const link = httpUrl(o.link);
    return link ? [{ url: link, page_url: link, image_url: null, title: str(o.title), snippet: str(o.description), source: kind }] : [];
  });
  // Ads link straight to the advertiser's page; tagged so the Analyst knows it was a paid placement.
  const ads = Object.keys(d).filter((k) => k.endsWith("_ads")).flatMap((k) => arr(d[k])).flatMap((r) => {
    const o = obj(r);
    const link = httpUrl(o.link);
    const snippet = ["Search ad", str(o.display_link), str(o.description)].filter(Boolean).join(" · ");
    return link ? [{ url: link, page_url: link, image_url: null, title: str(o.title), snippet, source: kind, tags: ["search_ad"] }] : [];
  });
  return [...ads, ...organic];
}

export async function brightdataSearch(kind: BrightdataSearchKind, q: string, opts: SearchOpts = {}): Promise<Candidate[]> {
  return parseBrightdataSearch(kind, await callApi(brightdataSearchRequest(kind, q, opts)));
}
