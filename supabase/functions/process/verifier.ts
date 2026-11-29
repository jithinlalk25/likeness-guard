// Verifier (code + ML): sends image URLs to the Modal worker, which returns hashes, an NSFW label and
// face embeddings (images are never stored). Embeddings are matched against reference_face in SQL
// and then dropped. Items without an image move on with no image signals.
// A missing WORKER_URL or a worker outage releases items for a later run; it never errors them.
import { logEvent } from "../_shared/events.ts";
import { faceBand } from "../_shared/gate.ts";
import { lookupHost } from "../_shared/lockers.ts";
import type { ItemRow } from "../_shared/types.ts";
import { claimItems, type Ctx, failItem, logDetail, logEventThrottled, msLeft, release, type Sql } from "./common.ts";

export interface WorkerFace {
  det_score: number;
  box_px: number;
  embedding: number[];
}
export interface WorkerResult {
  id: string;
  ok: boolean;
  error: string | null;
  sha256?: string;
  pdq?: string;
  pdq_quality?: number;
  width?: number;
  height?: number;
  nsfw?: { label: "safe" | "suggestive" | "sexual"; score: number };
  faces?: WorkerFace[];
}

/** 64 hex chars -> 256 '0'/'1' chars for a bit(256) column. */
export function hexToBits(hex: string): string | null {
  if (!/^[0-9a-f]{64}$/i.test(hex)) return null;
  return [...hex].map((c) => parseInt(c, 16).toString(2).padStart(4, "0")).join("");
}

/** Faces other than the single best match (counted conservatively: A4 needs zero, and there is no age model). */
export function otherFaces(sims: number[], weak: number): number {
  if (!sims.length) return 0;
  return Math.max(...sims) >= weak ? sims.length - 1 : sims.length;
}

/** Worker per-item errors worth retrying later (rate limits, server errors, network). Others are final. */
export function isRetryable(code: string | null): boolean {
  return /^(http_429|http_5\d\d|timeout|fetch_failed|dns_failed)$/.test(code ?? "");
}
/** Stop retrying an image after this long; the item then continues on text signals only. */
export const RETRY_FOR_MS = 48 * 3600_000;

/** Worker error codes are short identifiers; keep them that way (never store a message that could hold a URL). */
const safeCode = (s: string | null) => (s ?? "failed").replace(/[^a-z0-9_]/gi, "").slice(0, 40) || "failed";

async function noImage(sql: Sql, ids: string[], message = "No image to check; text signals only") {
  if (!ids.length) return;
  await sql`
    update item set face_band = 'none', face_count = 0, other_faces = 0,
           stage = 'analyze', attempts = 0, lease_until = null
     where id = any(${ids}::uuid[])`;
  for (const id of ids) {
    await logDetail(sql, { agent: "verifier", action: "no_image", item_id: id, message });
  }
}

// ------------------------------------------------------------------ frames (YouTube)

export interface Frame {
  key: string;
  url: string;
  role: "main" | "alt" | "frame"; // main thumbnail, its fallback, or an auto-frame from inside the video
}

/** YouTube video id from a watch, shorts or youtu.be URL, or from an i.ytimg.com thumbnail URL. */
export function youtubeId(...urls: (string | null | undefined)[]): string | null {
  for (const u of urls) {
    if (!u) continue;
    const m = u.match(/[?&]v=([\w-]{11})/) ?? u.match(/(?:youtu\.be\/|\/shorts\/|\/vi(?:_webp)?\/)([\w-]{11})/);
    if (m) return m[1];
  }
  return null;
}

/**
 * Images to check for one item. YouTube videos also send the auto-frames hq1-3 (faces inside the
 * video, 480x360, a weak signal) and, when the main thumbnail is maxres/sd (often missing), hqdefault
 * as its fallback. Everything else sends just its image.
 */
export function framesFor(item: Pick<ItemRow, "image_url" | "platform" | "url" | "page_url">): Frame[] {
  const frames: Frame[] = [{ key: "0", url: item.image_url!, role: "main" }];
  const id = item.platform === "youtube" ? youtubeId(item.url, item.page_url, item.image_url) : null;
  if (!id) return frames;
  if (/\/(maxresdefault|sddefault|hq720)\.(jpg|webp)/.test(item.image_url ?? "")) {
    frames.push({ key: "m", url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`, role: "alt" });
  }
  for (const n of [1, 2, 3]) frames.push({ key: `f${n}`, url: `https://i.ytimg.com/vi/${id}/hq${n}.jpg`, role: "frame" });
  return frames;
}

const NSFW_RANK = { safe: 0, suggestive: 1, sexual: 2 } as const;

export interface FrameScore {
  role: Frame["role"];
  r: WorkerResult;
  sims: number[]; // similarity per face in this frame
}

/**
 * Item scores from its frames: face from the best frame (other faces counted in that same frame),
 * NSFW as the worst label across frames, hashes from the main thumbnail (or its fallback).
 */
export function combineFrames(scores: FrameScore[], weak: number) {
  const ok = scores.filter((s) => s.r.ok);
  const hashes = ok.find((s) => s.role === "main") ?? ok.find((s) => s.role === "alt") ?? null;
  let best: FrameScore | null = null;
  for (const s of ok) {
    if (s.sims.length && (!best || Math.max(...s.sims) > Math.max(...best.sims))) best = s;
  }
  let nsfw: WorkerResult["nsfw"] | null = null;
  for (const s of ok) {
    const n = s.r.nsfw;
    if (!n) continue;
    if (!nsfw || NSFW_RANK[n.label] > NSFW_RANK[nsfw.label] || (n.label === nsfw.label && n.score > nsfw.score)) nsfw = n;
  }
  return {
    any_ok: ok.length > 0,
    hashes: hashes?.r ?? null,
    face_sim: best ? Math.max(...best.sims) : null,
    face_count: best ? best.sims.length : 0,
    other_faces: best ? otherFaces(best.sims, weak) : 0,
    nsfw,
    frames_ok: ok.length,
  };
}

async function saveResult(
  ctx: Ctx,
  item: ItemRow,
  frames: Frame[],
  byId: Map<string, WorkerResult>,
): Promise<"saved" | "retry"> {
  const { sql, settings } = ctx;
  const got = frames.map((f) => ({ f, r: byId.get(`${item.id}:${f.key}`) ?? { id: "", ok: false, error: "missing" } }));
  const main = got[0].r;
  const anyOk = got.some((g) => g.r.ok);
  if (!anyOk) {
    const young = Date.now() - new Date(item.first_seen_at).getTime() < RETRY_FOR_MS;
    if ((main.error === "missing" || isRetryable(main.error)) && young) return "retry";
    // Image could not be checked (gone, too small, not an image): continue on text signals only.
    const code = safeCode(main.error);
    await sql`
      update item set face_band = 'none', face_count = 0, other_faces = 0, error = ${"image:" + code},
             stage = 'analyze', attempts = 0, lease_until = null
       where id = ${item.id}`;
    await logDetail(sql, {
      agent: "verifier",
      action: "image_unchecked",
      item_id: item.id,
      message: `Image not checked (${code.replaceAll("_", " ")}); text signals only`,
      data: { error: code },
    });
    return "saved";
  }

  // Similarities for every face in every frame, in one query; embeddings are dropped afterwards.
  const vecs: string[] = [];
  const owner: number[] = [];
  got.forEach((g, i) => {
    for (const face of g.r.ok ? g.r.faces ?? [] : []) {
      vecs.push(`[${face.embedding.join(",")}]`);
      owner.push(i);
    }
  });
  const sims: number[] = vecs.length
    ? (await sql<{ sim: number | null }[]>`
        select match_face(v::extensions.vector(512)) as sim from unnest(${vecs}::text[]) with ordinality as t(v, n) order by n`)
      .map((x) => x.sim ?? 0)
    : [];
  const scores: FrameScore[] = got.map((g, i) => ({ role: g.f.role, r: g.r, sims: sims.filter((_, k) => owner[k] === i) }));
  const c = combineFrames(scores, settings.face_bands.weak);
  const h = c.hashes;
  const bits = h?.pdq ? hexToBits(h.pdq) : null;

  let match: { item_id: string; case_id: string; dist: number; confirmed: boolean } | undefined;
  if (bits && (h?.pdq_quality ?? 0) >= settings.pdq.min_quality) {
    [match] = await sql`select * from pdq_nearest(${bits}::bit(256), ${item.id})`;
    if (match && match.dist > settings.pdq.match) match = undefined;
  }
  const band = faceBand(c.face_sim, settings.face_bands);

  await sql`
    update item set
      sha256 = ${h?.sha256 ?? null}, pdq = ${bits}::bit(256), pdq_quality = ${h?.pdq_quality ?? null},
      width = ${h?.width ?? null}, height = ${h?.height ?? null},
      nsfw_label = ${c.nsfw?.label ?? null}, nsfw_score = ${c.nsfw?.score ?? null},
      face_count = ${c.face_count}, face_sim = ${c.face_sim}, face_band = ${band}, other_faces = ${c.other_faces},
      pdq_match_item_id = ${match?.item_id ?? null}, pdq_match_dist = ${match?.dist ?? null},
      pdq_match_case_id = ${match?.case_id ?? null}, pdq_match_confirmed = ${match?.confirmed ?? null},
      stage = 'analyze', attempts = 0, lease_until = null, error = null
    where id = ${item.id}`;
  const framesNote = frames.length > 1 ? `; ${c.frames_ok} of ${frames.length} video frames checked` : "";
  await logDetail(sql, {
    agent: "verifier",
    action: "image_checked",
    item_id: item.id,
    message: describeImage(band, c.face_sim, c.face_count, c.nsfw?.label ?? null, match?.dist ?? null) + framesNote,
    data: {
      face_band: band, face_sim: c.face_sim, faces: c.face_count, nsfw: c.nsfw?.label ?? null, pdq_dist: match?.dist ?? null,
      frames: frames.length, frames_ok: c.frames_ok,
    },
  });
  return "saved";
}

/** e.g. "Face certain (0.71), 1 face, NSFW safe; near-copy of a case image (distance 6)" */
export function describeImage(band: string, sim: number | null, faces: number, nsfw: string | null, pdqDist: number | null): string {
  const face = faces === 0 ? "No face found" : `Face ${band}${sim == null ? "" : ` (${sim.toFixed(2)})`}`;
  const count = faces === 0 ? "" : `, ${faces} face${faces === 1 ? "" : "s"}`;
  const pdq = pdqDist == null ? "" : `; near-copy of a case image (distance ${pdqDist})`;
  return `${face}${count}, NSFW ${nsfw ?? "unknown"}${pdq}`;
}

export interface WorkerDeps {
  url: string | undefined;
  token: string | undefined;
  post?: (url: string, token: string, body: unknown, timeoutMs: number) => Promise<{ results: WorkerResult[] }>;
}

async function postWorker(url: string, token: string, body: unknown, timeoutMs: number) {
  const res = await fetch(`${url.replace(/\/$/, "")}/verify`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`worker_${res.status}`);
  }
  return await res.json() as { results: WorkerResult[] };
}

/** Images per /verify call, per-call timeout and calls per run. */
export const VERIFY_BATCH = 8;
export const VERIFY_TIMEOUT_MS = 35_000;
export const VERIFY_MAX_CALLS = 2;

export async function verify(
  ctx: Ctx,
  deps: WorkerDeps = { url: Deno.env.get("WORKER_URL"), token: Deno.env.get("WORKER_TOKEN") },
  limit = VERIFY_BATCH * VERIFY_MAX_CALLS,
): Promise<Record<string, number>> {
  const { sql } = ctx;
  const items = await claimItems(sql, "verify", limit, 150);
  if (!items.length) return {};
  // Policy (g4): images on known adult sites are never fetched; those items continue on text only.
  // Policy: locker, short-link and ad-link URLs are never fetched, not even their images.
  const lockerImage = (i: ItemRow) => {
    try {
      const k = lookupHost(new URL(i.image_url!).hostname)?.kind;
      return k === "locker" || k === "short_link" || k === "ad_shortener";
    } catch {
      return false;
    }
  };
  const adult = items.filter((i) => i.domain_class === "adult");
  const locked = items.filter((i) => i.domain_class !== "adult" && i.image_url && lockerImage(i));
  const withImage = items.filter((i) => i.image_url && i.domain_class !== "adult" && !lockerImage(i));
  await noImage(sql, items.filter((i) => !i.image_url && i.domain_class !== "adult").map((i) => i.id));
  await noImage(sql, adult.map((i) => i.id), "Image not checked: adult site (policy)");
  await noImage(sql, locked.map((i) => i.id), "Image not checked: file-locker or short link (policy)");
  const out = {
    no_image: items.length - withImage.length - adult.length - locked.length, adult_skipped: adult.length,
    locker_skipped: locked.length, verified: 0, released: 0, failed: 0,
  };
  if (!withImage.length) return out;

  const outage = async (why: string) => {
    await release(sql, withImage.map((i) => i.id));
    out.released = withImage.length;
    await logEventThrottled(sql, {
      agent: "verifier",
      action: "worker_unavailable",
      message: `Image checks are waiting: the image worker is ${why}`,
      data: { waiting: withImage.length },
    });
    return out;
  };
  if (!deps.url || !deps.token) return outage("not configured");

  // Small batches (at most VERIFY_BATCH images each, a YouTube video counts its frames) with short
  // timeouts, sent in parallel, so a slow image host or a busy worker can't use up the run.
  const jobs = withImage.map((item) => ({ item, frames: framesFor(item) }));
  const batches: (typeof jobs)[] = [];
  const unsent: string[] = [];
  for (const job of jobs) {
    const last = batches.at(-1);
    const size = last?.reduce((n, j) => n + j.frames.length, 0) ?? Infinity;
    if (last && size + job.frames.length <= VERIFY_BATCH) last.push(job);
    else if (batches.length < VERIFY_MAX_CALLS) batches.push([job]);
    else unsent.push(job.item.id);
  }
  const timeout = Math.min(VERIFY_TIMEOUT_MS, msLeft(ctx) - 12_000);
  if (timeout < 15_000) {
    await release(sql, withImage.map((i) => i.id));
    return { ...out, released: withImage.length };
  }
  const settled = await Promise.allSettled(batches.map((b) => {
    const body = { items: b.flatMap((j) => j.frames.map((f) => ({ id: `${j.item.id}:${f.key}`, image_url: f.url }))) };
    return (deps.post ?? postWorker)(deps.url!, deps.token!, body, timeout);
  }));
  const results: WorkerResult[] = [];
  const sent: typeof jobs = [];
  settled.forEach((s, i) => {
    if (s.status === "fulfilled") {
      results.push(...(s.value.results ?? []));
      sent.push(...batches[i]);
    } else {
      unsent.push(...batches[i].map((j) => j.item.id)); // timeout or outage: back uncounted, next run
    }
  });
  if (!sent.length && settled.length) return outage("not responding"); // releases every image item once
  await release(sql, unsent);
  out.released += unsent.length;

  const byId = new Map(results.map((r) => [r.id, r]));
  const missing: string[] = [];
  for (const { item, frames } of sent) {
    try {
      if ((await saveResult(ctx, item, frames, byId)) === "retry") {
        missing.push(item.id); // released below without counting the attempt
        continue;
      }
      out.verified++;
    } catch (e) {
      out.failed++;
      await failItem(sql, item, `verify:${(e as Error)?.name ?? "error"}`);
    }
  }
  await release(sql, missing);
  out.released += missing.length;
  if (out.verified) {
    await logEvent(sql, {
      agent: "verifier",
      action: "verified",
      message: `Checked ${out.verified} images for face match, hashes and NSFW label`,
      data: out,
    });
  }
  return out;
}
