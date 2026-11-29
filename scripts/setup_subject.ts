// Setup agent (run once, locally, against the cloud DB). Idempotent; each part runs on its own.
//
//   deno run -A --no-lock scripts/setup_subject.ts --queries          query templates ({name} only)
//   deno run -A --no-lock scripts/setup_subject.ts --allowlist        official accounts and domains
//   deno run -A --no-lock scripts/setup_subject.ts --faces            reference embeddings via the worker (photos with
//                                                                     exactly one clear face, not sexual; 20-30). The
//                                                                     first 8 safe ones also become Lens queries.
//        add --local-fetch when an image host throttles the worker: this machine fetches the
//        photos into memory and sends the bytes to /embed instead of the URLs
//   deno run -A --no-lock scripts/setup_subject.ts --lens             Lens queries from an explicit lens_photos list
//   deno run -A --no-lock scripts/setup_subject.ts --all
//
// Env: SUPABASE_DB_URL; WORKER_URL + WORKER_TOKEN for --faces (optional EMBED_BATCH, EMBED_PAUSE_S).
// Private inputs come from SUBJECT_FILE (default ../private/subject.json, outside the repo) and, for
// --queries, QUERY_TERMS_FILE (default ../private/query_terms.json: explicit search terms).
// The script prints counts only, never the contents of that file.
import { parseArgs } from "jsr:@std/cli@1.0.20/parse-args";
import { encodeBase64 } from "jsr:@std/encoding@1.0.10/base64";
import type postgres from "npm:postgres@3.4.5";
import { getSql } from "../supabase/functions/_shared/db.ts";
import { logEvent } from "../supabase/functions/_shared/events.ts";
import { normalizeUrl } from "../supabase/functions/_shared/url.ts";
import { buildTemplates, type PrivateTerms, type Template, watchlistTemplates } from "./query_templates.ts";

type Sql = postgres.Sql;

interface Subject {
  reference_photos?: string[];
  lens_photos?: string[];
  allowlist?: { platform?: string; handle?: string; domain?: string; relationship: string; note?: string }[];
}

const MIN_DET_SCORE = 0.8; // YuNet confidence for a clear, frontal face
const MIN_FACE_PX = 96; // face box side in original pixels
const MIN_REFERENCE = 20;
const MAX_REFERENCE = 30;
const LENS_PHOTOS = 8;
const EMBED_BATCH = Number(Deno.env.get("EMBED_BATCH") ?? 5); // image hosts throttle bursts
const EMBED_PAUSE_MS = Number(Deno.env.get("EMBED_PAUSE_S") ?? 2) * 1000; // between batches
const RETRYABLE = /^(http_429|http_5\d\d|timeout|fetch_failed)$/;

const RELATIONSHIPS = new Set(["official", "agency", "production", "family", "press", "other"]);

/** True for template text left in subject.json ("<...>", "her_official_handle", "example.com"). */
export function isPlaceholder(s: unknown): boolean {
  return typeof s !== "string" || !s.trim() ||
    /[<>]|placeholder|todo|fill[ _-]?in|example\.(com|org)|(^|[_\-.@])(her|your)[_\-.]/i.test(s);
}

const isPhotoUrl = (s: unknown) => typeof s === "string" && s.startsWith("https://") && !isPlaceholder(s);

async function loadSubject(): Promise<Subject> {
  const path = Deno.env.get("SUBJECT_FILE") ?? new URL("../../private/subject.json", import.meta.url).pathname;
  return JSON.parse(await Deno.readTextFile(path));
}

/** Explicit search terms kept out of the repo (see PrivateTerms). Missing file: those templates are skipped. */
async function loadPrivateTerms(): Promise<PrivateTerms> {
  const path = Deno.env.get("QUERY_TERMS_FILE") ?? new URL("../../private/query_terms.json", import.meta.url).pathname;
  try {
    return JSON.parse(await Deno.readTextFile(path));
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) {
      console.log("No QUERY_TERMS_FILE: explicit-term templates skipped");
      return {};
    }
    throw e;
  }
}

// Adult-site groups whose pages are searched for the name (leak forums, celebrity fakes, NSFW AI).
const WATCHLIST_NOTES = ["seed: leak forums and sites", "seed: celebrity nudity and fakes", "seed: Indian-audience", "seed: NSFW AI image generator"];

async function seedQueries(sql: Sql) {
  const watch = await sql<{ domain: string }[]>`
    select domain from public.domain_class where class = 'adult' and note = any(${WATCHLIST_NOTES}) order by domain`;
  const all: Template[] = [...buildTemplates(await loadPrivateTerms()), ...watchlistTemplates(watch.map((r) => r.domain))];
  let added = 0;
  for (const t of all) {
    if (!t.template.includes("{name}")) throw new Error("template without {name}");
    const opts = t.opts ?? {};
    const r = await sql`
      insert into public.query (source, template, opts)
      select ${t.source}, ${t.template}, ${sql.json(opts as postgres.JSONValue)}
       where not exists (select 1 from public.query
                          where source = ${t.source} and template = ${t.template} and opts = ${sql.json(opts as postgres.JSONValue)})`;
    added += r.count;
  }
  const bySource = Object.groupBy(all, (t) => t.source);
  console.log(`queries: ${added} added, ${all.length - added} already there`,
    Object.fromEntries(Object.entries(bySource).map(([k, v]) => [k, v!.length])));
  if (added) await logEvent(sql, { agent: "setup", action: "queries", message: `Loaded ${added} search queries`, data: { added } });
}

async function seedAllowlist(sql: Sql, subject: Subject) {
  const entries = subject.allowlist ?? [];
  if (entries.length === 0 || entries.some((e) => isPlaceholder(e.handle ?? e.domain))) {
    console.log("allowlist: subject.json still holds placeholder text; skipped");
    return;
  }
  const rows = entries.map((e) => {
    if (!RELATIONSHIPS.has(e.relationship)) throw new Error("allowlist: bad relationship value");
    if (e.domain) {
      const d = normalizeUrl(e.domain.includes("://") ? e.domain : `https://${e.domain}`);
      if (!d) throw new Error("allowlist: bad domain");
      return { platform: null, handle_norm: null, domain: d.domain, relationship: e.relationship, note: e.note ?? null };
    }
    const fromUrl = e.handle?.includes("://") ? normalizeUrl(e.handle) : null;
    const handle = fromUrl?.handle_norm ?? e.handle?.replace(/^@/, "").trim().toLowerCase();
    const platform = fromUrl?.platform ?? e.platform?.toLowerCase();
    if (!handle || !platform) throw new Error("allowlist: entry needs platform + handle, or domain");
    return { platform, handle_norm: handle, domain: null, relationship: e.relationship, note: e.note ?? null };
  });
  await sql.begin(async (tx) => {
    await tx`delete from public.allowlist where added_by = 'setup'`;
    await tx`insert into public.allowlist ${tx(rows.map((r) => ({ ...r, added_by: "setup" })))}`;
  });
  console.log(`allowlist: ${rows.length} setup rows (human-added rows kept)`);
  await logEvent(sql, { agent: "setup", action: "allowlist", message: `Loaded ${rows.length} allowlist entries`, data: { n: rows.length } });
}

/** Replaces the lens queries with an explicit list (otherwise --faces picks them). */
async function setLensPhotos(sql: Sql, photos: string[]) {
  for (const p of photos) await setLensRow(sql, p);
  const off = await sql`update public.query set enabled = false
                         where source in ('lens', 'brightdata_lens', 'bing_reverse_image', 'vision') and enabled and template <> all(${photos})`;
  console.log(`lens: ${photos.length} photos, ${off.count} old rows disabled`);
}

/** One reference photo as reverse-image queries: SerpApi Lens, Bright Data Lens (exact and visual
 *  tabs), Bing reverse image and Cloud Vision. Sources that are disabled simply don't run them yet. */
async function setLensRow(sql: Sql, url: string) {
  const rows: [string, Record<string, unknown>][] = [
    ["lens", {}],
    ["brightdata_lens", { tab: "exact_matches" }],
    ["brightdata_lens", { tab: "visual_matches" }],
    ["bing_reverse_image", {}],
    ["vision", {}],
  ];
  for (const [source, opts] of rows) {
    const o = sql.json(opts as postgres.JSONValue);
    await sql`insert into public.query (source, template, opts)
              select ${source}, ${url}, ${o}
               where not exists (select 1 from public.query where source = ${source} and template = ${url} and opts = ${o})`;
    await sql`update public.query set enabled = true where source = ${source} and template = ${url}`;
  }
}

async function seedLens(sql: Sql, subject: Subject) {
  const photos = (subject.lens_photos ?? []).filter(isPhotoUrl);
  if (photos.length > 0) return setLensPhotos(sql, photos);
  // Every enabled Lens photo also gets its Bright Data and Bing reverse-image rows.
  const lens = await sql<{ template: string }[]>`select template from public.query where source = 'lens' and enabled`;
  for (const r of lens) await setLensRow(sql, r.template);
  const counts = await sql`select source, count(*)::int as n from public.query
                            where source in ('lens', 'brightdata_lens', 'bing_reverse_image', 'vision') and enabled group by 1`;
  console.log(`lens: photos from --faces (first ${LENS_PHOTOS} safe); enabled rows:`,
    Object.fromEntries(counts.map((c) => [c.source, c.n])));
}

interface EmbedResult {
  id: string;
  ok: boolean;
  error: string | null;
  nsfw?: { label: string; score: number };
  faces?: { det_score: number; box_px: number; embedding: number[] }[];
}

/** Why a candidate reference photo is rejected, or null when it is usable (exactly one clear face). */
export function rejectReason(r: EmbedResult): string | null {
  if (!r.ok) return r.error && /^[a-z_0-9]{1,20}$/.test(r.error) ? r.error : "fetch_failed";
  if (r.nsfw?.label !== "safe" && r.nsfw?.label !== "suggestive") return "sexual_or_unknown";
  const faces = r.faces ?? [];
  if (faces.length === 0) return "no_face";
  if (faces.length > 1) return "several_faces";
  if (faces[0].det_score < MIN_DET_SCORE) return "low_score";
  if (faces[0].box_px < MIN_FACE_PX) return "small_face";
  return null;
}

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

/** Fetches a public photo into memory (never to disk) for --local-fetch. Returns base64 or an error code. */
async function fetchImage(url: string): Promise<{ b64: string } | { error: string }> {
  try {
    const res = await fetch(url, {
      headers: { "user-agent": "image-verifier/1.1 (non-commercial research bot; deno)", accept: "image/*" },
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      await res.body?.cancel();
      return { error: `http_${res.status}` };
    }
    if (!res.headers.get("content-type")?.startsWith("image/")) {
      await res.body?.cancel();
      return { error: "not_image" };
    }
    if (Number(res.headers.get("content-length") ?? 0) > MAX_IMAGE_BYTES) {
      await res.body?.cancel();
      return { error: "too_large" };
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return bytes.byteLength > MAX_IMAGE_BYTES ? { error: "too_large" } : { b64: encodeBase64(bytes) };
  } catch (e) {
    return { error: e instanceof DOMException && e.name === "TimeoutError" ? "timeout" : "fetch_failed" };
  }
}

/** Calls the worker's /embed. With localFetch, this machine fetches the photos and sends the bytes
 *  (for hosts that throttle the worker's datacenter IP); the worker stores nothing either way. */
async function embed(workerUrl: string, token: string, urls: string[], localFetch: boolean): Promise<EmbedResult[]> {
  const items: Record<string, string>[] = [];
  const failed: EmbedResult[] = [];
  for (const [i, image_url] of urls.entries()) {
    if (!localFetch) {
      items.push({ id: String(i), image_url });
      continue;
    }
    const got = await fetchImage(image_url);
    if ("b64" in got) items.push({ id: String(i), image_b64: got.b64 });
    else failed.push({ id: String(i), ok: false, error: got.error });
  }
  let results: EmbedResult[] = [];
  if (items.length > 0) {
    const res = await fetch(new URL("/embed", workerUrl), {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ items }),
      signal: AbortSignal.timeout(180_000),
    });
    if (!res.ok) throw new Error(`worker /embed returned ${res.status}`);
    results = (await res.json() as { results: EmbedResult[] }).results;
  }
  return [...results, ...failed].sort((a, b) => Number(a.id) - Number(b.id));
}

/** Embeds reference photos (in file order) until MAX_REFERENCE faces are stored. */
async function seedFaces(sql: Sql, subject: Subject, localFetch: boolean) {
  const photos = (subject.reference_photos ?? []).filter(isPhotoUrl);
  if (photos.length === 0) {
    console.log("faces: subject.json reference_photos missing or placeholder; skipped");
    return;
  }
  const workerUrl = Deno.env.get("WORKER_URL");
  const token = Deno.env.get("WORKER_TOKEN");
  if (!workerUrl || !token) {
    console.log("faces: WORKER_URL / WORKER_TOKEN not set (worker not deployed?); skipped");
    return;
  }
  // The file is the source of truth: drop references (and lens rows) for photos no longer listed.
  const gone = await sql`delete from public.reference_face where source_url <> all(${photos})`;
  await sql`update public.query set enabled = false
            where source in ('lens', 'brightdata_lens', 'bing_reverse_image', 'vision') and enabled and template <> all(${photos})`;
  const have = new Set((await sql<{ source_url: string }[]>`select source_url from public.reference_face`).map((r) => r.source_url));
  let stored = photos.filter((p) => have.has(p)).length;
  const [{ n: lensCount }] = await sql`select count(*)::int as n from public.query where source = 'lens' and enabled`;
  let lens = lensCount as number;
  const todo = photos.filter((p) => !have.has(p));
  const stats: Record<string, number> = { already: stored, removed: gone.count, embedded: 0, lens_added: 0 };
  // Image hosts rate-limit the worker: small batches, and transient failures get two more tries after a pause.
  let queue = todo;
  for (let pass = 0; pass < 3 && queue.length > 0 && stored < MAX_REFERENCE; pass++) {
    if (pass > 0) {
      console.log(`faces: retrying ${queue.length} after a pause`);
      await new Promise((r) => setTimeout(r, 30_000));
    }
    const retry: string[] = [];
    for (let i = 0; i < queue.length && stored < MAX_REFERENCE; i += EMBED_BATCH) {
      const batch = queue.slice(i, i + EMBED_BATCH);
      if (i > 0) await new Promise((r) => setTimeout(r, EMBED_PAUSE_MS));
      for (const r of await embed(workerUrl, token, batch, localFetch)) {
        const url = batch[Number(r.id)];
        const reason = url ? rejectReason(r) : "bad_id";
        if (reason && RETRYABLE.test(reason) && pass < 2) retry.push(url);
        else if (reason) stats[reason] = (stats[reason] ?? 0) + 1;
        else if (stored < MAX_REFERENCE) {
          const f = r.faces![0];
          await sql`insert into public.reference_face (source_url, embedding, det_score)
                    values (${url}, ${`[${f.embedding.join(",")}]`}::extensions.vector, ${f.det_score})`;
          stats.embedded++;
          stored++;
          // Google Lens only ever sees safe-labelled, single-face public photos.
          if (r.nsfw?.label === "safe" && lens < LENS_PHOTOS) {
            await setLensRow(sql, url);
            stats.lens_added++;
            lens++;
          }
        }
      }
    }
    queue = retry;
  }
  console.log(`faces: ${stored} reference faces stored (target ${MIN_REFERENCE}-${MAX_REFERENCE})`, stats);
  if (stored < MIN_REFERENCE) console.log(`faces: fewer than ${MIN_REFERENCE}; add more reference photos`);
  if (stats.embedded) {
    await logEvent(sql, { agent: "setup", action: "reference_faces", message: `Added ${stats.embedded} reference faces`, data: stats });
  }
}

if (import.meta.main) {
  const args = parseArgs(Deno.args, { boolean: ["all", "queries", "allowlist", "lens", "faces", "local-fetch"] });
  if (!args.all && !args.queries && !args.allowlist && !args.lens && !args.faces) {
    console.log("usage: setup_subject.ts --queries | --allowlist | --lens | --faces | --all");
    Deno.exit(1);
  }
  const sql = getSql();
  try {
    const needsSubject = args.all || args.allowlist || args.lens || args.faces;
    const subject = needsSubject ? await loadSubject() : {};
    if (args.all || args.queries) await seedQueries(sql);
    if (args.all || args.allowlist) await seedAllowlist(sql, subject);
    if (args.all || args.faces) await seedFaces(sql, subject, args["local-fetch"]);
    if (args.all || args.lens) await seedLens(sql, subject);
  } finally {
    await sql.end();
  }
}
