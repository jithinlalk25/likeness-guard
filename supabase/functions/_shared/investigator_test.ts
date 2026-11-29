// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1.0.13";
import type Anthropic from "npm:@anthropic-ai/sdk@1.12.0";
import type postgres from "npm:postgres@3.4.5";
import { setMockTransport } from "./claude.ts";
import { investigate, investigateLoop, loadFacts, makeToolBox, MAX_TURNS, registrableDomain, summarizeRdap, type ToolBox } from "./investigator.ts";
import { setMock } from "./sources/fixtures.ts";
import type { ItemRow, ReviewTaskRow } from "./types.ts";

// Made-up name for tests only.
Deno.env.set("SUBJECT_NAME_VARIANTS", JSON.stringify(["Mira Testwala"]));
Deno.env.set("LG_MODE", "mock");

const sql = ((s: TemplateStringsArray) =>
  Promise.resolve(s.join("?").includes("claude_daily_cap_usd") ? [{ spent: 0, cap: 5 }] : [])) as unknown as postgres.Sql;

const msg = (content: unknown[], stop_reason: string): Anthropic.Message => ({
  id: "m", type: "message", role: "assistant", model: "claude-sonnet-5-5", content, stop_reason, stop_sequence: null,
  usage: { input_tokens: 2000, output_tokens: 300 },
} as unknown as Anthropic.Message);
const toolUse = (id: string, name: string, input: unknown) => ({ type: "tool_use", id, name, input });
const final = (o: Record<string, unknown> = {}) =>
  msg([{
    type: "text",
    text: JSON.stringify({ recommendation: "leave_alone", confidence: "medium", summary: "A news story about Mira Testwala.", reasons: ["Known outlet."], ...o }),
  }], "end_turn");

const fakeTools = (): ToolBox & { calls: string[] } => {
  const calls: string[] = [];
  return {
    calls,
    call: (name) => {
      calls.push(name);
      return Promise.resolve({ content: `${name} ok`, summary: `${name} done` });
    },
  };
};
const opts = (tools: ToolBox) => ({ intro: "facts", tools, task_id: "t", item_id: "i", case_id: null, deadline: Date.now() + 120_000 });

Deno.test("loop: parallel tool calls answered in one message, then a redacted report", async () => {
  const sent: any[] = [];
  const replies = [msg([toolUse("a", "get_case", {}), toolUse("b", "rdap_lookup", { domain: "x.example.com" })], "tool_use"), final()];
  setMockTransport((p) => {
    sent.push(structuredClone(p));
    return Promise.resolve(replies.shift()!);
  });
  const tools = fakeTools();
  const r = await investigateLoop(sql, opts(tools));
  assert(r.ok);
  assertEquals(r.report.recommendation, "leave_alone");
  assertEquals(r.report.summary, "A news story about Subject A.");
  assertEquals(r.report.steps.map((s) => s.tool), ["get_case", "rdap_lookup"]);
  assertEquals(r.report.model, "claude-sonnet-5-5");
  assertEquals(r.report.prompt_version, "v2");
  assert(r.report.cost_usd > 0);
  const second = sent[1].messages;
  assertEquals(second.length, 3);
  assertEquals(second[2].content.filter((b: any) => b.type === "tool_result").length, 2);
  assertEquals(sent[0].tool_choice, { type: "auto" });
  assertEquals(sent[0].thinking, { type: "between_tools" });
  assertEquals(sent[0].output_config.effort, "medium");
});

Deno.test("loop: at most MAX_TURNS model calls; the last cannot use tools", async () => {
  const sent: any[] = [];
  setMockTransport((p) => {
    sent.push(structuredClone(p));
    return Promise.resolve(sent.length < MAX_TURNS ? msg([toolUse(`u${sent.length}`, "search_web", { query: "{name}" })], "tool_use") : final({ recommendation: "confirm" }));
  });
  const tools = fakeTools();
  const r = await investigateLoop(sql, opts(tools));
  assert(r.ok);
  assertEquals(sent.length, MAX_TURNS);
  assertEquals(sent[MAX_TURNS - 1].tool_choice, { type: "none" });
  assertEquals(tools.calls.length, MAX_TURNS - 1);
  const lastUser = sent[MAX_TURNS - 1].messages.at(-1).content;
  assert(lastUser.some((b: any) => b.type === "text" && /last tool round/.test(b.text)));
});

Deno.test("loop: budget and refusal end the run without a report", async () => {
  setMockTransport(() => Promise.resolve(msg([], "refusal")));
  const r = await investigateLoop(sql, opts(fakeTools()));
  assertEquals(!r.ok && r.reason, "refusal");
  const broke = ((s: TemplateStringsArray) =>
    Promise.resolve(s.join("?").includes("claude_daily_cap_usd") ? [{ spent: 4.5, cap: 5 }] : [])) as unknown as postgres.Sql;
  const b = await investigateLoop(broke, opts(fakeTools())); // 4.5 >= 80% of 5
  assertEquals(!b.ok && b.reason, "budget");
});

Deno.test("loop: a report with a decision outside the four is rejected", async () => {
  setMockTransport(() => Promise.resolve(final({ recommendation: "delete_it" })));
  const r = await investigateLoop(sql, opts(fakeTools()));
  assertEquals(!r.ok && r.reason, "no_report");
});

Deno.test("search_web expands {name} server-side and redacts results", async () => {
  let sentQuery = "";
  setMock((req) => {
    sentQuery = (req.body as { q: string }).q;
    return { organic: [{ link: "https://news.example.com/mira-testwala-story", title: "Mira Testwala news", snippet: "About Mira Testwala" }] };
  });
  const box = makeToolBox(sql, { task: { kind: "item", reasons: [] }, item: null, case: null, other_items: [] }, null);
  const r = await box.call("search_web", { query: "{name} official account" });
  assertEquals(sentQuery, "Mira Testwala official account");
  assertFalse(/mira|testwala/i.test(r.content));
  assert(r.content.includes('"id":"r1"') && r.content.includes("<untrusted_page_data>"));
  assertEquals(r.summary, "1 results from 1 domains");
  setMock(null);
});

Deno.test("fetch_page_text never opens an adult item page", async () => {
  const item = { url: "https://adult.example.com/v/1", page_url: "https://adult.example.com/v/1", domain_class: "adult", nsfw_label: "sexual" } as ItemRow;
  const box = makeToolBox(sql, { task: { kind: "item", reasons: [] }, item: null, case: null, other_items: [] }, item);
  const r = await box.call("fetch_page_text", { target: "item" });
  assertEquals(r.summary, "Not opened (adult content)");
  assertEquals((await box.call("fetch_page_text", { target: "r9" })).summary, "Unknown target");
});

Deno.test("registrableDomain and RDAP summary", () => {
  assertEquals(registrableDomain("a.b.example.com"), "example.com");
  assertEquals(registrableDomain("www.news.example.co.in"), "example.co.in");
  assertEquals(registrableDomain("https://shop.example.in/path"), "example.in");
  assertEquals(registrableDomain("localhost"), null);
  const s = summarizeRdap({
    status: ["active"],
    events: [{ eventAction: "registration", eventDate: "2026-10-01T00:00:00Z" }, { eventAction: "expiration", eventDate: "2027-10-01T00:00:00Z" }],
    entities: [{ roles: ["registrar"], vcardArray: ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", "Example Registrar"]]] }],
  });
  assertEquals(s, { registrar: "Example Registrar", registered: "2026-10-01", expires: "2027-10-01", last_changed: null, status: ["active"] });
});

Deno.test("get_case facts are redacted when the prompt is built, including old stored text", async () => {
  // Stored before redaction existed: name in title, excerpt, handle, URL and the Analyst's reasons.
  const stored = {
    id: "i1", url: "https://example.com/mira-testwala", page_url: null, domain: "miratestwala.example", platform: "instagram",
    handle_norm: "mira_testwala_official", title: "Mira Testwala official", snippet: "MIRA TESTWALA", text_excerpt: "mira.testwala here",
    llm_verdict: { category: "impersonation", is_news: false, is_parody_or_fan: false, is_commentary: false, minor_risk: false,
      first_person_bio: true, claims_official: true, recommendation: "escalate", confidence: "medium", reasons: ["Claims to be Mira Testwala."] },
    rules_fired: ["R6"], case_id: "c1", first_seen_at: new Date(),
  };
  const fake = ((s: TemplateStringsArray) => {
    const q = s.join("?");
    if (q.includes("from item where id")) return Promise.resolve([stored]);
    if (q.includes("from cases")) return Promise.resolve([{ category: "impersonation", stage: "review", confirmed: false, item_count: 2, platforms: ["instagram"] }]);
    if (q.includes("from item where case_id")) return Promise.resolve([{ ...stored, id: "i2", title: "Another Mira Testwala page" }]);
    return Promise.resolve([]);
  }) as unknown as postgres.Sql;
  const task = { id: "t", kind: "item", item_id: "i1", case_id: null, reasons: ["R6"] } as unknown as ReviewTaskRow;
  const { facts } = await loadFacts(fake, task);
  const text = JSON.stringify(facts);
  assertFalse(/mira|testwala/i.test(text), "name leaked into get_case facts");
  assert(text.includes("Subject A"));
});

Deno.test("fetch_page_text output is redacted", async () => {
  const box = makeToolBox(sql, { task: { kind: "item", reasons: [] }, item: null, case: null, other_items: [] }, null);
  // URL target that is blocked never reaches the network; check error path carries no name
  const r = await box.call("fetch_page_text", { target: "http://127.0.0.1/mira-testwala" });
  assertFalse(/mira|testwala/i.test(r.content + r.summary));
});

Deno.test("daily limit counts today's investigator events, not review tasks", async () => {
  const queries: string[] = [];
  let calledClaude = false;
  setMockTransport(() => {
    calledClaude = true;
    return Promise.resolve(final());
  });
  const fake = ((s: TemplateStringsArray) => {
    const q = s.join("?");
    queries.push(q);
    if (q.includes("from review_task where id")) return Promise.resolve([{ id: "t", kind: "item", item_id: null, case_id: null, reasons: [] }]);
    if (q.includes("from event")) return Promise.resolve([{ n: 10 }]);
    return Promise.resolve([]);
  }) as unknown as postgres.Sql;
  const out = await investigate(fake, "t", { dailyRuns: 10 });
  assertEquals(out, { status: 429, error: "investigator_limit" });
  assertFalse(calledClaude);
  const count = queries.find((q) => q.includes("from event"))!;
  assert(count.includes("agent = 'investigator'") && count.includes("'investigated', 'investigation_failed'"));
  assertFalse(queries.some((q) => q.includes("investigated_at >=")));
});
