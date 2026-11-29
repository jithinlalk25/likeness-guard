// Dailymotion legacy Data API: keyless video search, newest first, 100 per page.
// Search terms are OR-ed by Dailymotion, so results are loose; the name match downstream filters them.
import { callOpen, type ExtraCandidate, httpUrl, type OpenRequest, stripHtml } from "./open_api.ts";
import { arr, obj, str } from "./types.ts";

const API = "https://api.dailymotion.com";
const FIELDS = "id,url,title,description,thumbnail_720_url,owner.username,owner.screenname,created_time";

export interface DailymotionOpts {
  page?: number; // 1-based
  createdAfter?: Date; // only uploads after this (the scan already includes its overlap)
}

function videosRequest(path: string, params: Record<string, string>, opts: DailymotionOpts): OpenRequest {
  const u = new URL(`${API}${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  u.searchParams.set("sort", "recent");
  u.searchParams.set("limit", "100");
  u.searchParams.set("fields", FIELDS);
  if (opts.page && opts.page > 1) u.searchParams.set("page", String(opts.page));
  const after = opts.createdAfter?.getTime();
  if (after && !isNaN(after)) u.searchParams.set("created_after", String(Math.floor(after / 1000)));
  return { source: "dailymotion", method: "GET", url: u.toString(), timeoutMs: 10_000, retries: 2 };
}

export function dailymotionRequest(q: string, opts: DailymotionOpts = {}): OpenRequest {
  return videosRequest("/videos", { search: q }, opts);
}

/** Watcher: newest uploads of a known offender account. */
export function dailymotionUserRequest(username: string, opts: DailymotionOpts = {}): OpenRequest {
  if (!/^[\w.-]{1,64}$/.test(username)) throw new Error("bad dailymotion username");
  return videosRequest(`/user/${encodeURIComponent(username)}/videos`, {}, opts);
}

export function parseDailymotion(json: unknown): ExtraCandidate[] {
  return arr(obj(json).list).flatMap((r) => {
    const o = obj(r);
    const page = httpUrl(o.url) ?? (str(o.id) ? `https://www.dailymotion.com/video/${str(o.id)}` : null);
    if (!page) return [];
    const screen = str(o["owner.screenname"]);
    const desc = stripHtml(str(o.description), 200);
    const created = typeof o.created_time === "number" ? new Date(o.created_time * 1000).toISOString() : null;
    return [{
      url: page,
      page_url: page,
      image_url: httpUrl(o.thumbnail_720_url),
      title: str(o.title),
      snippet: [screen, desc].filter(Boolean).join(" · ") || null,
      source: "dailymotion" as const,
      handle_norm: str(o["owner.username"])?.toLowerCase() ?? null,
      published_at: created,
    }];
  });
}

export interface DailymotionResult {
  candidates: ExtraCandidate[];
  next: number | null; // next page, when has_more
}

function result(json: unknown, page: number): DailymotionResult {
  return { candidates: parseDailymotion(json), next: obj(json).has_more === true ? page + 1 : null };
}

/** `q` is an expanded {name} query. One call. */
export async function dailymotionSearch(q: string, opts: DailymotionOpts = {}): Promise<DailymotionResult> {
  return result(await callOpen(dailymotionRequest(q, opts)), opts.page ?? 1);
}

/** Watcher: newest uploads of a known offender account. One call. */
export async function dailymotionUserVideos(username: string, opts: DailymotionOpts = {}): Promise<DailymotionResult> {
  return result(await callOpen(dailymotionUserRequest(username, opts)), opts.page ?? 1);
}
