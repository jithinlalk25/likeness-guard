// Exa search API: its own neural index finds scam clones and fake apps that don't contain the exact
// name. Lite searches (~$4 per 1,000) inside the $10 monthly credit. Needs EXA_API_KEY.
import { type ApiRequest, callApi } from "./fixtures.ts";
import { arr, type Candidate, httpUrl, obj, type SearchOpts, str } from "./types.ts";

export function exaRequest(q: string, opts: SearchOpts = {}): ApiRequest {
  return {
    source: "exa",
    method: "POST",
    url: "https://api.exa.ai/search",
    body: { query: q, type: "lite", numResults: 25, contents: { highlights: true }, ...(opts.since ? { startPublishedDate: opts.since } : {}) },
    key: { env: "EXA_API_KEY", header: "x-api-key" },
  };
}

export function parseExa(json: unknown): Candidate[] {
  return arr(obj(json).results).flatMap((r) => {
    const o = obj(r);
    const url = httpUrl(o.url);
    const snippet = arr(o.highlights).map(str).filter(Boolean).join(" ").slice(0, 1000) || null;
    return url ? [{ url, page_url: url, image_url: null, title: str(o.title), snippet, source: "exa" as const }] : [];
  });
}

export async function exaSearch(q: string, opts: SearchOpts = {}): Promise<Candidate[]> {
  return parseExa(await callApi(exaRequest(q, opts)));
}
