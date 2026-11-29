// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import Anthropic from "npm:@anthropic-ai/sdk@1.12.0";
import type postgres from "npm:postgres@3.4.5";
import { buildParams, callClaude, type ClaudeRequest, type FailReason, setMockTransport } from "./claude.ts";
import { costUsd } from "./pricing.ts";

Deno.env.set("LG_MODE", "mock");

/** Fake postgres.js tagged template: answers the budget query, records inserts. */
function fakeSql(spent = 0, cap = 5) {
  const inserts: unknown[][] = [];
  const fn = (strings: TemplateStringsArray, ...values: unknown[]) => {
    const q = strings.join("?");
    if (q.includes("claude_daily_cap_usd")) return Promise.resolve([{ spent, cap }]);
    if (q.includes("insert into llm_call")) inserts.push(values);
    return Promise.resolve([]);
  };
  return { sql: fn as unknown as postgres.Sql, inserts };
}

const req = (o: Partial<ClaudeRequest> = {}): ClaudeRequest => ({
  agent: "analyst",
  model: "claude-haiku-5-5",
  system: "sys",
  messages: [{ role: "user", content: "hi" }],
  output_schema: { type: "object", properties: { a: { type: "integer" } }, required: ["a"], additionalProperties: false },
  max_tokens: 512,
  thinking: "off",
  ...o,
});

const message = (text: string, stop_reason = "end_turn"): Anthropic.Message => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "claude-haiku-5-5",
  content: [{ type: "text", text, citations: null } as Anthropic.TextBlock],
  stop_reason,
  stop_sequence: null,
  usage: { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 2000, cache_creation_input_tokens: 0 },
} as unknown as Anthropic.Message);

const apiError = (status: number, type: string, msg: string) =>
  Anthropic.APIError.generate(status, { type: "error", error: { type, message: msg } }, msg, new Headers());

Deno.test("pricing", () => {
  // 1000 in * 0.10 + 100 out * 0.50 + 2000 cache read * 0.01 = 100 + 50 + 20 = 170 per 1M
  assertEquals(costUsd("claude-haiku-5-5", { input_tokens: 1000, output_tokens: 100, cache_read_input_tokens: 2000 }), 0.00017);
  assertEquals(costUsd("claude-sonnet-5-5", { input_tokens: 1_000_000 }), 2);
});

Deno.test("buildParams: cached system prompt, structured output, thinking off per model", () => {
  const p = buildParams(req()) as unknown as Record<string, any>;
  assertEquals(p.system[0].cache_control, { type: "ephemeral" });
  assertEquals(p.output_config.format.type, "json_schema");
  assertEquals(p.thinking, { type: "disabled" });
  const s = buildParams(req({ model: "claude-sonnet-5-5", effort: "low" })) as unknown as Record<string, any>;
  assertEquals(s.thinking, { type: "between_tools" });
  assertEquals(s.output_config.effort, "low");
  assert(!("temperature" in p));
});

Deno.test("success: parses JSON and logs cost", async () => {
  const { sql, inserts } = fakeSql();
  setMockTransport(() => Promise.resolve(message('{"a": 1}')));
  const r = await callClaude(sql, req({ item_id: "i1" }));
  assert(r.ok);
  assertEquals(r.parsed, { a: 1 });
  assertEquals(r.cost_usd, 0.00017);
  assertEquals(inserts.length, 1);
  assert(inserts[0].includes(true) && inserts[0].includes("i1"));
});

Deno.test("daily cap reached: no call, reason budget", async () => {
  const { sql, inserts } = fakeSql(5, 5);
  let called = false;
  setMockTransport(() => {
    called = true;
    return Promise.resolve(message("{}"));
  });
  const r = await callClaude(sql, req());
  assertEquals(r, { ok: false, reason: "budget", cost_usd: 0 });
  assert(!called);
  assertEquals(inserts.length, 0);
});

Deno.test("Analyst gets priority: others stop at 80% of the cap", async () => {
  const { sql } = fakeSql(4.2, 5);
  setMockTransport(() => Promise.resolve(message('{"a": 2}')));
  assertEquals((await callClaude(sql, req({ agent: "counsel" }))).ok, false);
  assertEquals((await callClaude(sql, req({ agent: "analyst" }))).ok, true);
});

Deno.test("refusal: ok false, cost still logged", async () => {
  const { sql, inserts } = fakeSql();
  setMockTransport(() => Promise.resolve(message("", "refusal")));
  const r = await callClaude(sql, req());
  assertEquals(r.ok, false);
  assertEquals(!r.ok && r.reason, "refusal");
  assertEquals(inserts.length, 1);
});

Deno.test("bad JSON -> error, never throws", async () => {
  const { sql } = fakeSql();
  setMockTransport(() => Promise.resolve(message("not json")));
  const r = await callClaude(sql, req());
  assertEquals(!r.ok && r.reason, "error");
});

Deno.test("API errors map to reasons and are logged", async () => {
  const cases: [unknown, FailReason][] = [
    [apiError(429, "rate_limit_error", "Number of requests has exceeded your rate limit"), "rate_limit"],
    [apiError(429, "rate_limit_error", "You have reached your spend limit"), "budget"],
    [apiError(529, "overloaded_error", "Overloaded"), "rate_limit"],
    [apiError(500, "api_error", "Internal"), "rate_limit"],
    [apiError(400, "invalid_request_error", "Your credit balance is too low to access the Anthropic API"), "budget"],
    [apiError(400, "invalid_request_error", "messages: field required"), "error"],
    [apiError(401, "authentication_error", "invalid x-api-key"), "error"],
    [new Anthropic.APIConnectionError({ message: "down" }), "rate_limit"],
    [new TypeError("boom"), "error"],
  ];
  for (const [err, reason] of cases) {
    const { sql, inserts } = fakeSql();
    setMockTransport(() => Promise.reject(err));
    const r = await callClaude(sql, req());
    assertEquals(!r.ok && r.reason, reason, String((err as Error).message));
    assertEquals(inserts.length, 1);
  }
});

Deno.test("a failing budget query does not throw", async () => {
  const sql = (() => Promise.reject(new Error("db down"))) as unknown as postgres.Sql;
  const r = await callClaude(sql, req());
  assertEquals(!r.ok && r.reason, "error");
});
