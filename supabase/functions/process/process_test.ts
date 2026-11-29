import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1.0.13";
import type postgres from "npm:postgres@3.4.5";
import { DEFAULT_SETTINGS } from "../_shared/settings.ts";
import type { ItemRow } from "../_shared/types.ts";
import { analyze, ANALYZE_CONCURRENCY, describeVerdict, hasIdentitySignal } from "./analyze.ts";
import { setMockTransport } from "../_shared/claude.ts";
import { afterJoin, caseCategory, groupsBySite } from "./clusterer.ts";
import { type Ctx, isAllowlisted } from "./common.ts";
import { gateInput } from "./gatekeeper.ts";
import { extractPage } from "../_shared/html.ts";
import { classFor } from "./sifter.ts";
import { combineFrames, describeImage, framesFor, hexToBits, isRetryable, otherFaces, verify, VERIFY_BATCH, youtubeId } from "./verifier.ts";
import { STEPS } from "./run.ts";

// Made-up name for tests only; set before anything builds the redactor.
Deno.env.set("SUBJECT_NAME_VARIANTS", JSON.stringify(["Mira Testwala"]));

const item = (o: Partial<ItemRow> = {}): ItemRow => ({
  id: "00000000-0000-0000-0000-000000000001", url: "https://example.com/p", url_norm: "example.com/p",
  page_url: "https://example.com/p", image_url: null, domain: "example.com", platform: null, handle_norm: null,
  source: "serper_web", query_id: null, title: null, snippet: null, text_excerpt: null, name_match: false,
  stage: "gate", drop_reason: null, attempts: 1, lease_until: null, sha256: null, pdq: null, pdq_quality: null,
  width: null, height: null, nsfw_label: null, nsfw_score: null, face_count: 0, face_sim: null, face_band: "none",
  other_faces: 0, pdq_match_item_id: null, pdq_match_dist: null, pdq_match_case_id: null, pdq_match_confirmed: null,
  domain_class: "unknown", llm_verdict: null, route: null, rules_fired: null, gate_version: null, gated_at: null,
  case_id: null, live_state: "unknown", down_since: null, live_checks: 0, last_checked_at: null,
  first_seen_at: new Date(), updated_at: new Date(), error: null,
  ...o,
});

Deno.test("extractPage: title, description, og:image (absolute), text without scripts", () => {
  const html = `<html><head><title> Fan &amp; page </title>
    <meta name="description" content="Official page. DM for collabs">
    <meta content="/img/a.jpg" property="og:image">
    <script>var secret = "x"</script><style>.a{}</style></head>
    <body><h1>Hello</h1><!-- hidden --><p>World &#8212; now</p></body></html>`;
  const p = extractPage(html, "https://site.example/page");
  assertEquals(p.title, "Fan & page");
  assertEquals(p.description, "Official page. DM for collabs");
  assertEquals(p.og_image, "https://site.example/img/a.jpg");
  assertEquals(p.text, "Official page. DM for collabs Hello World — now");
  assertFalse(p.text.includes("secret"));
});

Deno.test("extractPage: rejects non-http og:image, caps the excerpt", () => {
  const p = extractPage(`<meta property="og:image" content="javascript:alert(1)"><p>${"a ".repeat(3000)}</p>`, "https://x.example/");
  assertEquals(p.og_image, null);
  assertEquals(p.text.length, 2000);
});

Deno.test("classFor: table, parent domains, platform fallback", () => {
  const m = new Map([["news.example", "news" as const], ["instagram.com", "social" as const]]);
  assertEquals(classFor("m.news.example", m, null), "news");
  assertEquals(classFor("instagram.com", m, "instagram"), "social");
  assertEquals(classFor("youtube.com", m, "youtube"), "video");
  assertEquals(classFor("random.example", m, null), "unknown");
  for (const d of ["site.xxx", "m.videos.porn", "SHOP.SEX", "x.adult", "x.adult."]) assertEquals(classFor(d, m, null), "adult", d);
  assertEquals(classFor("xxx.example", m, null), "unknown"); // only the TLD counts
  assertEquals(classFor("adult.other.example", m, null), "unknown");
});

Deno.test("isAllowlisted: account needs platform + handle; domain covers subdomains", () => {
  const list = [
    { platform: "instagram", handle_norm: "official.handle", domain: null },
    { platform: null, handle_norm: null, domain: "studio.example" },
  ];
  assert(isAllowlisted({ platform: "instagram", handle_norm: "official.handle", domain: "instagram.com" }, list));
  assertFalse(isAllowlisted({ platform: "x", handle_norm: "official.handle", domain: "x.com" }, list));
  assertFalse(isAllowlisted({ platform: "instagram", handle_norm: "other", domain: "instagram.com" }, list));
  assert(isAllowlisted({ platform: null, handle_norm: null, domain: "blog.studio.example" }, list));
  assertFalse(isAllowlisted({ platform: null, handle_norm: null, domain: "notstudio.example" }, list));
});

Deno.test("hexToBits and otherFaces", () => {
  const bits = hexToBits("f0" + "0".repeat(62))!;
  assertEquals(bits.length, 256);
  assert(bits.startsWith("11110000"));
  assertEquals(hexToBits("xyz"), null);
  assertEquals(otherFaces([], 0.3), 0);
  assertEquals(otherFaces([0.7], 0.3), 0);
  assertEquals(otherFaces([0.7, 0.1], 0.3), 1);
  assertEquals(otherFaces([0.1, 0.2], 0.3), 2); // no face is Subject A: all are others
});

Deno.test("hasIdentitySignal mirrors gate rule R2", () => {
  assertFalse(hasIdentitySignal(item(), 31));
  assert(hasIdentitySignal(item({ name_match: true }), 31));
  assert(hasIdentitySignal(item({ face_band: "weak" }), 31));
  assert(hasIdentitySignal(item({ pdq_match_dist: 20 }), 31));
  assertFalse(hasIdentitySignal(item({ pdq_match_dist: 40 }), 31));
  assert(hasIdentitySignal(item({ tags: ["voice_model"] }), 31)); // AI models always get an AI reading
});

Deno.test("gateInput: PDQ match needs distance and quality; confirmed comes from the case", () => {
  const s = { pdq: DEFAULT_SETTINGS.pdq };
  const i = item({ pdq_match_dist: 8, pdq_quality: 90, pdq_match_case_id: "c1", llm_verdict: { category: "morph" } });
  assertEquals(gateInput(i, s, [], true).pdq_confirmed_match, true);
  assertEquals(gateInput(i, s, [], false).pdq_confirmed_match, false);
  assertEquals(gateInput({ ...i, pdq_quality: 20 }, s, [], true).pdq_match, false);
  assertEquals(gateInput(i, s, [], true).llm, null); // incomplete verdict -> treated as missing
});

Deno.test("afterJoin: case stage transitions", () => {
  assertEquals(afterJoin({ stage: "removed", confirmed: true }, false), { stage: "evidence", reopen: true, supersede: true });
  assertEquals(afterJoin({ stage: "staged", confirmed: true }, true), { stage: "evidence", reopen: false, supersede: true });
  assertEquals(afterJoin({ stage: "staged", confirmed: true }, false).stage, "staged");
  assertEquals(afterJoin({ stage: "review", confirmed: false }, true).stage, "evidence");
  assertEquals(afterJoin({ stage: "review", confirmed: false }, false).stage, "review");
  assertEquals(afterJoin({ stage: "review", confirmed: true }, true).stage, "review"); // checker failure stays in review
  assertEquals(afterJoin({ stage: "evidence", confirmed: true }, true).stage, "evidence");
});

/** Fake SQL that returns claimed items for claim_items and records every other statement. */
function fakeSql(claimed: ItemRow[]) {
  const log: string[] = [];
  const fn = (strings: TemplateStringsArray, ..._v: unknown[]) => {
    const q = strings.join("?").replace(/\s+/g, " ").trim();
    log.push(q);
    return Promise.resolve(q.includes("claim_items") ? claimed : []);
  };
  return { sql: fn as unknown as postgres.Sql, log };
}

Deno.test("verify: missing WORKER_URL releases image items, never errors them; no-image items move on", async () => {
  const { sql, log } = fakeSql([item({ image_url: "https://img.example/a.jpg" }), item({ id: "00000000-0000-0000-0000-000000000002" })]);
  const ctx: Ctx = { sql, settings: DEFAULT_SETTINGS, deadline: Date.now() + 60_000 };
  const out = await verify(ctx, { url: undefined, token: undefined });
  assertEquals(out.released, 1);
  assertEquals(out.no_image, 1);
  assert(log.some((q) => q.startsWith("update item set lease_until = null, attempts = greatest(attempts - 1, 0)")));
  assertFalse(log.some((q) => q.includes("'error'")));
});

Deno.test("verify: worker outage releases items", async () => {
  const { sql, log } = fakeSql([item({ image_url: "https://img.example/a.jpg" })]);
  const ctx: Ctx = { sql, settings: DEFAULT_SETTINGS, deadline: Date.now() + 60_000 };
  const out = await verify(ctx, { url: "https://worker.example", token: "t", post: () => Promise.reject(new Error("down")) });
  assertEquals(out.released, 1);
  assert(log.some((q) => q.includes("attempts = greatest(attempts - 1, 0)")));
});

Deno.test("isRetryable: worker error codes", () => {
  for (const c of ["http_429", "http_500", "http_503", "timeout", "fetch_failed", "dns_failed"]) assert(isRetryable(c), c);
  for (const c of ["blocked_address", "http_404", "http_403", "not_image", "too_small", "too_large", "bad_url", "decode_failed", null]) {
    assertFalse(isRetryable(c), String(c));
  }
});

Deno.test("verify: retryable item errors are released, final ones continue without image signals", async () => {
  const a = item({ id: "00000000-0000-0000-0000-00000000000a", image_url: "https://img.example/a.jpg" });
  const b = item({ id: "00000000-0000-0000-0000-00000000000b", image_url: "https://img.example/b.jpg" });
  const old = item({ id: "00000000-0000-0000-0000-00000000000c", image_url: "https://img.example/c.jpg", first_seen_at: new Date(Date.now() - 3 * 86400_000) });
  const { sql, log } = fakeSql([a, b, old]);
  const ctx: Ctx = { sql, settings: DEFAULT_SETTINGS, deadline: Date.now() + 60_000 };
  const out = await verify(ctx, {
    url: "https://worker.example", token: "t",
    post: () => Promise.resolve({ results: [
      { id: `${a.id}:0`, ok: false, error: "http_503" },
      { id: `${b.id}:0`, ok: false, error: "not_image" },
      { id: `${old.id}:0`, ok: false, error: "timeout" }, // retried for too long: final
    ] }),
  });
  assertEquals(out.released, 1);
  assertEquals(out.verified, 2);
  assertEquals(log.filter((q) => q.includes("error = ?") && q.includes("stage = 'analyze'")).length, 2);
});

function analystSql(claimed: ItemRow[]) {
  const log: string[] = [];
  const fn = (strings: TemplateStringsArray, ..._v: unknown[]) => {
    const q = strings.join("?").replace(/\s+/g, " ").trim();
    log.push(q);
    if (q.includes("claim_items")) return Promise.resolve(claimed);
    if (q.includes("claude_daily_cap_usd")) return Promise.resolve([{ spent: 0, cap: 5 }]);
    return Promise.resolve([]);
  };
  (fn as unknown as { json: (v: unknown) => unknown }).json = (v) => v;
  return { sql: fn as unknown as postgres.Sql, log };
}
const verdictMsg = () => ({
  id: "m", type: "message", role: "assistant", model: "claude-haiku-5-5", stop_sequence: null, stop_reason: "end_turn",
  usage: { input_tokens: 500, output_tokens: 100 },
  content: [{ type: "text", text: JSON.stringify({
    category: "news", is_news: true, is_parody_or_fan: false, is_commentary: false, minor_risk: false,
    first_person_bio: false, claims_official: false, recommendation: "reject", confidence: "high", reasons: ["ok"],
  }) }],
});

Deno.test("analyze: up to 4 Claude calls in flight; whole batch handled", async () => {
  Deno.env.set("LG_MODE", "mock");
  Deno.env.set("SUBJECT_NAME_VARIANTS", JSON.stringify(["Mira Testwala"]));
  const items = Array.from({ length: 24 }, (_, i) => item({ id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`, name_match: true, stage: "analyze" }));
  let inFlight = 0, peak = 0;
  setMockTransport(async () => {
    peak = Math.max(peak, ++inFlight);
    await new Promise((r) => setTimeout(r, 5));
    inFlight--;
    return verdictMsg() as never;
  });
  const { sql } = analystSql(items);
  const out = await analyze({ sql, settings: DEFAULT_SETTINGS, deadline: Date.now() + 100_000 });
  assertEquals(out.analysed, 24);
  assertEquals(peak, ANALYZE_CONCURRENCY);
  setMockTransport(null);
});

Deno.test("analyze: a rate limit stops new calls and releases the rest; low time left releases all", async () => {
  Deno.env.set("LG_MODE", "mock");
  const items = Array.from({ length: 12 }, (_, i) => item({ id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`, name_match: true, stage: "analyze" }));
  const { APIError } = (await import("npm:@anthropic-ai/sdk@1.12.0")).default;
  setMockTransport(() => Promise.reject(APIError.generate(529, { type: "error", error: { type: "overloaded_error", message: "x" } }, "x", new Headers())));
  const { sql } = analystSql(items);
  const out = await analyze({ sql, settings: DEFAULT_SETTINGS, deadline: Date.now() + 100_000 });
  assertEquals(out.analysed, 0);
  assertEquals(out.failed, 0);
  assertEquals(out.waiting, 12);
  const late = analystSql(items);
  const out2 = await analyze({ sql: late.sql, settings: DEFAULT_SETTINGS, deadline: Date.now() + 20_000 });
  assertEquals(out2.waiting, 12);
  setMockTransport(null);
});

Deno.test("run order drains from the end: cluster, gate, analyze, verify, sift", () => {
  assertEquals(Object.keys(STEPS), ["cluster", "gate", "analyze", "verify", "sift"]);
});

Deno.test("verify: at most 2 worker calls of 8 images (in parallel); a timeout releases those items uncounted", async () => {
  const items = Array.from({ length: 20 }, (_, i) =>
    item({ id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`, image_url: `https://img.example/${i}.jpg` }));
  const sizes: number[] = [];
  const timeouts: number[] = [];
  const { sql } = fakeSql(items);
  const ctx: Ctx = { sql, settings: DEFAULT_SETTINGS, deadline: Date.now() + 90_000 };
  const out = await verify(ctx, {
    url: "https://worker.example", token: "t",
    post: (_u, _t, body, timeoutMs) => {
      const b = body as { items: { id: string }[] };
      sizes.push(b.items.length);
      timeouts.push(timeoutMs);
      return Promise.resolve({ results: b.items.map((x) => ({ id: x.id, ok: false, error: "not_image" })) });
    },
  });
  assertEquals(sizes, [VERIFY_BATCH, VERIFY_BATCH]);
  assert(timeouts.every((t) => t <= 35_000));
  assertEquals(out.verified, 16);
  assertEquals(out.released, 4);

  const slow = fakeSql(items.slice(0, 16));
  let calls = 0;
  const out2 = await verify({ sql: slow.sql, settings: DEFAULT_SETTINGS, deadline: Date.now() + 90_000 }, {
    url: "https://worker.example", token: "t",
    post: () => {
      calls++;
      return Promise.reject(new DOMException("timed out", "TimeoutError"));
    },
  });
  assertEquals(calls, 2); // both batches were already in flight
  assertEquals(out2.released, 16);
  assertEquals(out2.failed, 0);
});

Deno.test("per-item trail texts: image and verdict descriptions, redacted, no links", () => {
  assertEquals(describeImage("certain", 0.7123, 1, "safe", null), "Face certain (0.71), 1 face, NSFW safe");
  assertEquals(describeImage("none", null, 0, null, 6), "No face found, NSFW unknown; near-copy of a case image (distance 6)");
  Deno.env.set("SUBJECT_NAME_VARIANTS", JSON.stringify(["Mira Testwala"]));
  const v = {
    category: "impersonation", is_news: false, is_parody_or_fan: false, is_commentary: false, minor_risk: false,
    first_person_bio: true, claims_official: true, recommendation: "escalate", confidence: "medium",
    reasons: ["Bio says it is Mira Testwala's page, see https://example.com/x"],
  } as const;
  const d = describeVerdict({ ...v, reasons: [...v.reasons] });
  assert(d.startsWith("Impersonation? Escalate (medium): "), d);
  assertFalse(/mira|testwala|https?:/i.test(d), d);
});

Deno.test("g4: adult-site items are never sent to the worker; A5 cases are intimate", async () => {
  const adult = item({ id: "00000000-0000-0000-0000-0000000000ad", image_url: "https://img.example/x.jpg", domain_class: "adult" });
  const normal = item({ id: "00000000-0000-0000-0000-0000000000b1", image_url: "https://img.example/y.jpg", domain_class: "news" });
  const { sql, log } = fakeSql([adult, normal]);
  const sent: string[] = [];
  const out = await verify({ sql, settings: DEFAULT_SETTINGS, deadline: Date.now() + 90_000 }, {
    url: "https://worker.example", token: "t",
    post: (_u, _t, body) => {
      const b = body as { items: { id: string }[] };
      sent.push(...b.items.map((x) => x.id));
      return Promise.resolve({ results: b.items.map((x) => ({ id: x.id, ok: false, error: "not_image" })) });
    },
  });
  assertEquals(sent, [`${normal.id}:0`]);
  assertEquals(out.adult_skipped, 1);
  assert(log.some((q) => q.includes("insert into event")));
  assertEquals(caseCategory({ llm_verdict: { category: "unknown" }, rules_fired: ["A5"] }), "synthetic_ncii");
  assertEquals(caseCategory({ llm_verdict: { category: "morph" }, rules_fired: ["A5"] }), "synthetic_ncii"); // incomplete verdict
  const morph = { category: "morph", is_news: false, is_parody_or_fan: false, is_commentary: false, minor_risk: false,
    first_person_bio: false, claims_official: false, recommendation: "escalate", confidence: "low", reasons: [] };
  assertEquals(caseCategory({ llm_verdict: morph, rules_fired: ["A5"] }), "morph");
  assertEquals(caseCategory({ llm_verdict: { ...morph, category: "news" }, rules_fired: ["R3"] }), "news");
});

Deno.test("YouTube frames: main thumbnail, hqdefault fallback for maxres, hq1-3 auto-frames", () => {
  const yt = { platform: "youtube", url: "https://youtube.com/watch?v=abcdefghijk", page_url: null };
  assertEquals(youtubeId("https://youtu.be/abcdefghijk"), "abcdefghijk");
  assertEquals(youtubeId("https://www.youtube.com/shorts/abcdefghijk"), "abcdefghijk");
  assertEquals(youtubeId("https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg"), "abcdefghijk");
  const hq = framesFor({ ...yt, image_url: "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg" });
  assertEquals(hq.map((f) => f.key), ["0", "f1", "f2", "f3"]);
  assertEquals(hq[3].url, "https://i.ytimg.com/vi/abcdefghijk/hq3.jpg");
  const maxres = framesFor({ ...yt, image_url: "https://i.ytimg.com/vi/abcdefghijk/maxresdefault.jpg" });
  assertEquals(maxres.map((f) => `${f.key}:${f.role}`), ["0:main", "m:alt", "f1:frame", "f2:frame", "f3:frame"]);
  assertEquals(maxres[1].url, "https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg");
  assertEquals(framesFor({ platform: "instagram", url: "https://instagram.com/x", page_url: null, image_url: "https://cdn.example/a.jpg" }).length, 1);
});

Deno.test("combineFrames: best face frame, its other faces, worst NSFW, hashes from main or its fallback", () => {
  const r = (o: Partial<WorkerResultLike>) => ({ id: "x", ok: true, error: null, ...o });
  const c = combineFrames([
    { role: "main", r: r({ sha256: "m", pdq: "p", nsfw: { label: "safe", score: 0.1 } }), sims: [0.2] },
    { role: "frame", r: r({ nsfw: { label: "suggestive", score: 0.6 } }), sims: [0.71, 0.1, 0.05] },
    { role: "frame", r: r({ nsfw: { label: "safe", score: 0.0 } }), sims: [0.5] },
    { role: "frame", r: { id: "x", ok: false, error: "http_404" }, sims: [] },
  ], 0.3);
  assertEquals(c.face_sim, 0.71);
  assertEquals(c.face_count, 3);
  assertEquals(c.other_faces, 2);
  assertEquals(c.nsfw, { label: "suggestive", score: 0.6 });
  assertEquals(c.hashes?.sha256, "m");
  assertEquals(c.frames_ok, 3);
  // main thumbnail missing (maxres 404): hashes come from the hqdefault fallback, never from auto-frames
  const f = combineFrames([
    { role: "main", r: { id: "x", ok: false, error: "http_404" }, sims: [] },
    { role: "alt", r: r({ sha256: "alt" }), sims: [] },
    { role: "frame", r: r({ sha256: "frame" }), sims: [0.65] },
  ], 0.3);
  assertEquals(f.hashes?.sha256, "alt");
  assertEquals(f.face_sim, 0.65);
  const none = combineFrames([{ role: "main", r: { id: "x", ok: false, error: "x" }, sims: [] }, { role: "frame", r: r({ sha256: "fr" }), sims: [] }], 0.3);
  assertEquals(none.hashes, null);
});

Deno.test("verify: a YouTube item sends its frames; batches stay within 8 images", async () => {
  const yt = (n: number) => item({
    id: `00000000-0000-0000-0000-0000000000${String(n).padStart(2, "0")}`, platform: "youtube",
    url: `https://youtube.com/watch?v=abcdefghij${n}`, image_url: `https://i.ytimg.com/vi/abcdefghij${n}/hqdefault.jpg`,
  });
  const items = [yt(1), yt(2), yt(3), yt(4), yt(5)];
  const { sql } = fakeSql(items);
  const sizes: number[] = [];
  const out = await verify({ sql, settings: DEFAULT_SETTINGS, deadline: Date.now() + 90_000 }, {
    url: "https://worker.example", token: "t",
    post: (_u, _t, body) => {
      const b = body as { items: { id: string }[] };
      sizes.push(b.items.length);
      return Promise.resolve({ results: b.items.map((x) => ({ id: x.id, ok: false, error: "not_image" })) });
    },
  });
  assertEquals(sizes, [8, 8]); // 2 videos x 4 images per call
  assertEquals(out.verified, 4);
  assertEquals(out.released, 1);
});

type WorkerResultLike = { id: string; ok: boolean; error: string | null; sha256?: string; pdq?: string; nsfw?: { label: "safe" | "suggestive" | "sexual"; score: number } };

Deno.test("intimate auto items on websites group per site; platform items and review items do not", () => {
  const v = (category: string) => ({ category, is_news: false, is_parody_or_fan: false, is_commentary: false,
    minor_risk: false, first_person_bio: false, claims_official: false, recommendation: "approve", confidence: "high", reasons: [] });
  assertEquals(groupsBySite({ llm_verdict: v("unknown"), rules_fired: ["A5"], route: "auto", platform: null }), true);
  assertEquals(groupsBySite({ llm_verdict: v("synthetic_ncii"), rules_fired: ["A4"], route: "auto", platform: null }), true);
  assertEquals(groupsBySite({ llm_verdict: v("ncii"), rules_fired: ["A4"], route: "auto", platform: "instagram" }), false);
  assertEquals(groupsBySite({ llm_verdict: v("scam_ad"), rules_fired: ["A3"], route: "auto", platform: null }), false);
  assertEquals(groupsBySite({ llm_verdict: v("ncii"), rules_fired: ["R5", "R6"], route: "review", platform: null }), false);
});
