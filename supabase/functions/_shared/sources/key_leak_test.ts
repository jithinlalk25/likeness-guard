// API keys never leak: not into recorded fixtures, fixture names, error messages, or (except where the
// API allows nothing else) the request URL. fetch is stubbed; the keys are fake sentinels.
import { assert, assertEquals, assertRejects } from "jsr:@std/assert@1.0.13";
import { brightdataLensRequest } from "./brightdata.ts";
import { type ApiRequest, callApi, SourceError } from "./fixtures.ts";
import { serpapiRequest } from "./serpapi.ts";
import { serperRequest } from "./serper.ts";
import { youtubeSearchRequest } from "./youtube.ts";

const SENTINEL = "SECRET-SENTINEL-1234567890";
const ENVS = ["YOUTUBE_API_KEY", "SERPER_API_KEY", "SERPAPI_API_KEY", "BRIGHTDATA_API_KEY"];

async function withStubbedFetch(status: number, fn: (seen: { url: string; headers: Headers }[], dir: string) => Promise<void>) {
  const dir = await Deno.makeTempDir();
  const realFetch = globalThis.fetch;
  const seen: { url: string; headers: Headers }[] = [];
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), headers: new Headers(init?.headers) });
    return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status }));
  };
  for (const e of ENVS) Deno.env.set(e, SENTINEL);
  Deno.env.set("LG_MODE", "record");
  Deno.env.set("LG_FIXTURES_DIR", dir + "/");
  try {
    await fn(seen, dir);
  } finally {
    globalThis.fetch = realFetch;
    for (const e of [...ENVS, "LG_MODE", "LG_FIXTURES_DIR"]) Deno.env.delete(e);
    await Deno.remove(dir, { recursive: true });
  }
}

async function allFiles(dir: string): Promise<string> {
  let text = "";
  for await (const e of Deno.readDir(dir)) {
    const p = `${dir}/${e.name}`;
    text += e.name + (e.isDirectory ? await allFiles(p) : await Deno.readTextFile(p));
  }
  return text;
}

const REQUESTS: [string, ApiRequest][] = [
  ["youtube", youtubeSearchRequest("q")],
  ["serper", serperRequest("serper_web", "q")],
  ["serpapi", serpapiRequest("bing_images", "q")],
  ["brightdata", brightdataLensRequest("https://example.com/ref.jpg")],
];

Deno.test("keys go in headers (SerpApi alone takes a query param) and never into fixtures", async () => {
  await withStubbedFetch(200, async (seen, dir) => {
    for (const [, req] of REQUESTS) await callApi(req);
    const [yt, serper, serpapi, bd] = seen;
    assertEquals(yt.url.includes(SENTINEL), false);
    assertEquals(yt.headers.get("x-goog-api-key"), SENTINEL);
    assertEquals(serper.headers.get("x-api-key"), SENTINEL);
    assertEquals(serper.url.includes(SENTINEL), false);
    assertEquals(new URL(serpapi.url).searchParams.get("api_key"), SENTINEL); // SerpApi accepts nothing else
    assertEquals(bd.headers.get("authorization"), `Bearer ${SENTINEL}`);
    assertEquals(bd.url.includes(SENTINEL), false);
    const recorded = await allFiles(dir);
    assert(recorded.length > 0);
    assertEquals(recorded.includes(SENTINEL), false);
  });
});

Deno.test("errors carry a status code only, never the URL or key", async () => {
  await withStubbedFetch(500, async () => {
    for (const [, req] of REQUESTS) {
      const err = await assertRejects(() => callApi(req), SourceError);
      assertEquals(err.message, "http_500");
    }
  });
});
