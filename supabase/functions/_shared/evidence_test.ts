import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import {
  canonicalJson, httpDateToIso, isCaptureStatus, judgeLive, looksGone, manifestInput, parseRdap,
  parseYoutubeStatus, pdqBitsToHex, type ProbeResult, registrableDomain, sha256Hex, youtubeId, youtubeLive,
  youtubeLookup, type YoutubeVideo,
} from "./evidence.ts";
import { setMock } from "./sources/fixtures.ts";

const probeResult = (o: Partial<ProbeResult> = {}): ProbeResult => ({
  requested_url: "https://example.com/a", final_url: "https://example.com/a", status: 200, method: "GET",
  headers: { date: null, server: null, "content-type": "text/html", "content-length": null, "last-modified": null, etag: null },
  captured_at: "2026-11-23T10:00:00.000Z", error: null, page: { title: "A page", description: null, text: "Hello" },
  body_sha256: null, truncated: false, ...o,
});

Deno.test("canonicalJson sorts keys at every level and drops undefined", () => {
  assertEquals(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: null }, u: undefined }), '{"a":{"c":null,"d":[1,{"y":2,"z":1}]},"b":1}');
  assertEquals(canonicalJson({ a: 1, b: 2 }), canonicalJson({ b: 2, a: 1 }));
  assertEquals(canonicalJson(new Date("2026-11-23T00:00:00Z")), '"2026-11-23T00:00:00.000Z"');
});

Deno.test("sha256Hex matches the standard test vector", async () => {
  assertEquals(await sha256Hex("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

Deno.test("pdqBitsToHex converts 256 bits to 64 hex digits and rejects bad input", () => {
  assertEquals(pdqBitsToHex("1010".repeat(64)), "a".repeat(64));
  assertEquals(pdqBitsToHex("0001" + "0".repeat(252)), "1" + "0".repeat(63));
  assertEquals(pdqBitsToHex("101"), null);
  assertEquals(pdqBitsToHex(null), null);
});

Deno.test("manifestInput joins hashes in order, then the DB time", () => {
  assertEquals(manifestInput(["aa", "bb"], "2026-11-23T10:00:00Z"), "aa\nbb\n2026-11-23T10:00:00Z");
});

Deno.test("registrableDomain handles subdomains and two-level country domains", () => {
  assertEquals(registrableDomain("m.blog.example.com"), "example.com");
  assertEquals(registrableDomain("news.example.co.in"), "example.co.in");
  assertEquals(registrableDomain("example.in"), "example.in");
  assertEquals(registrableDomain("a.b.example.io"), "example.io");
});

Deno.test("httpDateToIso", () => {
  assertEquals(httpDateToIso("Mon, 23 Nov 2026 10:00:00 GMT"), "2026-11-23T10:00:00.000Z");
  assertEquals(httpDateToIso("not a date"), null);
  assertEquals(httpDateToIso(null), null);
});

Deno.test("parseRdap finds registrar, dates and the registrar's abuse contact", () => {
  const j = {
    status: ["client transfer prohibited"],
    events: [
      { eventAction: "registration", eventDate: "2026-10-01T00:00:00Z" },
      { eventAction: "expiration", eventDate: "2027-10-01T00:00:00Z" },
    ],
    entities: [{
      roles: ["registrar"],
      vcardArray: ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", "Example Registrar"]]],
      entities: [{
        roles: ["abuse"],
        vcardArray: ["vcard", [["email", {}, "text", "Abuse@Registrar.Example"], ["tel", {}, "uri", "tel:+1.5555550100"]]],
      }],
    }],
  };
  const r = parseRdap("example.com", "https://rdap.org/domain/example.com", j);
  assertEquals(r.registrar, "Example Registrar");
  assertEquals(r.registered, "2026-10-01T00:00:00Z");
  assertEquals(r.expires, "2027-10-01T00:00:00Z");
  assertEquals(r.abuse_email, "abuse@registrar.example");
  assertEquals(r.abuse_phone, "+1.5555550100");
  assertEquals(r.status, ["client transfer prohibited"]);
  assertEquals(parseRdap("x.com", "s", {}).registrar, null);
});

Deno.test("looksGone spots soft-404 pages", () => {
  assert(looksGone({ title: "Video unavailable", text: "" }));
  assert(looksGone({ title: "Instagram", text: "Sorry, this page isn't available. The link may be broken." }));
  assert(looksGone({ title: null, text: "Account suspended" }));
  assert(!looksGone({ title: "Official page", text: "Welcome" }));
  assert(!looksGone(null));
});

Deno.test("judgeLive: status codes", () => {
  assertEquals(judgeLive(probeResult(), null).state, "live");
  assertEquals(judgeLive(probeResult({ status: 404 }), null), { state: "down", reason: "http_404" });
  assertEquals(judgeLive(probeResult({ status: 410 }), null).state, "down");
  assertEquals(judgeLive(probeResult({ status: 451 }), null).state, "down");
  assertEquals(judgeLive(probeResult({ status: 403 }), null).state, "unknown");
  assertEquals(judgeLive(probeResult({ status: 429 }), null).state, "unknown");
  assertEquals(judgeLive(probeResult({ status: 503 }), null).state, "unknown");
  assertEquals(judgeLive(probeResult({ status: 0, error: "timeout" }), null), { state: "unknown", reason: "timeout" });
});

Deno.test("judgeLive: soft 404, login wall and replaced images", () => {
  assertEquals(judgeLive(probeResult({ page: { title: "Page not found", description: null, text: "" } }), null).reason, "soft_404");
  assertEquals(judgeLive(probeResult({ final_url: "https://www.instagram.com/accounts/login/?next=x" }), null).reason, "login_wall");
  const img = (sha: string, truncated = false) =>
    probeResult({
      headers: { ...probeResult().headers, "content-type": "image/jpeg" }, page: null, body_sha256: sha, truncated,
    });
  assertEquals(judgeLive(img("a".repeat(64)), "A".repeat(64)).state, "live");
  assertEquals(judgeLive(img("b".repeat(64)), "a".repeat(64)), { state: "down", reason: "content_changed" });
  assertEquals(judgeLive(img("b".repeat(64), true), "a".repeat(64)).state, "live"); // cut short: can't compare
  assertEquals(judgeLive(img("b".repeat(64)), null).state, "live");
});

// ------------------------------------------------------------------ captures and YouTube

Deno.test("isCaptureStatus: only statuses that prove the content's state", () => {
  for (const s of [200, 204, 301, 304, 404, 410, 451]) assert(isCaptureStatus(s), String(s));
  for (const s of [0, 400, 401, 403, 405, 429, 500, 502, 503]) assert(!isCaptureStatus(s), String(s));
});

Deno.test("youtubeId: watch, short, live, embed and youtu.be links", () => {
  assertEquals(youtubeId("https://www.youtube.com/watch?v=abcDEF12345&t=3"), "abcDEF12345");
  assertEquals(youtubeId("https://m.youtube.com/shorts/abcDEF12345"), "abcDEF12345");
  assertEquals(youtubeId("https://youtu.be/abcDEF12345?si=x"), "abcDEF12345");
  assertEquals(youtubeId("https://www.youtube.com/embed/abcDEF12345"), "abcDEF12345");
  assertEquals(youtubeId("https://www.youtube.com/@somechannel"), null);
  assertEquals(youtubeId("https://example.com/watch?v=abcDEF12345"), null);
  assertEquals(youtubeId("not a url"), null);
});

Deno.test("parseYoutubeStatus: returned videos are found; missing ids are not", () => {
  const m = parseYoutubeStatus({
    items: [{
      id: "aaaaaaaaaaa",
      snippet: { title: "T", channelTitle: "C", channelId: "UC1", publishedAt: "2026-11-01T00:00:00Z" },
      status: { privacyStatus: "public", uploadStatus: "processed" },
    }],
  }, ["aaaaaaaaaaa", "bbbbbbbbbbb"]);
  assertEquals(m.get("aaaaaaaaaaa")!.found, true);
  assertEquals(m.get("aaaaaaaaaaa")!.channel_id, "UC1");
  assertEquals(m.get("aaaaaaaaaaa")!.privacy_status, "public");
  assertEquals(m.get("bbbbbbbbbbb")!.found, false);
});

Deno.test("youtubeLive: public or unlisted is live; missing, private or rejected is down", () => {
  const v = (o: Partial<YoutubeVideo>): YoutubeVideo => ({
    id: "x", found: true, title: null, channel_title: null, channel_id: null, published_at: null,
    privacy_status: "public", upload_status: "processed", ...o,
  });
  assertEquals(youtubeLive(v({})).state, "live");
  assertEquals(youtubeLive(v({ privacy_status: "unlisted" })).state, "live");
  assertEquals(youtubeLive(v({ privacy_status: "private" })).state, "down");
  assertEquals(youtubeLive(v({ found: false })), { state: "down", reason: "youtube_not_found" });
  assertEquals(youtubeLive(v({ upload_status: "rejected" })).state, "down");
});

Deno.test("youtubeLookup: one videos.list call (snippet,status) for all ids; errors never throw", async () => {
  const prev = Deno.env.get("LG_MODE");
  Deno.env.set("LG_MODE", "mock");
  try {
    const calls: string[] = [];
    setMock((req) => {
      calls.push(req.url);
      return { items: [{ id: "aaaaaaaaaaa", snippet: {}, status: { privacyStatus: "public" } }] };
    });
    const r = await youtubeLookup(["aaaaaaaaaaa", "bbbbbbbbbbb", "aaaaaaaaaaa"]);
    assertEquals(calls.length, 1);
    const u = new URL(calls[0]);
    assertEquals(u.searchParams.get("part"), "snippet,status");
    assertEquals(u.searchParams.get("id"), "aaaaaaaaaaa,bbbbbbbbbbb");
    assert(r.ok && r.videos.get("bbbbbbbbbbb")!.found === false);
    setMock(() => {
      throw new Error("http_403");
    });
    assertEquals(await youtubeLookup(["aaaaaaaaaaa"]), { ok: false, error: "http_403" });
  } finally {
    setMock(null);
    if (prev === undefined) Deno.env.delete("LG_MODE");
    else Deno.env.set("LG_MODE", prev);
  }
});
