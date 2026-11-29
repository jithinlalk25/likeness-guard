// Tier 1 clients: parsers checked against the recorded response shapes (neutral queries), request
// builders, and query expansion options. Names here are made up.
import { assertEquals } from "jsr:@std/assert@1.0.13";
import { brightdataLensRequest, brightdataSearchRequest, parseBrightdataLens, parseBrightdataSearch } from "./brightdata.ts";
import { exaRequest, parseExa } from "./exa.ts";
import { type ApiRequest, setMock } from "./fixtures.ts";
import { expandQuery, searchSource, searchVariants, SOURCES } from "./index.ts";
import { parseSerpApi, serpapiRequest } from "./serpapi.ts";
import { parseSerper, serperRequest } from "./serper.ts";
import { handlePermutations, parseChannels, parseChannelSearch, youtubeSearchRequest } from "./youtube.ts";

Deno.test("serper news: hl option, news[] parsed, no image", () => {
  assertEquals(serperRequest("serper_news", "q", { hl: "hi", recent: true }).url, "https://google.serper.dev/news");
  assertEquals((serperRequest("serper_news", "q", { hl: "hi" }).body as { hl: string }).hl, "hi");
  const c = parseSerper("serper_news", { news: [{ title: "T", link: "https://news.example.com/a", source: "Ex", date: "2 hours ago", snippet: "S" }] });
  assertEquals(c[0].image_url, null);
  assertEquals(c[0].snippet, "Ex · 2 hours ago · S");
});

Deno.test("serpapi engines map host pages, not Bing pages", () => {
  const img = parseSerpApi("bing_images", {
    images_results: [{ link: "https://www.bing.com/images/x", source: "https://example.com/page", original: "https://cdn.example.com/a.jpg", title: "T", domain: "example.com" }],
  });
  assertEquals([img[0].url, img[0].image_url], ["https://example.com/page", "https://cdn.example.com/a.jpg"]);
  const rev = parseSerpApi("bing_reverse_image", { pages_with_this_image: [{ link: "https://www.bing.com/x", original: "https://cdn.example.com/b.jpg", domain: "cdn.example.com" }] });
  assertEquals([rev[0].url, rev[0].page_url], ["https://cdn.example.com/b.jpg", null]);
  const vid = parseSerpApi("bing_videos", { video_results: [{ link: "https://www.youtube.com/watch?v=abcDEF12345", thumbnail: "https://tse1.mm.bing.net/x" }], shorts_results: [{ link: "https://www.bing.com/v" }] });
  assertEquals(vid.length, 1);
  const play = parseSerpApi("google_play", { organic_results: [{ items: [{ title: "App", link: "https://play.google.com/store/apps/details?id=com.Example.app", product_id: "com.Example.app", thumbnail: "https://play-lh.googleusercontent.com/i" }] }] });
  assertEquals(play[0].handle_norm, "com.example.app");
  const ads = parseSerpApi("ads_transparency", { ad_creatives: [{ advertiser: "Adv", details_link: "https://adstransparency.google.com/advertiser/A/creative/C", format: "text", first_shown: 1635145200 }] });
  assertEquals(ads[0].snippet, "text · 2021-10-25");
  assertEquals(new URL(serpapiRequest("google_short_videos", "q", { recent: true }).url).searchParams.get("tbs"), "qdr:w");
});

Deno.test("bright data lens: body, bearer key, base64 images dropped", () => {
  const r = brightdataLensRequest("https://example.com/ref.jpg", { tab: "visual_matches" });
  assertEquals(r.key, { env: "BRIGHTDATA_API_KEY", header: "Authorization", prefix: "Bearer " });
  const lensUrl = new URL((r.body as { url: string }).url);
  assertEquals([lensUrl.searchParams.get("brd_lens"), lensUrl.searchParams.get("brd_json")], ["visual_matches", "1"]);
  const c = parseBrightdataLens({
    exact_matches: [{ title: "A", link: "https://example.com/a", source: "Ex", image: "data:image/png;base64,AAAA", rank: 1 }],
    images: [{ title: "B", link: "https://example.org/b", image_url: "https://example.org/b.jpg" }],
  });
  assertEquals(c.map((x) => x.image_url), [null, "https://example.org/b.jpg"]);
  assertEquals(c[0].snippet, "Ex · #1");
});

Deno.test("exa: lite search with highlights", () => {
  const r = exaRequest("q", { since: "2026-11-20T00:00:00.000Z" });
  assertEquals((r.body as Record<string, unknown>).startPublishedDate, "2026-11-20T00:00:00.000Z");
  const c = parseExa({ results: [{ url: "https://scam.example.com", title: "T", highlights: ["one", "two"] }, { title: "no url" }] });
  assertEquals(c.length, 1);
  assertEquals(c[0].snippet, "one two");
});

Deno.test("youtube depth options", () => {
  const u = new URL(youtubeSearchRequest("q", { lang: "ta", duration: "short", recent: true, since: "2026-11-23T00:00:00Z" }).url);
  assertEquals([u.searchParams.get("relevanceLanguage"), u.searchParams.get("videoDuration"), u.searchParams.get("order")], ["ta", "short", "date"]);
  assertEquals(u.searchParams.get("publishedAfter"), "2026-11-23T00:00:00.000Z");
  const ch = new URL(youtubeSearchRequest("q", { kind: "channel", recent: true }).url);
  assertEquals([ch.searchParams.get("type"), ch.searchParams.get("order")], ["channel", "relevance"]);
  const found = parseChannelSearch({ items: [{ id: { kind: "youtube#channel", channelId: "UCAbc" }, snippet: { title: "C" } }, { id: { kind: "youtube#video", videoId: "x" } }] });
  assertEquals(found.map((c) => c.url), ["https://www.youtube.com/channel/UCAbc"]);
});

Deno.test("handle permutations and channel probes", () => {
  const h = handlePermutations("Asha Rao");
  assertEquals(h.includes("asharao"), true);
  assertEquals(h.includes("asha.rao.official"), true);
  assertEquals(h.includes("realasharao"), true);
  assertEquals(h.length > 60 && h.length < 100, true);
  assertEquals(handlePermutations("आशा"), []); // Latin names only
  const c = parseChannels({ items: [{ id: "UCXyz", snippet: { title: "T", customUrl: "@asharaoofficial" }, statistics: { subscriberCount: "12" } }] });
  assertEquals([c[0].handle_norm, c[0].snippet], ["ucxyz", "@asharaoofficial · 12 subscribers"]);
  assertEquals(SOURCES.youtube_handles!.cost("Asha Rao", {}), h.length);
});

Deno.test("script-specific variants and per-template options", () => {
  const all = ["Asha Rao", "आशा राव", "ஆஷா ராவ்"];
  assertEquals(searchVariants(all), ["Asha Rao", "आशा राव"]);
  assertEquals(searchVariants(all, "Tamil"), ["ஆஷா ராவ்"]);
  assertEquals(searchVariants(all, "Kannada"), ["Asha Rao"]); // falls back to Latin
  const q = { id: "1", template: "{name} வைரல் வீடியோ", runs: 1, last_run_at: new Date("2026-11-23T10:00:00Z"), opts: { script: "Tamil", lang: "ta" } };
  const e = expandQuery("youtube", q, all);
  assertEquals(e.text, "ஆஷா ராவ் வைரல் வீடியோ");
  assertEquals(e.opts, { recent: true, lang: "ta", since: "2026-11-23T09:00:00.000Z" });
  const photo = expandQuery("brightdata_lens", { id: "2", template: "https://example.com/p.jpg", runs: 0, opts: { tab: "visual_matches" } }, all);
  assertEquals(photo, { text: "https://example.com/p.jpg", opts: { tab: "visual_matches" } });
});

Deno.test("google /goto links in any source are resolved or dropped (mock: dropped)", async () => {
  Deno.env.set("LG_MODE", "mock");
  setMock((_req: ApiRequest) => ({
    short_video_results: [{ link: "https://www.google.com/goto?url=CAESx&gsessionid=1", title: "A" }, { link: "https://www.instagram.com/reel/abc/", title: "B" }],
  }));
  const r = await searchSource("google_short_videos", "q");
  assertEquals(r.candidates.map((c) => c.title), ["B"]);
  setMock(null);
  Deno.env.delete("LG_MODE");
});

Deno.test("hugging face never throws on a non-Latin name: Latin variant, or the 2 full-text calls", () => {
  const hf = SOURCES.huggingface!;
  assertEquals(hf.cost("आशा राव", {}), 2); // hfSlugs would throw bad_slug; the wiring falls back
  assertEquals(hf.cost("Asha Rao", {}), 8); // 3 slugs × models/spaces + 2 full-text
  const q = { id: "1", template: "{name}", runs: 1, opts: { script: "Latin" } };
  assertEquals(expandQuery("huggingface", q, ["Asha Rao", "आशा राव"]).text, "Asha Rao"); // never the Devanagari variant
});

Deno.test("client tags reach the candidate", async () => {
  const { setOpenMock } = await import("./open_api.ts");
  Deno.env.set("LG_MODE", "mock");
  setOpenMock(() => [{ id: "asha/rao-lora", createdAt: "2026-11-20T00:00:00Z", tags: ["lora"] }]);
  const r = await SOURCES.huggingface!.search("Asha Rao", {});
  assertEquals(r.candidates.length > 0 && r.candidates.every((c) => c.tags?.includes("likeness_model")), true);
  setOpenMock(null);
  Deno.env.delete("LG_MODE");
});

Deno.test("bright data search pages: short videos tab and Bing web (shapes recorded 28 Nov, neutral queries)", async () => {
  const shorts = new URL((brightdataSearchRequest("brightdata_shorts", "q", { recent: true }).body as { url: string }).url);
  assertEquals([shorts.hostname, shorts.searchParams.get("udm"), shorts.searchParams.get("tbs"), shorts.searchParams.get("brd_json")], ["www.google.com", "39", "qdr:w", "1"]);
  const bing2 = new URL((brightdataSearchRequest("brightdata_bing", "q", { page: 2 }).body as { url: string }).url);
  assertEquals([bing2.hostname, bing2.searchParams.get("first"), bing2.searchParams.get("cc")], ["www.bing.com", "11", "IN"]);
  assertEquals(new URL((brightdataSearchRequest("brightdata_bing", "q").body as { url: string }).url).searchParams.get("first"), null);

  const s = parseBrightdataSearch("brightdata_shorts", {
    short_videos: [
      { link: "https://www.youtube.com/shorts/abc", title: "A", source: "YouTube · Some Channel", duration: "0:41", thumbnail: "data:image/jpeg;base64,xx" },
      { link: "javascript:void(0)", title: "junk" },
    ],
  });
  assertEquals(s.length, 1);
  assertEquals([s[0].image_url, s[0].snippet], [null, "YouTube · Some Channel · 0:41"]); // data-URI thumbnails are never kept

  const b = parseBrightdataSearch("brightdata_bing", {
    top_ads: [{ title: "Ad", link: "https://ads.example.com/lp", display_link: "https://ads.example.com", referral_link: "https://www.bing.com/aclk?x", description: "D" }],
    organic: [{ link: "https://example.com/p", tracking_link: "https://www.bing.com/ck/a?x", title: "T", description: "S" }],
    related: [{ link: "https://www.bing.com/search?q=r", text: "r" }],
  });
  assertEquals(b.map((c) => c.url), ["https://ads.example.com/lp", "https://example.com/p"]); // advertiser page, not Bing's click link
  assertEquals([b[0].tags, b[1].tags], [["search_ad"], undefined]);
  assertEquals(b[0].snippet, "Search ad · https://ads.example.com · D");

  Deno.env.set("LG_MODE", "mock");
  setMock((req: ApiRequest) => {
    assertEquals(req.key.env, "BRIGHTDATA_API_KEY");
    return { short_videos: [{ link: "https://www.google.com/goto?url=CAESx&gsessionid=1", title: "A" }, { link: "https://www.instagram.com/reel/abc/", title: "B" }] };
  });
  const r = await searchSource("brightdata_shorts", "q"); // /goto links are resolved live, dropped in mock
  assertEquals(r.candidates.map((c) => c.title), ["B"]);
  setMock(null);
  Deno.env.delete("LG_MODE");
});
