// HTTP for search APIs with four modes (env LG_MODE):
//   live   call the API (default)
//   record call the API and save the response under fixtures/<source>/<hash>.json
//   replay read the saved response; no network, no cost
//   mock   return whatever setMock() provides (unit tests)
// Fixtures are keyed by a hash of the request WITHOUT the API key, and live outside the repo.

export type Mode = "live" | "record" | "replay" | "mock";

export function getMode(): Mode {
  const m = Deno.env.get("LG_MODE") ?? "live";
  if (m === "live" || m === "record" || m === "replay" || m === "mock") return m;
  throw new Error("bad LG_MODE");
}

/** An API request as it is hashed and saved. The key is added at call time. */
export interface ApiRequest {
  source: string;
  method: "GET" | "POST";
  url: string; // without the key
  body?: unknown;
  key: { env: string; header?: string; param?: string; prefix?: string }; // prefix: e.g. "Bearer "
}

/** Error with a short, URL-free message that is safe to log. */
export class SourceError extends Error {
  constructor(code: string) {
    super(code);
    this.name = "SourceError";
  }
}

let mockFn: ((req: ApiRequest) => unknown) | null = null;
export function setMock(fn: ((req: ApiRequest) => unknown) | null) {
  mockFn = fn;
}

function fixturesDir(): string {
  return Deno.env.get("LG_FIXTURES_DIR") ??
    new URL("../../../../../fixtures/", import.meta.url).pathname;
}

async function fixturePath(req: ApiRequest): Promise<string> {
  const keyless = JSON.stringify({ method: req.method, url: req.url, body: req.body ?? null });
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(keyless));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${fixturesDir()}${req.source}/${hex.slice(0, 32)}.json`;
}

export async function hasFixture(req: ApiRequest): Promise<boolean> {
  try {
    await Deno.stat(await fixturePath(req));
    return true;
  } catch {
    return false;
  }
}

async function callLive(req: ApiRequest): Promise<unknown> {
  const key = Deno.env.get(req.key.env);
  if (!key) throw new SourceError("missing_key");
  const url = new URL(req.url);
  const headers: Record<string, string> = { accept: "application/json" };
  if (req.key.param) url.searchParams.set(req.key.param, key);
  if (req.key.header) headers[req.key.header] = (req.key.prefix ?? "") + key;
  if (req.body !== undefined) headers["content-type"] = "application/json";
  let res: Response;
  try {
    res = await fetch(url, {
      method: req.method,
      headers,
      body: req.body === undefined ? undefined : JSON.stringify(req.body),
      signal: AbortSignal.timeout(25_000),
    });
  } catch (e) {
    throw new SourceError(e instanceof DOMException && e.name === "TimeoutError" ? "timeout" : "network");
  }
  if (!res.ok) {
    await res.body?.cancel();
    throw new SourceError(`http_${res.status}`);
  }
  try {
    return await res.json();
  } catch {
    throw new SourceError("bad_json");
  }
}

/** Calls the API according to LG_MODE and returns the parsed JSON body. */
export async function callApi(req: ApiRequest): Promise<unknown> {
  const mode = getMode();
  if (mode === "mock") {
    if (!mockFn) throw new SourceError("no_mock");
    return mockFn(req);
  }
  if (mode === "replay") {
    try {
      const saved = JSON.parse(await Deno.readTextFile(await fixturePath(req)));
      return saved.response;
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
