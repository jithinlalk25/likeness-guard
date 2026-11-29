// Checker tests on a made-up case (see templates/sample.ts). The draft text is built exactly as
// Counsel builds it, then tampered with one fact at a time.
import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import { casePlans, type Ev, renderCaseDrafts } from "../cases/counsel.ts";
import { blockingFailures, type CheckDraft, checkDraft, extractUrls } from "./checker.ts";
import { makeRedactor } from "./redact.ts";
import type { Facts, RenderedDraft } from "./templates/common.ts";
import { FAKE_NAME, ITEMS, sampleEvidence } from "./templates/sample.ts";
import type { Category } from "./types.ts";

const NO_RECIPIENT = "No recipient known: the platform's contact or form is not on file yet";

const hasName = makeRedactor([FAKE_NAME], ["Ravi Kaplan", "Asha Rao"]).hasAnyNameTerm;

const FACTS: Facts = {
  description: "An Instagram account presents itself as Subject A's official account and asks followers to invest.",
  harm: "It uses Subject A's name and photos without permission to solicit money.",
  item_notes: { I1: "The bio speaks as Subject A and claims to be official." },
  evidence_refs: ["E1", "E4", "E5"],
  source: "ai",
};

async function build(category: Category, facts: Facts = FACTS) {
  const evidence = (await sampleEvidence()).map((e, n): Ev & typeof e => ({ ...e, ref: `E${n + 1}` }));
  const drafts = renderCaseDrafts("case-1", category, ITEMS, evidence, casePlans(category, ITEMS, evidence), facts);
  return { evidence, drafts };
}

const asRow = (d: RenderedDraft, o: Partial<CheckDraft> = {}): CheckDraft => ({
  route: d.route, variant: d.variant, platform: d.platform, rendered_text: d.rendered_text, preview: d.preview,
  fields: d.fields, transmitted: false, due_hours: d.due_hours, ...o,
});

/** Applies a text change to the notice text and every string in the preview. */
function tamper(d: RenderedDraft, from: string | RegExp, to: string): CheckDraft {
  const swap = (s: string) => s.replace(from, to);
  const preview = JSON.parse(JSON.stringify(d.preview), (_k, v) => (typeof v === "string" ? swap(v) : v));
  return asRow(d, { rendered_text: swap(d.rendered_text), preview });
}

Deno.test("clean drafts pass for impersonation and synthetic NCII cases", async () => {
  for (const cat of ["impersonation", "synthetic_ncii", "scam_ad", "morph"] as Category[]) {
    const { evidence, drafts } = await build(cat);
    assert(drafts.length >= 3, `${cat}: ${drafts.length} drafts`);
    for (const d of drafts) {
      const r = checkDraft(asRow(d), evidence, hasName);
      // TAKE IT DOWN contacts are not confirmed in the route registry yet, so those drafts have no recipient.
      const expected = d.route === "take_it_down" ? [`${d.fields.route_label}: ${NO_RECIPIENT}`] : [];
      assertEquals(r.failures, expected, `${cat} ${d.route}:${d.variant}`);
    }
  }
});

Deno.test("the name may appear inside the content's own links, but nowhere else", async () => {
  const { evidence, drafts } = await build("impersonation");
  const d = drafts[0];
  assert(d.rendered_text.includes("meerakaplan.official")); // the impersonating handle is in the URL
  assert(checkDraft(asRow(d), evidence, hasName).ok);
  const bad = tamper(d, "presents itself as Subject A's", `presents itself as ${FAKE_NAME}'s`);
  const r = checkDraft(bad, evidence, hasName);
  assert(r.failures.some((f) => f.includes("appears in the notice text")));
  // A given name or surname on its own, or a relative's name, also fails.
  for (const part of ["Meera", "KAPLAN", "Asha Rao", "ravi.kaplan"]) {
    const r2 = checkDraft(tamper(d, "presents itself as Subject A's", `presents itself as ${part}'s`), evidence, hasName);
    assert(r2.failures.some((f) => f.includes("relative's name appears in the notice text")), part);
  }
  const badFields = asRow(d, { fields: { ...d.fields, description: `about Meera` } });
  assert(checkDraft(badFields, evidence, hasName).failures.some((f) => f.includes("draft fields")));
});

Deno.test("a URL that is not in the evidence fails, and the failure names only the domain", async () => {
  const { evidence, drafts } = await build("impersonation");
  const bad = tamper(drafts[0], /https:\/\/instagram\.com\/meerakaplan\.official/g, "https://instagram.com/someone.else");
  const r = checkDraft(bad, evidence, hasName);
  assert(!r.ok);
  assert(r.failures.some((f) => f.includes("a link on instagram.com is not in the evidence pack")));
  assert(r.failures.every((f) => !f.includes("someone.else")));
});

Deno.test("URLs end where linkifiers end them: balanced brackets stay, trailing punctuation goes", () => {
  const wiki = "https://en.wikipedia.org/wiki/Example_(2026_film)";
  const [a, b, c] = ["https://example.com/a", "https://example.com/b", "https://example.com/c"];
  const cases: [string, string[]][] = [
    [`Listed at ${wiki} today.`, [wiki]],
    [`(see ${a})`, [a]],
    [`Posted at ${a}.`, [a]],
    [`(Also listed at ${wiki}).`, [wiki]],
    [`Mirrors: ${a}, ${b}; ${c}!`, [a, b, c]],
    [`[${a}]`, [a]],
    [`[${a}](${b})`, [a, b]],
    [`${a}?tag[]=1&page=(2)`, [`${a}?tag[]=1&page=(2)`]],
    [`{"note":"${a}\\nNext line"}`, [a]], // a JSON escape ends the URL
  ];
  for (const [text, expected] of cases) assertEquals(extractUrls(text).urls, expected, text);
  assertEquals(extractUrls(`(see ${wiki}).`).rest, "(see  ).");
});

Deno.test("a URL recorded in the evidence matches verbatim, whatever it ends with", () => {
  const odd = "https://example.com/odd)";
  const known = (u: string) => u === odd;
  assertEquals(extractUrls(`(1) ${odd}\n`).urls, ["https://example.com/odd"]);
  assertEquals(extractUrls(`(1) ${odd}\n`, known).urls, [odd]);
  assertEquals(extractUrls(`Posted at ${odd}.`, known).urls, [odd]);
});

Deno.test("cited links with parentheses pass, also inside a sentence in parentheses", async () => {
  const image = "https://cdn.example.net/p/photo_(1).jpg";
  const url = "https://giveaway.example.org/offer_(today)";
  const items = [
    { ...ITEMS[0], image_url: image },
    { ...ITEMS[1], url, url_norm: "giveaway.example.org/offer_(today)", page_url: url },
  ];
  const evidence = (await sampleEvidence(items)).map((e, n) => ({ ...e, ref: `E${n + 1}` }));
  const drafts = renderCaseDrafts("case-1", "impersonation", items, evidence, casePlans("impersonation", items, evidence), FACTS);
  assert(drafts.some((d) => d.rendered_text.includes(`Image: ${image}`)));
  for (const d of drafts) assertEquals(blockingFailures(checkDraft(asRow(d), evidence, hasName)), [], `${d.route}:${d.variant}`);
  const web = drafts.find((d) => d.platform === null)!;
  assert(web.rendered_text.includes(url));
  const said = tamper(web, FACTS.description, `${FACTS.description} The offer is repeated on the same site (${url}).`);
  assertEquals(checkDraft(said, evidence, hasName).failures, []);
  // A link the evidence does not hold still fails.
  const made = tamper(web, FACTS.description, `${FACTS.description} See also (${url.replace("today", "tomorrow")}).`);
  const r = checkDraft(made, evidence, hasName);
  assert(r.failures.some((f) => f.endsWith("a link on giveaway.example.org is not in the evidence pack")), r.failures.join(" | "));
});

Deno.test("the recipient's own form URL is allowed; other URLs are not", async () => {
  const { evidence, drafts } = await build("impersonation");
  const form = drafts.find((d) => d.preview.kind === "form" && d.preview.form_url)!;
  assert(checkDraft(asRow(form), evidence, hasName).ok);
  const bad = tamper(form, "Evidence", "See https://help.example.com/form Evidence");
  assert(checkDraft(bad, evidence, hasName).failures.some((f) => f.includes("help.example.com")));
});

Deno.test("dates, hashes, emails and domains must come from the evidence", async () => {
  const { evidence, drafts } = await build("impersonation");
  const d = drafts[0];
  const cases: [string, string][] = [
    [`First detected on 2026-11-20.`, "the date 2026-11-20"],
    [`Seen at 2026-11-23T09:59:00Z.`, "the date 2026-11-23T09:59:00Z"],
    [`Hash ${"d".repeat(64)}.`, "a hash value"],
    ["Write to owner@elsewhere.example.net.", "an email address at elsewhere.example.net"],
    ["Also mirrored on mirror-site.example.info today.", "the domain mirror-site.example.info"],
  ];
  for (const [extra, expected] of cases) {
    const r = checkDraft(tamper(d, FACTS.description, `${FACTS.description} ${extra}`), evidence, hasName);
    assert(r.failures.some((f) => f.includes(expected)), `${expected}: ${r.failures.join(" | ")}`);
  }
  // Dates from the evidence pass: first-seen time, header date (HTTP format), RDAP registration day.
  for (const ok of ["2026-11-23T10:00:00Z", "2026-11-23T10:10:00Z", "2026-10-01"]) {
    const r = checkDraft(tamper(d, FACTS.description, `${FACTS.description} ${ok}`), evidence, hasName);
    assertEquals(r.failures, [], ok);
  }
});

Deno.test("platform names must match an item in the evidence (or the recipient)", async () => {
  const { evidence, drafts } = await build("impersonation");
  const d = drafts[0];
  const r = checkDraft(tamper(d, FACTS.description, `${FACTS.description} It is also on TikTok.`), evidence, hasName);
  assert(r.failures.some((f) => f.includes("names TikTok")));
  const ok = checkDraft(tamper(d, FACTS.description, `${FACTS.description} Seen on Instagram.`), evidence, hasName);
  assert(ok.ok);
  const wrongPlatform = asRow(d, { platform: "youtube" });
  assert(checkDraft(wrongPlatform, evidence, hasName).failures.some((f) => f.includes("addressed to youtube")));
});

Deno.test("hard rules: transmitted, clock, empty text, preview, AI-written facts", async () => {
  const { evidence, drafts } = await build("synthetic_ncii");
  const ncii = drafts.find((d) => d.route === "it_rules")!;
  const f = (o: Partial<CheckDraft>) => checkDraft(asRow(ncii, o), evidence, hasName).failures.join(" | ");
  assert(f({ transmitted: true }).includes("never sends"));
  assert(f({ due_hours: 24 }).includes("clock should be 2 hours"));
  assert(f({ rendered_text: "" }).includes("notice text is empty"));
  assert(f({ preview: null }).includes("Send preview is missing"));
  assert(f({ fields: { ...ncii.fields, facts_source: "standard" } }).includes("standard wording"));
  assert(f({ fields: { ...ncii.fields, urls: [] } }).includes("does not list any content"));
  assert(f({ route: "carrier_pigeon" }).includes("not in the route registry"));
});

Deno.test("TAKE IT DOWN drafts must carry all four statutory elements", async () => {
  const { evidence, drafts } = await build("synthetic_ncii");
  const tid = drafts.find((d) => d.route === "take_it_down")!;
  const r = checkDraft(asRow(tid), evidence, hasName);
  assertEquals(r.failures.length, 1); // only the missing recipient
  assert(r.failures[0].includes(NO_RECIPIENT));
  const bad = tamper(tid, "Element 3: Good-faith statement of non-consent", "Statement");
  assert(checkDraft(bad, evidence, hasName).failures.some((f) => f.includes("Element 3")));
});

Deno.test("standard wording (AI declined) holds the case for a person", async () => {
  const { evidence, drafts } = await build("ncii", { ...FACTS, source: "standard" });
  for (const d of drafts) assert(!checkDraft(asRow(d), evidence, hasName).ok);
});

/** Replaces the data of one evidence record (by kind and item ref); `null` drops the record. */
function editEvidence<T extends { kind: string; data: unknown }>(
  ev: T[],
  kind: string,
  item: string,
  patch: Record<string, unknown> | null,
): T[] {
  return ev.flatMap((e) => {
    const d = e.data as Record<string, unknown>;
    if (e.kind !== kind || d?.item !== item) return [e];
    return patch === null ? [] : [{ ...e, data: { ...d, ...patch } }];
  });
}

Deno.test("every cited item needs its hashes record and one successful capture", async () => {
  const { evidence, drafts } = await build("impersonation");
  const web = drafts.find((d) => d.platform === null)!; // cites I2 on giveaway.example.org
  const f = (ev: typeof evidence) => checkDraft(asRow(web), ev, hasName);
  const LOST = "Evidence could not be captured for giveaway.example.org";

  // Blocked or failed fetch and no fresh page text: fail.
  const blocked = editEvidence(
    editEvidence(evidence, "headers", "I2", { status: 0, error: "blocked_host" }), "page_text", "I2", { fresh: null },
  );
  assert(f(blocked).failures.includes(LOST));
  // No hashes record: fail.
  assert(f(editEvidence(evidence, "hashes", "I2", null)).failures.includes(LOST));
  // Headers failed but fresh page text exists: enough.
  assertEquals(f(editEvidence(evidence, "headers", "I2", { status: 0 })).failures, []);
  // Blocks, rate limits and outages prove nothing, even with stored text.
  for (const status of [401, 403, 429, 500, 503]) {
    const ev = editEvidence(editEvidence(evidence, "headers", "I2", { status }), "page_text", "I2", { fresh: null });
    assert(f(ev).failures.includes(LOST), String(status));
  }
  // A 404 is a capture (it proves the state), with a warning.
  const gone = f(editEvidence(evidence, "headers", "I2", { status: 404 }));
  assertEquals(gone.failures, []);
  assert(gone.warnings.some((w) => w.includes("giveaway.example.org already answered HTTP 404")));
});

Deno.test("a notice without an email address or form URL is not ready to file", async () => {
  const { evidence, drafts } = await build("impersonation");
  const email = drafts.find((d) => d.preview.kind === "email")!;
  const form = drafts.find((d) => d.preview.kind === "form")!;
  assert(checkDraft(asRow(email), evidence, hasName).ok);
  assert(checkDraft(asRow(form), evidence, hasName).ok);
  const noTo = checkDraft(asRow(email, { preview: { ...email.preview, to: "" } }), evidence, hasName);
  assert(noTo.failures.some((x) => x.endsWith(NO_RECIPIENT)));
  assertEquals(noTo.needs_contact, true);
  assertEquals(blockingFailures(noTo), []); // draft-level: does not stop the case
  assertEquals(checkDraft(asRow(email), evidence, hasName).needs_contact, undefined);
  const noForm = checkDraft(asRow(form, { preview: { ...form.preview, form_url: "" } }), evidence, hasName);
  assert(noForm.failures.some((x) => x.endsWith(NO_RECIPIENT)));
});

Deno.test("a YouTube Data API answer is a capture, even when the watch page answered 429", async () => {
  const { evidence, drafts } = await build("impersonation");
  const web = drafts.find((d) => d.platform === null)!; // cites I2
  const f = (ev: typeof evidence) => checkDraft(asRow(web), ev, hasName);
  const rateLimited = editEvidence(evidence, "headers", "I2", { status: 429 });
  const video = { id: "aaaaaaaaaaa", found: true, privacy_status: "public", fetched_at: "2026-11-23T10:12:00.000Z" };
  const viaApi = editEvidence(rateLimited, "page_text", "I2", { fresh: null, source: "youtube_api", youtube: video });
  assertEquals(f(viaApi).failures, []);
  const gone = f(editEvidence(viaApi, "page_text", "I2", { youtube: { ...video, found: false } }));
  assertEquals(gone.failures, []);
  assert(gone.warnings.some((w) => w.includes("already removed or private")));
  const apiDown = editEvidence(rateLimited, "page_text", "I2", { fresh: null, source: "youtube_api", youtube: null, api_error: "http_403" });
  assert(f(apiDown).failures.includes("Evidence could not be captured for giveaway.example.org"));
});

Deno.test("linked lockers are listed with their operators; a locker URL itself needs a person", async () => {
  const linked = [
    { operator: "Google Drive", kind: "locker", host: "drive.google.com" },
    { operator: "Bitly", kind: "short_link", host: "bit.ly" },
  ];
  const items = [ITEMS[0], { ...ITEMS[1], linked_hosts: linked } as typeof ITEMS[1]];
  const evidence = (await sampleEvidence(items)).map((e, n) => ({ ...e, ref: `E${n + 1}` }));
  const drafts = renderCaseDrafts("case-1", "impersonation", items, evidence, casePlans("impersonation", items, evidence), FACTS);
  const web = drafts.find((d) => d.platform === null)!;
  assert(web.rendered_text.includes("Links out to (not opened): Google Drive (drive.google.com, locker); Bitly (bit.ly, short link)"));
  assertEquals(checkDraft(asRow(web), evidence, hasName).failures, []);

  // The item's own URL on a link host: never opened, so the case goes to a person.
  const notOpened = editEvidence(
    editEvidence(evidence, "headers", "I2", { status: 0, error: "link_host_not_opened" }), "page_text", "I2", { fresh: null },
  );
  assert(checkDraft(asRow(web), notOpened, hasName).failures.includes(
    "giveaway.example.org is a file locker or link service and is never opened, so the case goes to the exception queue",
  ));
});
