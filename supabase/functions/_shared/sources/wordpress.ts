// WordPress.com Reader search (keyless, undocumented, best effort): a date-sorted index of
// WordPress.com and Jetpack blogs, 20 posts per call; page with the returned `next_page` handle.
// Not done: Blogger enrichment. The keyless feed search
// (https://<blog>.blogspot.com/feeds/posts/default?alt=json&q=...) fetches a URL taken from results,
// so it must go through safeFetch and is left for the watcher/Investigator; Blogger v3 needs BLOGGER_API_KEY.
import { callOpen, type ExtraCandidate, httpUrl, type OpenRequest, stripHtml } from "./open_api.ts";
import { arr, obj, str } from "./types.ts";

const API = "https://public-api.wordpress.com/rest/v1.1/read/search";

/** `pageHandle`: the previous result's `next`. */
export function wordpressRequest(q: string, pageHandle?: string | null): OpenRequest {
  const u = new URL(API);
  u.searchParams.set("q", q);
  u.searchParams.set("number", "20");
  u.searchParams.set("sort", "date");
  if (pageHandle) u.searchParams.set("page_handle", pageHandle);
  return { source: "wordpress", method: "GET", url: u.toString(), timeoutMs: 15_000, retries: 1 };
}

function isoOrNull(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

export function parseWordpress(json: unknown): ExtraCandidate[] {
  const seen = new Set<string>();
  return arr(obj(json).posts).flatMap((r) => {
    const o = obj(r);
    const url = httpUrl(o.URL);
    if (!url || seen.has(url)) return [];
    seen.add(url);
    const site = str(o.site_name) ?? str(obj(o.meta).site_name);
    return [{
      url,
      page_url: url,
      image_url: httpUrl(o.featured_image) ??
        (str(obj(o.featured_media).type) === "image" ? httpUrl(obj(o.featured_media).uri) : null),
      title: stripHtml(str(o.title), 300),
      snippet: [site ? stripHtml(site, 80) : null, stripHtml(str(o.excerpt), 400)].filter(Boolean).join(" · ") || null,
      source: "wordpress" as const,
      published_at: isoOrNull(o.date),
    }];
  });
}

export interface WordpressResult {
  candidates: ExtraCandidate[];
  next: string | null; // pass back as pageHandle
}

/** `q` is an expanded {name} query (quoted for an exact phrase). One call, newest first. */
export async function wordpressSearch(q: string, pageHandle?: string | null): Promise<WordpressResult> {
  const json = await callOpen(wordpressRequest(q, pageHandle));
  return { candidates: parseWordpress(json), next: str(obj(json).next_page) };
}
