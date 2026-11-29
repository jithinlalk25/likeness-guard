// Google Cloud Vision Web Detection (GOOGLE_CLOUD_VISION_API_KEY; first 1,000 units a month free,
// then billed, so the caps below are hard limits). Input: Subject A's own reference photos ONLY,
// never a found image. Output: pages and images that reuse the photo; partial matches (crops and
// edits) are tagged "partial_match" as morph candidates.
import { SourceError } from "./fixtures.ts";
import { callOpen, type ExtraCandidate, httpUrl, keyAvailable, type OpenRequest } from "./open_api.ts";
import { arr, obj, str } from "./types.ts";

const API = "https://vision.googleapis.com/v1/images:annotate";
const KEY = { env: "GOOGLE_CLOUD_VISION_API_KEY", header: "x-goog-api-key" }; // header, never ?key=

/** 32 × 31 days = 992 < 1,000 free units a month (33 would reach 1,023 in a 31-day month).
 *  Seed source_budget.daily_cap with this; spend 1 unit per call before calling. */
export const VISION_DAILY_CAP = 32;
export const VISION_MONTHLY_FREE_UNITS = 1_000;

export const visionEnabled = () => keyAvailable({ key: KEY });

/** `imageUri` must be one of `referenceUrls` (Subject A's reference photos). */
export function visionRequest(imageUri: string, referenceUrls: readonly string[], maxResults = 50): OpenRequest {
  const uri = httpUrl(imageUri);
  if (!uri || !uri.startsWith("https://")) throw new SourceError("bad_image_uri");
  const refs = new Set(referenceUrls.map((u) => httpUrl(u)).filter(Boolean));
  if (!refs.has(uri)) throw new SourceError("not_reference_photo");
  return {
    source: "vision",
    method: "POST",
    url: API,
    body: { requests: [{ image: { source: { imageUri: uri } }, features: [{ type: "WEB_DETECTION", maxResults }] }] },
    key: KEY,
    timeoutMs: 25_000,
  };
}

const urls = (v: unknown) => arr(v).map((x) => httpUrl(obj(x).url)).filter((u): u is string => !!u);

export function parseVision(json: unknown): ExtraCandidate[] {
  const res = obj(arr(obj(json).responses)[0]);
  if (res.error) throw new SourceError("vision_error");
  const web = obj(res.webDetection);
  const labels = [
    ...arr(web.bestGuessLabels).map((l) => str(obj(l).label)),
    ...arr(web.webEntities).slice(0, 5).map((e) => str(obj(e).description)),
  ].filter(Boolean);
  const hint = labels.length ? [...new Set(labels)].join(", ").slice(0, 200) : null;
  const out: ExtraCandidate[] = [];
  const seen = new Set<string>();
  const push = (c: ExtraCandidate) => {
    if (seen.has(c.url)) return;
    seen.add(c.url);
    out.push(c);
  };
  const usedImages = new Set<string>();
  for (const p of arr(web.pagesWithMatchingImages)) {
    const o = obj(p);
    const page = httpUrl(o.url);
    if (!page) continue;
    const full = urls(o.fullMatchingImages);
    const partial = urls(o.partialMatchingImages);
    [...full, ...partial].forEach((u) => usedImages.add(u));
    const isPartial = full.length === 0 && partial.length > 0;
    push({
      url: page,
      page_url: page,
      image_url: full[0] ?? partial[0] ?? null,
      title: str(o.pageTitle)?.replace(/<[^>]*>/g, "") ?? null,
      snippet: [isPartial ? "partial match" : "full match", hint].filter(Boolean).join(" · "),
      source: "vision",
      tags: isPartial ? ["partial_match"] : ["full_match"],
    });
  }
  // Image-only hits not already attached to a page.
  for (const [list, partial] of [[urls(web.fullMatchingImages), false], [urls(web.partialMatchingImages), true]] as const) {
    for (const img of list) {
      if (usedImages.has(img)) continue;
      push({
        url: img,
        page_url: null,
        image_url: img,
        title: null,
        snippet: [partial ? "partial match" : "full match", hint].filter(Boolean).join(" · "),
        source: "vision",
        tags: partial ? ["partial_match"] : ["full_match"],
      });
    }
  }
  return out;
}

/** One unit. The caller spends the `vision` budget first (daily_cap = VISION_DAILY_CAP). */
export async function visionWebDetection(imageUri: string, referenceUrls: readonly string[]): Promise<ExtraCandidate[]> {
  return parseVision(await callOpen(visionRequest(imageUri, referenceUrls)));
}
