// Hugging Face Hub API: likeness LoRAs and voice models named after her. Anonymous limits
// (500 API calls / 5 min; full-text search 50 / 5 min); HF_TOKEN, when set, raises the API bucket.
// `search` matches repo ids only, so it takes name slugs; full-text search reads model cards.
// Never fetch card sample images. Items carry the tag "likeness_model": no face match is possible,
// so they always go to review.
import { SourceError } from "./fixtures.ts";
import { callOpen, type ExtraCandidate, type OpenRequest, stripHtml } from "./open_api.ts";
import { arr, obj, str } from "./types.ts";

const HUB = "https://huggingface.co";
const KEY = { env: "HF_TOKEN", header: "authorization", prefix: "Bearer ", optional: true };
export type HfRepoType = "models" | "spaces" | "datasets";

/** Repo-id slugs for one Latin variant: "a-b", "a_b", "ab" (lower case). Single words give one slug. */
export function hfSlugs(variant: string): string[] {
  const parts = variant.toLowerCase().normalize("NFKD").replace(/[^\x20-\x7e]/g, "").split(/[^a-z0-9]+/).filter(Boolean);
  if (parts.length === 0 || parts.join("").length < 4) throw new SourceError("bad_slug");
  return [...new Set([parts.join("-"), parts.join("_"), parts.join("")])];
}

export function hfRepoRequest(slug: string, type: HfRepoType = "models", limit = 50): OpenRequest {
  const u = new URL(`${HUB}/api/${type}`);
  u.searchParams.set("search", slug);
  u.searchParams.set("sort", "createdAt");
  u.searchParams.set("direction", "-1");
  u.searchParams.set("limit", String(Math.min(limit, 100)));
  return { source: "huggingface", method: "GET", url: u.toString(), key: KEY, timeoutMs: 15_000, retries: 1 };
}

export function hfFullTextRequest(q: string, type: "model" | "space" | "dataset" = "model", limit = 20): OpenRequest {
  const u = new URL(`${HUB}/api/search/full-text`);
  u.searchParams.set("q", q);
  u.searchParams.set("type", type);
  u.searchParams.set("limit", String(Math.min(limit, 20)));
  return { source: "huggingface", method: "GET", url: u.toString(), key: KEY, timeoutMs: 15_000, retries: 1 };
}

const REPO_ID = /^[\w.-]{1,96}\/[\w.-]{1,96}$/;

function repoUrl(id: string, type: string): string {
  const prefix = type === "spaces" || type === "space" ? "spaces/" : type === "datasets" || type === "dataset" ? "datasets/" : "";
  return `${HUB}/${prefix}${id}`;
}

function candidate(id: string, type: string, parts: (string | null)[], published: string | null): ExtraCandidate {
  const url = repoUrl(id, type);
  return {
    url,
    page_url: url,
    image_url: null,
    title: id,
    snippet: parts.filter(Boolean).join(" · ").slice(0, 500) || null,
    source: "huggingface",
    handle_norm: id.split("/")[0].toLowerCase(),
    published_at: published,
    tags: ["likeness_model"],
  };
}

function isoOrNull(v: unknown): string | null {
  const s = str(v);
  if (!s) return null;
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d.toISOString();
}

export function parseHfRepos(json: unknown, type: HfRepoType = "models"): ExtraCandidate[] {
  return arr(json).flatMap((r) => {
    const o = obj(r);
    const id = str(o.id) ?? str(o.modelId);
    if (!id || !REPO_ID.test(id) || o.private === true) return [];
    const tags = arr(o.tags).map(str).filter((t): t is string => !!t && !t.startsWith("region:")).slice(0, 8);
    const created = isoOrNull(o.createdAt);
    return [candidate(id, type, [
      str(o.pipeline_tag) ?? str(o.sdk),
      tags.length ? tags.join(", ") : null,
      created ? `created ${created.slice(0, 10)}` : null,
      typeof o.downloads === "number" ? `downloads ${o.downloads}` : null,
      typeof o.likes === "number" ? `likes ${o.likes}` : null,
    ], created)];
  });
}

/** Full-text search hits (recorded shape): `{hits:[{name:"owner/repo", type:"model", isPrivate, updatedAt (ms),
 *  formatted:{fileContent:[{type:"text"|"highlight", text}]}}]}`. One hit per matching file, so ids repeat. */
export function parseHfFullText(json: unknown): ExtraCandidate[] {
  const seen = new Set<string>();
  return arr(obj(json).hits).flatMap((r) => {
    const o = obj(r);
    const id = str(o.name);
    const type = str(o.type) ?? "model";
    if (!id || !REPO_ID.test(id) || o.isPrivate === true || seen.has(`${type}:${id}`)) return [];
    seen.add(`${type}:${id}`);
    const excerpt = arr(obj(o.formatted).fileContent).map((f) => {
      const t = obj(f).text;
      return typeof t === "string" ? t : "";
    }).join("");
    const updated = typeof o.updatedAt === "number" ? new Date(o.updatedAt).toISOString() : null;
    return [candidate(id, type, [stripHtml(excerpt, 300), updated ? `updated ${updated.slice(0, 10)}` : null], null)];
  });
}

/** `slug` from hfSlugs(); one call. */
export async function hfRepoSearch(slug: string, type: HfRepoType = "models"): Promise<ExtraCandidate[]> {
  return parseHfRepos(await callOpen(hfRepoRequest(slug, type)), type);
}

/** `q` is a name variant (quoted for an exact phrase); one call against the 50 / 5 min bucket. */
export async function hfFullTextSearch(q: string, type: "model" | "space" | "dataset" = "model"): Promise<ExtraCandidate[]> {
  return parseHfFullText(await callOpen(hfFullTextRequest(q, type)));
}
