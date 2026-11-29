import { assert, assertEquals, assertRejects, assertThrows } from "jsr:@std/assert@1.0.13";
import { SourceError } from "./fixtures.ts";
import { type OpenRequest, setOpenMock, stripHtml } from "./open_api.ts";
import { dailymotionSearch, dailymotionUserRequest, parseDailymotion } from "./dailymotion.ts";
import { gdeltDate, gdeltQuery, gdeltRequest, gdeltSearch, parseGdelt, parseGdeltBody, resetGdeltPacing } from "./gdelt.ts";
import { feedRequest, googleAlertFeeds, parseFeed, pollFeed, unwrapGoogleLink } from "./rss.ts";
import { hfFullTextSearch, hfRepoRequest, hfRepoSearch, hfSlugs } from "./huggingface.ts";
import { parseWordpress, wordpressRequest, wordpressSearch } from "./wordpress.ts";
import { parseUrlscan, urlscanDomainQuery, urlscanNext, urlscanRequest, urlscanSearch, urlscanTitleQuery } from "./urlscan.ts";
import { fishAudioList, fishAudioRequest, parseFishAudio } from "./fishaudio.ts";
import { parseVision, VISION_DAILY_CAP, VISION_MONTHLY_FREE_UNITS, visionRequest, visionWebDetection } from "./vision.ts";

Deno.env.set("SUBJECT_NAME_VARIANTS", JSON.stringify(["Mira Testwala"]));
Deno.env.set("LG_MODE", "mock");

function mockOnce(response: unknown): OpenRequest[] {
  const seen: OpenRequest[] = [];
  setOpenMock((req) => {
    seen.push(req);
    return response;
  });
  return seen;
}

Deno.test("stripHtml decodes entities and drops tags", () => {
  assertEquals(stripHtml("<b>A &amp; B&#39;s</b> &lt;x&gt; &#x41;"), "A & B's <x> A");
  assertEquals(stripHtml("  "), null);
  assertEquals(stripHtml("abcdef", 3), "abc");
});

Deno.test("dailymotion: request and parse", async () => {
  const seen = mockOnce({
    has_more: true,
    list: [
      { id: "x8abc12", url: "https://www.dailymotion.com/video/x8abc12", title: "T", description: "<p>D</p>", thumbnail_720_url: "https://s1.dmcdn.net/t.jpg", "owner.username": "UpLoader", "owner.screenname": "Up Loader", created_time: 1764000000 },
      { id: "x8abc13", url: "javascript:alert(1)" },
      { title: "no id" },
    ],
  });
  const r = await dailymotionSearch('"Mira Testwala"', { page: 2, createdAfter: new Date(1764000000_000) });
  const u = new URL(seen[0].url);
  assertEquals(u.searchParams.get("limit"), "100");
  assertEquals(u.searchParams.get("sort"), "recent");
  assertEquals(u.searchParams.get("page"), "2");
  assertEquals(u.searchParams.get("created_after"), "1764000000");
  assertEquals(seen[0].key, undefined);
  assertEquals(r.next, 3);
  assertEquals(r.candidates.length, 2);
  assertEquals(r.candidates[0], {
    url: "https://www.dailymotion.com/video/x8abc12",
    page_url: "https://www.dailymotion.com/video/x8abc12",
    image_url: "https://s1.dmcdn.net/t.jpg",
    title: "T",
    snippet: "Up Loader · D",
    source: "dailymotion",
    handle_norm: "uploader",
    published_at: new Date(1764000000_000).toISOString(),
  });
  assertEquals(r.candidates[1].url, "https://www.dailymotion.com/video/x8abc13"); // bad url → built from id
  assertEquals(parseDailymotion(null), []);
  assertThrows(() => dailymotionUserRequest("../etc"));
  assert(dailymotionUserRequest("someone").url.includes("/user/someone/videos"));
});

Deno.test("gdelt: query building", () => {
  assertEquals(
    gdeltQuery(["Mira Testwala", "मीरा", "Mira"], { country: "IN", terms: ["deepfake", "scam"] }),
    '("Mira Testwala" OR Mira) (deepfake OR scam) sourcecountry:IN',
  );
  assertEquals(gdeltQuery(["Mira Testwala"], { terms: ["deepfake"] }), '"Mira Testwala" deepfake');
  assertThrows(() => gdeltQuery(["मीरा"]), SourceError, "no_name_variants");
  const u = new URL(gdeltRequest("q").url);
  assertEquals(u.searchParams.get("maxrecords"), "250");
  assertEquals(u.searchParams.get("timespan"), "24h");
  assertEquals(u.searchParams.get("format"), "json");
});

Deno.test("gdelt: parse, empty and error bodies", async () => {
  assertEquals(gdeltDate("20261124T101500Z"), "2026-11-24T10:15:00Z");
  assertEquals(gdeltDate("bad"), null);
  assertEquals(parseGdeltBody(""), {});
  assertThrows(() => parseGdeltBody("Your search contained a phrase that is too short"), SourceError, "gdelt_query_error");
  const body = JSON.stringify({
    articles: [
      { url: "https://news.example.in/a", title: "A", seendate: "20261124T101500Z", socialimage: "https://x/y.jpg" },
      { url: "https://news.example.in/a", title: "dup" },
      { url: "ftp://x" },
    ],
  });
  const c = parseGdelt(parseGdeltBody(body));
  assertEquals(c.length, 1);
  assertEquals(c[0].image_url, null);
  assertEquals(c[0].tags, ["news_lead"]);
  resetGdeltPacing();
  mockOnce(body);
  assertEquals((await gdeltSearch("q")).length, 1);
  resetGdeltPacing();
});

const ATOM = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom"><id>tag:google.com,2005:reader/user/1/state/com.google/alerts/2</id><title>Google Alert</title>
<entry><id>tag:google.com,2013:googlealerts/feed:111</id><title type="html">&lt;b&gt;Mira Testwala&lt;/b&gt; fake profile</title>
<link href="https://www.google.com/url?rct=j&amp;sa=t&amp;url=https://site.example.com/post%3Fid%3D5&amp;ct=ga&amp;cd=x&amp;usg=y"/>
<published>2026-11-24T05:00:00Z</published><updated>2026-11-24T05:00:00Z</updated>
<content type="html">Something about &lt;b&gt;Mira&lt;/b&gt;</content></entry>
<entry><id>tag:google.com,2013:googlealerts/feed:111</id><title>dup</title><link href="https://other.example.com/"/></entry>
<entry><id>tag:google.com,2013:googlealerts/feed:222</id><title>Old</title><link href="https://old.example.com/"/><published>2026-11-01T00:00:00Z</published></entry>
</feed>`;

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>FC</title>
<item><title>Fact check: Mira Testwala video is a deepfake</title><link>https://fc.example.in/a/</link><guid>https://fc.example.in/?p=1</guid>
<pubDate>Tue, 24 Nov 2026 04:00:00 +0000</pubDate><description><![CDATA[<p>Viral clip</p>]]></description></item>
<item><title>Unrelated claim</title><link>https://fc.example.in/b/</link><pubDate>Tue, 24 Nov 2026 04:00:00 +0000</pubDate></item>
</channel></rss>`;

Deno.test("rss: Google Alerts Atom feed", async () => {
  assertEquals(unwrapGoogleLink("https://www.google.com/url?rct=j&url=https://a.example.com/x&ct=ga"), "https://a.example.com/x");
  assertEquals(unwrapGoogleLink("https://www.google.com/url?url=javascript:alert(1)"), null);
  assertEquals(unwrapGoogleLink("https://plain.example.com/"), "https://plain.example.com/");
  const entries = parseFeed(ATOM);
  assertEquals(entries.length, 2); // duplicate <id> dropped
  assertEquals(entries[0].url, "https://site.example.com/post?id=5");
  assertEquals(entries[0].title, "Mira Testwala fake profile");
  assertEquals(entries[0].summary, "Something about Mira");
  mockOnce(ATOM);
  const c = await pollFeed("https://www.google.com/alerts/feeds/1/2", { since: new Date("2026-11-20T00:00:00Z") });
  assertEquals(c.map((x) => x.url), ["https://site.example.com/post?id=5"]);
  assertEquals(c[0].source, "rss");
  assertEquals(c[0].published_at, "2026-11-24T05:00:00.000Z");
});

Deno.test("rss: fact-checker RSS 2.0 feed filtered by name", async () => {
  mockOnce(RSS);
  const c = await pollFeed("https://fc.example.in/feed/", { requireName: true, tags: ["news_lead"] });
  assertEquals(c.length, 1);
  assertEquals(c[0].url, "https://fc.example.in/a/");
  assertEquals(c[0].snippet, "Viral clip");
  assertEquals(c[0].tags, ["news_lead"]);
  assertEquals(parseFeed("<html><body>not a feed</body></html>"), []);
});

Deno.test("rss: feed list secret and URL checks", () => {
  assertEquals(googleAlertFeeds(undefined), []);
  assertEquals(googleAlertFeeds('["https://www.google.com/alerts/feeds/1/2", "http://insecure.example.com/", "x", "https://www.google.com/alerts/feeds/1/2"]'), [
    "https://www.google.com/alerts/feeds/1/2",
  ]);
  assertThrows(() => googleAlertFeeds("not json"), SourceError, "bad_feed_list");
  assertThrows(() => feedRequest("http://x.example.com/feed"), SourceError, "bad_feed_url");
  assertEquals(feedRequest("https://x.example.com/feed").format, "text");
});

Deno.test("huggingface: slugs, repos and full text", async () => {
  assertEquals(hfSlugs("Mira Testwala"), ["mira-testwala", "mira_testwala", "miratestwala"]);
  assertEquals(hfSlugs("Testwala"), ["testwala"]);
  assertThrows(() => hfSlugs("मीरा"), SourceError);
  const req = hfRepoRequest("mira-testwala", "spaces");
  assertEquals(new URL(req.url).pathname, "/api/spaces");
  assertEquals(req.key?.optional, true);
  mockOnce([
    { id: "someone/mira-testwala-lora", private: false, downloads: 12, likes: 1, tags: ["lora", "region:us"], createdAt: "2026-11-20T00:00:00.000Z", pipeline_tag: "text-to-image" },
    { id: "bad id" },
    { id: "x/private", private: true },
  ]);
  const repos = await hfRepoSearch("mira-testwala");
  assertEquals(repos.length, 1);
  assertEquals(repos[0].url, "https://huggingface.co/someone/mira-testwala-lora");
  assertEquals(repos[0].handle_norm, "someone");
  assertEquals(repos[0].snippet, "text-to-image · lora · created 2026-11-20 · downloads 12 · likes 1");
  assertEquals(repos[0].tags, ["likeness_model"]);
  mockOnce({
    hits: [
      { name: "a/voice-rvc", type: "model", isPrivate: false, updatedAt: 1764000000000, formatted: { fileContent: [{ type: "text", text: "RVC of " }, { type: "highlight", text: "Mira" }] } },
      { name: "a/voice-rvc", type: "model" },
      { name: "b/demo", type: "space" },
    ],
  });
  const ft = await hfFullTextSearch('"Mira Testwala"');
  assertEquals(ft.map((c) => c.url), ["https://huggingface.co/a/voice-rvc", "https://huggingface.co/spaces/b/demo"]);
  assert(ft[0].snippet?.startsWith("RVC of Mira"));
});

Deno.test("wordpress: request, parse and paging", async () => {
  const seen = mockOnce({
    posts: [
      { URL: "https://blog.example.com/2026/11/24/post/", title: "Post &amp; more", excerpt: "<p>Ex</p>", site_name: "Blog", date: "2026-11-24T05:00:00+00:00", featured_image: "", featured_media: { uri: "https://blog.example.com/i.jpg", type: "image" } },
      { URL: "https://blog.example.com/2026/11/24/post/" },
      { title: "no url" },
    ],
    next_page: "value=abc&id=1",
  });
  const r = await wordpressSearch('"Mira Testwala"', "prev");
  assertEquals(new URL(seen[0].url).searchParams.get("page_handle"), "prev");
  assertEquals(new URL(seen[0].url).searchParams.get("number"), "20");
  assertEquals(r.next, "value=abc&id=1");
  assertEquals(r.candidates.length, 1);
  assertEquals(r.candidates[0].title, "Post & more");
  assertEquals(r.candidates[0].snippet, "Blog · Ex");
  assertEquals(r.candidates[0].image_url, "https://blog.example.com/i.jpg");
  assertEquals(parseWordpress({}), []);
  assertEquals(wordpressRequest("q").key, undefined);
});

Deno.test("urlscan: queries, parse, paging; search only", async () => {
  assertEquals(urlscanTitleQuery('Mira "Testwala"'), 'page.title:"Mira  Testwala" AND date:>now-1d');
  assertEquals(urlscanDomainQuery("Scam.Example.com"), "page.domain:scam.example.com");
  assertThrows(() => urlscanDomainQuery("a b"), SourceError);
  const req = urlscanRequest("q", "123,abc");
  assertEquals(req.method, "GET");
  assertEquals(req.key?.header, "API-Key");
  assert(req.url.startsWith("https://urlscan.io/api/v1/search/"));
  const body = {
    has_more: true,
    results: [
      { task: { url: "https://bit.example/x", time: "2026-11-24T01:00:00.000Z" }, page: { url: "https://lander.example.net/p", domain: "lander.example.net", title: "Offer", ip: "203.0.113.5", asn: "AS64500", country: "IN" }, sort: [1764000000000, "abc"] },
      { task: { url: "https://same.example.org/" }, page: { url: "https://same.example.org/" }, sort: [1, "z"] },
    ],
  };
  assertEquals(urlscanNext(body), "1,z");
  assertEquals(urlscanNext({ has_more: false, results: [] }), null);
  const c = parseUrlscan(body);
  assertEquals(c[0].url, "https://lander.example.net/p");
  assertEquals(c[0].page_url, "https://bit.example/x");
  assertEquals(c[0].tags, ["redirected"]);
  assertEquals(c[0].snippet, "lander.example.net · 203.0.113.5 · AS64500 · IN · redirected off-domain");
  assertEquals(c[1].tags, undefined);
  mockOnce(body);
  assertEquals((await urlscanSearch("q")).candidates.length, 2);
});

Deno.test("fishaudio: request and parse keep no uploader", async () => {
  const req = fishAudioRequest({ title: "Mira Testwala", page: 2 });
  assertEquals(req.key?.prefix, "Bearer ");
  assertEquals(new URL(req.url).searchParams.get("page_number"), "2");
  assertEquals(new URL(fishAudioRequest({ language: "hi" }).url).searchParams.get("language"), "hi");
  const body = {
    total: 250,
    items: [
      { _id: "0123456789abcdef0123456789abcdef", title: "Voice", description: "desc", tags: ["hindi"], task_count: 9, created_at: "2026-11-23T00:00:00Z", visibility: "public", author: { nickname: "x" }, cover_image: "c.png", samples: [{ audio: "a.mp3" }] },
      { _id: "fedcba9876543210fedcba9876543210", title: "Gone", dmca_taken_down: true },
      { _id: "not-hex" },
      { _id: "00000000000000000000000000000001", visibility: "private" },
    ],
  };
  const c = parseFishAudio(body);
  assertEquals(c.length, 2);
  assertEquals(c[0].url, "https://fish.audio/m/0123456789abcdef0123456789abcdef");
  assertEquals(c[0].snippet, "desc · hindi · uses 9 · created 2026-11-23");
  assertEquals(c[0].handle_norm, undefined);
  assert(!JSON.stringify(c).includes("mp3") && !JSON.stringify(c).includes("c.png"));
  assertEquals(c[1].tags, ["voice_model", "taken_down"]);
  mockOnce(body);
  assertEquals((await fishAudioList({ title: "x", page: 2 })).next, 3);
  mockOnce(body);
  assertEquals((await fishAudioList({ title: "x", page: 3 })).next, null);
});

Deno.test("vision: reference photos only, cap fits the free tier", async () => {
  assert(VISION_DAILY_CAP * 31 <= VISION_MONTHLY_FREE_UNITS);
  const refs = ["https://upload.wikimedia.org/a.jpg"];
  assertThrows(() => visionRequest("https://found.example.com/x.jpg", refs), SourceError, "not_reference_photo");
  assertThrows(() => visionRequest("http://upload.wikimedia.org/a.jpg", ["http://upload.wikimedia.org/a.jpg"]), SourceError, "bad_image_uri");
  const req = visionRequest(refs[0], refs);
  assertEquals(req.key?.header, "x-goog-api-key");
  assert(!req.url.includes("key="));
  const body = {
    responses: [{
      webDetection: {
        bestGuessLabels: [{ label: "actress" }],
        pagesWithMatchingImages: [
          { url: "https://news.example.in/a", pageTitle: "<b>A</b>", fullMatchingImages: [{ url: "https://news.example.in/a.jpg" }] },
          { url: "https://edit.example.com/b", partialMatchingImages: [{ url: "https://edit.example.com/b.jpg" }] },
        ],
        fullMatchingImages: [{ url: "https://news.example.in/a.jpg" }, { url: "https://cdn.example.org/c.jpg" }],
        partialMatchingImages: [{ url: "https://cdn.example.org/d.jpg" }],
        visuallySimilarImages: [{ url: "https://other.example.com/e.jpg" }],
      },
    }],
  };
  const c = parseVision(body);
  assertEquals(c.map((x) => [x.url, x.page_url, x.tags?.[0]]), [
    ["https://news.example.in/a", "https://news.example.in/a", "full_match"],
    ["https://edit.example.com/b", "https://edit.example.com/b", "partial_match"],
    ["https://cdn.example.org/c.jpg", null, "full_match"],
    ["https://cdn.example.org/d.jpg", null, "partial_match"],
  ]);
  assertEquals(c[0].title, "A");
  assertEquals(c[0].snippet, "full match · actress");
  assertThrows(() => parseVision({ responses: [{ error: { code: 3 } }] }), SourceError, "vision_error");
  mockOnce(body);
  assertEquals((await visionWebDetection(refs[0], refs)).length, 4);
});

Deno.test("account clients need their key in live mode", async () => {
  Deno.env.set("LG_MODE", "live");
  const saved = Deno.env.get("URLSCAN_API_KEY");
  Deno.env.delete("URLSCAN_API_KEY");
  try {
    await assertRejects(() => urlscanSearch("q"), SourceError, "missing_key");
  } finally {
    Deno.env.set("LG_MODE", "mock");
    if (saved) Deno.env.set("URLSCAN_API_KEY", saved);
    setOpenMock(null);
  }
});

Deno.test("credentials travel in headers only: never in a URL, body, error or fixture", async () => {
  const keys: Record<string, string> = {
    GOOGLE_CLOUD_VISION_API_KEY: "vision-secret-123",
    URLSCAN_API_KEY: "urlscan-secret-456",
    FISH_AUDIO_API_KEY: "fish-secret-789",
    HF_TOKEN: "hf-secret-000",
  };
  const saved = Object.fromEntries(Object.keys(keys).map((k) => [k, Deno.env.get(k)]));
  const dir = await Deno.makeTempDir();
  const realFetch = globalThis.fetch;
  const seen: { url: string; headers: Headers; body: string }[] = [];
  globalThis.fetch = (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), headers: new Headers(init?.headers), body: String(init?.body ?? "") });
    return Promise.resolve(new Response("{}", { status: 200 }));
  };
  try {
    for (const [k, v] of Object.entries(keys)) Deno.env.set(k, v);
    Deno.env.set("LG_FIXTURES_DIR", dir + "/");
    Deno.env.set("LG_MODE", "record");
    const refs = ["https://upload.wikimedia.org/a.jpg"];
    await visionWebDetection(refs[0], refs);
    await urlscanSearch(urlscanTitleQuery("Mira Testwala"));
    await fishAudioList({ title: "Mira Testwala" });
    await hfRepoSearch("mira-testwala");
    assertEquals(seen.length, 4);
    const secrets = Object.values(keys);
    for (const s of seen) {
      for (const secret of secrets) {
        assert(!s.url.includes(secret), "key in URL");
        assert(!s.body.includes(secret), "key in body");
      }
      assert(!new URL(s.url).searchParams.has("key"));
    }
    assertEquals(seen[0].headers.get("x-goog-api-key"), keys.GOOGLE_CLOUD_VISION_API_KEY);
    assertEquals(seen[1].headers.get("api-key"), keys.URLSCAN_API_KEY);
    assertEquals(seen[2].headers.get("authorization"), `Bearer ${keys.FISH_AUDIO_API_KEY}`);
    assertEquals(seen[3].headers.get("authorization"), `Bearer ${keys.HF_TOKEN}`);
    // Saved fixtures hold the request without any credential.
    for await (const src of Deno.readDir(dir)) {
      for await (const f of Deno.readDir(`${dir}/${src.name}`)) {
        const text = await Deno.readTextFile(`${dir}/${src.name}/${f.name}`);
        for (const secret of secrets) assert(!text.includes(secret), "key in fixture");
      }
    }
    // A key that somehow ends up in the URL is refused before any request is sent.
    Deno.env.set("URLSCAN_API_KEY", "leaky");
    const err = await assertRejects(() => urlscanSearch("page.title:leaky"), SourceError, "key_in_request");
    assert(!err.message.includes("leaky"));
    assertEquals(seen.length, 4);
  } finally {
    globalThis.fetch = realFetch;
    Deno.env.set("LG_MODE", "mock");
    Deno.env.delete("LG_FIXTURES_DIR");
    for (const [k, v] of Object.entries(saved)) v === undefined ? Deno.env.delete(k) : Deno.env.set(k, v);
    await Deno.remove(dir, { recursive: true });
  }
});
