// HTTP for the extra sources (feeds, keyless APIs and the account-based ones that need a Bearer
// prefix or return XML). Same four modes and fixture layout as fixtures.ts (env LG_MODE):
//   live   call the API          record  call and save under fixtures/<source>/<hash>.json
//   replay read the saved copy    mock    return whatever setOpenMock() provides
// Fixtures are keyed by a hash of the request WITHOUT the key, and live outside the repo.
import { USER_AGENT } from "../safe_fetch.ts";
import { getMode, SourceError } from "./fixtures.ts";
import type { Candidate } from "./types.ts";

/** Sources served by this helper (scout adds them to SourceName). */
export type ExtraSource = "dailymotion" | "gdelt" | "rss" | "huggingface" | "wordpress" | "urlscan" | "fishaudio" | "vision";

/** A Candidate from an extra source. Extra fields are optional hints; the scan may ignore them. */
export interface ExtraCandidate extends Omit<Candidate, "source"> {
  source: ExtraSource;
  published_at?: string | null; // ISO time the item was published, when the source says
  tags?: string[]; // e.g. "news_lead", "partial_match", "taken_down"
}

export interface OpenRequest {
  source: ExtraSource;
  method: "GET" | "POST";
  url: string; // without the key
  body?: unknown;
  /** The key always travels in a header, never in the URL (URLs end up in logs and errors).
   *  `optional`: send the key when it is set, call anonymously otherwise. `prefix`: e.g. "Bearer ". */
  key?: { env: string; header: string; prefix?: string; optional?: boolean };
  format?: "json" | "text"; // default json
  timeoutMs?: number; // default 20 s
  retries?: number; // extra tries on network errors, timeouts and 5xx (not 4xx); default 0
  retry429?: { tries: number; waitMs: number }; // back off and retry on HTTP 429 (waitMs doubles each try)
}

let mockFn: ((req: OpenRequest) => unknown) | null = null;
export function setOpenMock(fn: ((req: OpenRequest) => unknown) | null) {
  mockFn = fn;
}

function fixturesDir(): string {
  return Deno.env.get("LG_FIXTURES_DIR") ?? new URL("../../../../../fixtures/", import.meta.url).pathname;
}

async function fixturePath(req: OpenRequest): Promise<string> {
  const keyless = JSON.stringify({ method: req.method, url: req.url, body: req.body ?? null });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(keyless));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${fixturesDir()}${req.source}/${hex.slice(0, 32)}.json`;
}

export async function hasOpenFixture(req: OpenRequest): Promise<boolean> {
  try {
    await Deno.stat(await fixturePath(req));
    return true;
  } catch {
    return false;
  }
}

/** True when the request's key is set (or the request needs none). */
export function keyAvailable(req: Pick<OpenRequest, "key">): boolean {
  return !req.key || req.key.optional === true || !!Deno.env.get(req.key.env);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function callOnce(req: OpenRequest): Promise<unknown> {
  const url = new URL(req.url);
  const headers: Record<string, string> = {
    accept: req.format === "text" ? "application/rss+xml, application/atom+xml, application/xml, text/xml, */*" : "application/json",
    "user-agent": USER_AGENT,
  };
  if (req.key) {
    const key = Deno.env.get(req.key.env);
    if (key) {
      // Defence in depth: a credential must never be part of the URL or body (logged, hashed, saved).
      if (req.url.includes(key) || (req.body !== undefined && JSON.stringify(req.body).includes(key))) {
        throw new SourceError("key_in_request");
      }
      headers[req.key.header] = (req.key.prefix ?? "") + key;
    } else if (!req.key.optional) {
      throw new SourceError("missing_key");
    }
  }
  if (req.body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(url, {
      method: req.method,
      headers,
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
      signal: AbortSignal.timeout(req.timeoutMs ?? 20_000),
    });
  } catch (e) {
    throw new SourceError(e instanceof DOMException && e.name === "TimeoutError" ? "timeout" : "network");
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new SourceError(`http_${res.status}`);
  }
  const text = await res.text().catch(() => {
    throw new SourceError("network");
  });
  if (req.format === "text") return text;
  try {
    return JSON.parse(text);
  } catch {
    throw new SourceError("bad_json");
  }
}

const retryable = (e: unknown) => e instanceof SourceError && /^(timeout|network|http_5\d\d)$/.test(e.message);

async function callLive(req: OpenRequest): Promise<unknown> {
  let tries = 0, tries429 = 0;
  for (;;) {
    try {
      return await callOnce(req);
    } catch (e) {
      if (e instanceof SourceError && e.message === "http_429" && req.retry429 && tries429 < req.retry429.tries) {
        await sleep(req.retry429.waitMs * 2 ** tries429++);
      } else if (retryable(e) && tries < (req.retries ?? 0)) {
        await sleep(1_000 * 2 ** tries++);
      } else {
        throw e;
      }
    }
  }
}

/** Calls the source according to LG_MODE; returns parsed JSON, or the body text when format is "text". */
export async function callOpen(req: OpenRequest): Promise<unknown> {
  const mode = getMode();
  if (mode === "mock") {
    if (!mockFn) throw new SourceError("no_mock");
    return mockFn(req);
  }
  if (mode === "replay") {
    try {
      return JSON.parse(await Deno.readTextFile(await fixturePath(req))).response;
    } catch {
      throw new SourceError("fixture_missing");
    }
  }
  const response = await callLive(req);
  if (mode === "record") {
    const path = await fixturePath(req);
    await Deno.mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    const { key: _key, ...keyless } = req;
    await Deno.writeTextFile(path, JSON.stringify({ request: keyless, recorded_at: new Date().toISOString(), response }));
  }
  return response;
}

/** Strips tags and decodes the common HTML entities; collapses whitespace. */
export function stripHtml(s: string | null | undefined, max = 500): string | null {
  if (!s) return null;
  const t = s
    .replace(/<[^>]*>/g, " ")
    .replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|nbsp|#39);/gi, (_, e: string) => {
      const l = e.toLowerCase();
      if (l.startsWith("#x")) return safeChar(parseInt(l.slice(2), 16));
      if (l.startsWith("#")) return safeChar(parseInt(l.slice(1), 10));
      return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[l] ?? " ";
    })
    .replace(/\s+/g, " ")
    .trim();
  return t ? t.slice(0, max) : null;
}

function safeChar(n: number): string {
  return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : " ";
}

/** Keeps only http(s) URLs. */
export function httpUrl(v: unknown): string | null {
  if (typeof v !== "string") return null;
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}
