// Fish Audio model list (free account, FISH_AUDIO_API_KEY; listing is not billed): public
// voice-clone models titled with her name, or newest Hindi models. Never downloads samples or
// cover images. Fish Audio's terms forbid harvesting identifying info, so only the model id, URL,
// title and description are kept; the uploader is not stored.
import { callOpen, type ExtraCandidate, keyAvailable, type OpenRequest, stripHtml } from "./open_api.ts";
import { arr, obj, str } from "./types.ts";

const API = "https://api.fish.audio/model";
const KEY = { env: "FISH_AUDIO_API_KEY", header: "authorization", prefix: "Bearer " };
const PAGE_SIZE = 100;
const MAX_ROWS = 1_000; // about this many rows are reachable through paging

export const fishAudioEnabled = () => keyAvailable({ key: KEY });

export interface FishOpts {
  title?: string; // a name variant
  language?: string; // e.g. "hi"
  page?: number; // 1-based
}

export function fishAudioRequest(opts: FishOpts): OpenRequest {
  const u = new URL(API);
  if (opts.title) u.searchParams.set("title", opts.title);
  if (opts.language) u.searchParams.set("language", opts.language);
  u.searchParams.set("page_size", String(PAGE_SIZE));
  u.searchParams.set("page_number", String(Math.max(1, opts.page ?? 1)));
  u.searchParams.set("sort_by", "created_at");
  return { source: "fishaudio", method: "GET", url: u.toString(), key: KEY, timeoutMs: 20_000, retries: 1 };
}

export function parseFishAudio(json: unknown): ExtraCandidate[] {
  return arr(obj(json).items).flatMap((r) => {
    const o = obj(r);
    const id = str(o._id);
    if (!id || !/^[a-f0-9]{16,40}$/i.test(id)) return [];
    if (str(o.visibility) && str(o.visibility) !== "public") return [];
    const url = `https://fish.audio/m/${id}`;
    const tags = arr(o.tags).map(str).filter(Boolean).slice(0, 8).join(", ");
    const created = str(o.created_at);
    const createdIso = created && !isNaN(Date.parse(created)) ? new Date(created).toISOString() : null;
    const takenDown = o.dmca_taken_down === true || !!str(o.takedown_category);
    return [{
      url,
      page_url: url,
      image_url: null, // cover_image is never fetched
      title: str(o.title),
      snippet: [
        stripHtml(str(o.description), 300),
        tags || null,
        typeof o.task_count === "number" ? `uses ${o.task_count}` : null,
        createdIso ? `created ${createdIso.slice(0, 10)}` : null,
        takenDown ? "already taken down" : null,
      ].filter(Boolean).join(" · ") || null,
      source: "fishaudio" as const,
      published_at: createdIso,
      tags: takenDown ? ["voice_model", "taken_down"] : ["voice_model"],
    }];
  });
}

export interface FishResult {
  candidates: ExtraCandidate[];
  next: number | null; // next page number
}

/** One list call: by title (a name variant) or by language (e.g. "hi"), newest first. */
export async function fishAudioList(opts: FishOpts): Promise<FishResult> {
  const json = await callOpen(fishAudioRequest(opts));
  const page = Math.max(1, opts.page ?? 1);
  const total = obj(json).total;
  const more = typeof total === "number" && page * PAGE_SIZE < Math.min(total, MAX_ROWS);
  return { candidates: parseFishAudio(json), next: more ? page + 1 : null };
}
