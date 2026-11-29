import { assertEquals, assertRejects, assertThrows } from "jsr:@std/assert@1.0.13";
import { type ApiRequest, callApi, setMock, SourceError } from "./fixtures.ts";
import { expandQuery, searchSource, searchVariants } from "./index.ts";
import { parseLens } from "./serpapi.ts";
import { parseSerper, serperRequest } from "./serper.ts";
import { parseSearchIds, parseVideos } from "./youtube.ts";

Deno.test("serper web and images parse", () => {
  const web = parseSerper("serper_web", {
    organic: [{ title: "T", link: "https://example.com/a", snippet: "S" }, { title: "no link" }],
  });
  assertEquals(web, [{ url: "https://example.com/a", page_url: "https://example.com/a", image_url: null, title: "T", snippet: "S", source: "serper_web" }]);
  const img = parseSerper("serper_images", {
    images: [{ title: "I", imageUrl: "https://cdn.example.com/x.jpg", link: "https://example.com/p", source: "Example" }],
  });
  assertEquals(img[0].url, "https://example.com/p");
  assertEquals(img[0].image_url, "https://cdn.example.com/x.jpg");
  assertEquals(parseSerper("serper_web", null), []);
});

Deno.test("serper request never contains the key", () => {
  const r = serperRequest("serper_web", "q", { recent: true });
  assertEquals(r.body, { q: "q", gl: "in", hl: "en", safe: "off", num: 10, tbs: "qdr:w" });
  assertEquals(serperRequest("serper_web", "q", { page: 3 }).body, { q: "q", gl: "in", hl: "en", safe: "off", num: 10, page: 3 });
  assertEquals(serperRequest("serper_images", '"A B" hot').body, { q: "A B hot", gl: "in", hl: "en", safe: "off", num: 100 });
  assertEquals(serperRequest("serper_videos", "q").url, "https://google.serper.dev/videos");
  assertEquals(JSON.stringify(r).includes("X-API-KEY"), true); // header name only
});

Deno.test("serper videos parse", () => {
  const v = parseSerper("serper_videos", {
    videos: [{ title: "V", link: "https://www.youtube.com/watch?v=abcDEF12345", imageUrl: "https://i.ytimg.com/x.jpg", channel: "Ch", snippet: "S" }],
  });
  assertEquals(v, [{
    url: "https://www.youtube.com/watch?v=abcDEF12345",
    page_url: "https://www.youtube.com/watch?v=abcDEF12345",
    image_url: "https://i.ytimg.com/x.jpg",
    title: "V",
    snippet: "Ch · S",
    source: "serper_videos",
  }]);
});

Deno.test("lens parses visual_matches", () => {
  const c = parseLens({
    visual_matches: [
      { title: "A", link: "https://example.com/a", source: "Example", image: "https://example.com/a.jpg", thumbnail: "https://t/1" },
      { title: "B", link: "https://example.org/b", thumbnail: "https://t/2" },
      { title: "C" },
    ],
  });
  assertEquals(c.length, 2);
  assertEquals(c[0].image_url, "https://example.com/a.jpg");
  assertEquals(c[1].image_url, "https://t/2");
  assertEquals(c[1].source, "lens");
});

Deno.test("youtube parses ids and videos", () => {
  assertEquals(parseSearchIds({ items: [{ id: { videoId: "abcDEF12345" } }, { id: { channelId: "x" } }, { id: { videoId: "abcDEF12345" } }] }), ["abcDEF12345"]);
  const v = parseVideos({ items: [{ id: "abcDEF12345", snippet: { title: "T", description: "D", channelTitle: "Ch", channelId: "UCAbC" } }] });
  assertEquals(v[0].page_url, "https://www.youtube.com/watch?v=abcDEF12345");
  assertEquals(v[0].image_url, "https://i.ytimg.com/vi/abcDEF12345/hqdefault.jpg");
  assertEquals(v[0].snippet, "Ch · D");
  assertEquals(v[0].handle_norm, "ucabc");
});

Deno.test("expandQuery rotates variants, then pages and recency", () => {
  const vs = ["Alpha", "Beta"];
  const web = (runs: number) => expandQuery("serper_web", { id: "1", template: '"{name}" fan page', runs }, vs);
  assertEquals(web(0), { text: '"Alpha" fan page', opts: {} });
  assertEquals(web(1), { text: '"Beta" fan page', opts: {} });
  assertEquals(web(2).opts, { page: 2 });
  assertEquals(web(4).opts, { page: 3 });
  assertEquals(web(6).opts, { recent: true });
  assertEquals(web(8).opts, {});
  const yt = (runs: number) => expandQuery("youtube", { id: "1", template: "{name} x", runs }, vs).opts;
  assertEquals([yt(0), yt(2), yt(4)], [{}, { recent: true }, {}]);
  assertEquals(expandQuery("lens", { id: "1", template: "https://example.com/p.jpg", runs: 5 }, []).text, "https://example.com/p.jpg");
  assertThrows(() => expandQuery("youtube", { id: "1", template: "{name}", runs: 0 }, []), SourceError);
});

Deno.test("mock mode routes through searchSource", async () => {
  Deno.env.set("LG_MODE", "mock");
  const seen: ApiRequest[] = [];
  setMock((req) => {
    seen.push(req);
    if (req.url.includes("/search?")) return { items: [{ id: { videoId: "abcDEF12345" } }], nextPageToken: "NEXT" };
    return { items: [{ id: "abcDEF12345", snippet: { title: "T", channelId: "UC1" } }] };
  });
  const r = await searchSource("youtube", "q", { recent: true });
  assertEquals(r.candidates.length, 1);
  assertEquals(r.next, "NEXT");
  assertEquals(seen.length, 2);
  assertEquals(seen[0].url.includes("order=date"), true);
  assertEquals(seen[0].url.includes("maxResults=50"), true);
  assertEquals(seen.some((r) => r.url.includes("key=")), false);
  setMock(null);
  await assertRejects(() => callApi(seen[0]), SourceError, "no_mock");
  Deno.env.delete("LG_MODE");
});

Deno.test("google /goto links are dropped when they cannot be resolved (mock mode)", async () => {
  Deno.env.set("LG_MODE", "mock");
  setMock(() => ({
    videos: [
      { title: "A", link: "https://www.google.com/goto?url=CAESopaque&gsessionid=1" },
      { title: "B", link: "https://www.youtube.com/watch?v=abcDEF12345" },
    ],
  }));
  const r = await searchSource("serper_videos", "q");
  assertEquals(r.candidates.map((c) => c.title), ["B"]);
  setMock(null);
  Deno.env.delete("LG_MODE");
});

Deno.test("replay without a fixture fails cleanly", async () => {
  Deno.env.set("LG_MODE", "replay");
  Deno.env.set("LG_FIXTURES_DIR", "/nonexistent/");
  await assertRejects(() => searchSource("serper_web", "q"), SourceError, "fixture_missing");
  Deno.env.delete("LG_MODE");
  Deno.env.delete("LG_FIXTURES_DIR");
});

Deno.test("searchVariants keeps Latin and Devanagari only", () => {
  // made-up names in several scripts
  const all = ["Asha Rao", "आशा राव", "ਆਸ਼ਾ ਰਾਓ", "আশা রাও", "ஆஷா ராவ்", "ఆశా రావ్", "A. Rao-Kumar"];
  assertEquals(searchVariants(all), ["Asha Rao", "आशा राव", "A. Rao-Kumar"]);
});
