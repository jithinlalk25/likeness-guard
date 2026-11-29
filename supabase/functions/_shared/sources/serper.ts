// Serper: Google web, Images and Videos (India). Measured cost: 1 credit per call, 2 for images with num=100.
// Google returns at most ~10 web or video results per page whatever `num` says, so depth comes from `page`.
import { isGoogleGoto } from "../url.ts";
import { type ApiRequest, callApi, getMode } from "./fixtures.ts";
import { arr, type Candidate, obj, type SearchOpts, str } from "./types.ts";

export type SerperKind = "serper_web" | "serper_images" | "serper_videos" | "serper_news";

const PATH: Record<SerperKind, string> = { serper_web: "search", serper_images: "images", serper_videos: "videos", serper_news: "news" };

export function serperRequest(kind: SerperKind, q: string, opts: SearchOpts = {}): ApiRequest {
  // safe=off: finding explicit misuse is the point (measured: same results as the default; "active" returns none).
  // Images: 100 results for 2 credits, but free accounts reject quoted queries with num > 10, so drop the quotes.
  const images = kind === "serper_images";
  const body: Record<string, unknown> = { q: images ? q.replaceAll('"', "") : q, gl: "in", hl: opts.hl ?? "en", safe: "off", num: images ? 100 : 10 };
  if (opts.page && opts.page > 1) body.page = opts.page;
  if (opts.recent) body.tbs = "qdr:w";
  return {
    source: kind,
    method: "POST",
    url: `https://google.serper.dev/${PATH[kind]}`,
    body,
    key: { env: "SERPER_API_KEY", header: "X-API-KEY" },
  };
}

export function parseSerper(kind: SerperKind, json: unknown): Candidate[] {
  const body = obj(json);
  if (kind === "serper_web") {
    return arr(body.organic).flatMap((r) => {
      const o = obj(r);
      const link = str(o.link);
      return link ? [{ url: link, page_url: link, image_url: null, title: str(o.title), snippet: str(o.snippet), source: kind }] : [];
    });
  }
  if (kind === "serper_news") { // news photos are genuine photos of her: never sent to face matching
    return arr(body.news).flatMap((r) => {
      const o = obj(r);
      const link = str(o.link);
      const snippet = [str(o.source), str(o.date), str(o.snippet)].filter(Boolean).join(" · ") || null;
      return link ? [{ url: link, page_url: link, image_url: null, title: str(o.title), snippet, source: kind }] : [];
    });
  }
  if (kind === "serper_videos") {
    return arr(body.videos).flatMap((r) => {
      const o = obj(r);
      const link = str(o.link);
      const snippet = [str(o.channel), str(o.snippet)].filter(Boolean).join(" · ") || null;
      return link ? [{ url: link, page_url: link, image_url: str(o.imageUrl), title: str(o.title), snippet, source: kind }] : [];
    });
  }
  return arr(body.images).flatMap((r) => {
    const o = obj(r);
    const page = str(o.link);
    const image = str(o.imageUrl);
    const url = page ?? image;
    return url ? [{ url, page_url: page, image_url: image, title: str(o.title), snippet: str(o.source), source: kind }] : [];
  });
}

export async function serperSearch(kind: SerperKind, q: string, opts: SearchOpts = {}): Promise<Candidate[]> {
  const cands = parseSerper(kind, await callApi(serperRequest(kind, q, opts)));
  if (!cands.some((c) => isGoogleGoto(c.url))) return cands;
  const live = getMode() === "live" || getMode() === "record";
  const resolved = await Promise.all(cands.map(async (c) => {
    if (!isGoogleGoto(c.url)) return c;
    const target = live ? await resolveGoogleGoto(c.url) : null;
    return target ? { ...c, url: target, page_url: target } : null;
  }));
  return resolved.filter((c): c is Candidate => c !== null);
}

/** Google Videos links some results as google.com/goto?url=<opaque token>. Google answers with a redirect;
 *  we read its Location header only (the target page itself is never fetched). */
export async function resolveGoogleGoto(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(5_000) });
    await res.body?.cancel();
    const loc = res.headers.get("location");
    if (res.status < 300 || res.status >= 400 || !loc) return null;
    const target = new URL(loc, url);
    return target.protocol === "https:" || target.protocol === "http:" ? target.toString() : null;
  } catch {
    return null;
  }
}
