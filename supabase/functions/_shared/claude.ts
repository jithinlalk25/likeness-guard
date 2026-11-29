// The only place that calls Claude. Every call:
//  1. checks today's (IST) spend against settings.claude_daily_cap_usd before calling,
//  2. sends a cached system prompt and (optionally) a JSON schema for structured output,
//  3. logs tokens and cost to llm_call,
//  4. never throws: API problems come back as { ok: false, reason }.
// Modes (env LG_MODE): live (default) | record (live + save fixture) | replay (fixtures only) | mock (tests).

import Anthropic from "npm:@anthropic-ai/sdk@1.12.0";
import type postgres from "npm:postgres@3.4.5";
import { costUsd } from "./pricing.ts";

export type Mode = "live" | "record" | "replay" | "mock";
export type FailReason = "budget" | "refusal" | "rate_limit" | "error";

export interface ClaudeRequest {
  agent: string;
  model: string;
  system: string;
  messages: Anthropic.MessageParam[];
  output_schema?: Record<string, unknown>;
  tools?: Anthropic.Tool[];
  tool_choice?: { type: "auto" } | { type: "none" };
  max_tokens: number;
  /** "off" = no thinking (Haiku: disabled; Sonnet 5.5: between_tools). Omit for the model default. */
  thinking?: "off";
  effort?: "low" | "medium" | "high";
  item_id?: string | null;
  case_id?: string | null;
}

export type ClaudeResult =
  | {
    ok: true;
    parsed?: unknown;
    text: string;
    content: Anthropic.ContentBlock[];
    stop_reason: string | null;
    cost_usd: number;
  }
  | { ok: false; reason: FailReason; error?: string; cost_usd: number };

/** Share of the daily cap that agents other than the Analyst may use (the Analyst gets priority). */
export const NON_ANALYST_SHARE = 0.8;

type Params = Anthropic.MessageCreateParamsNonStreaming;
type Transport = (params: Params) => Promise<Anthropic.Message>;

export const mode = (): Mode => (Deno.env.get("LG_MODE") as Mode) || "live";

let mockTransport: Transport | null = null;
/** Tests: answer calls in mock mode. */
export function setMockTransport(t: Transport | null) {
  mockTransport = t;
}

let client: Anthropic | null = null;
const live: Transport = (params) => {
  client ??= new Anthropic({ apiKey: Deno.env.get("ANTHROPIC_API_KEY"), maxRetries: 1, timeout: 45_000 });
  return client.messages.create(params);
};

const fixturesDir = () =>
  Deno.env.get("LG_FIXTURES_DIR") ?? new URL("../../../../fixtures/claude/", import.meta.url).pathname;

async function fixtureKey(params: Params): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(params));
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

function transportFor(m: Mode): Transport {
  if (m === "mock") {
    return (p) => mockTransport ? mockTransport(p) : Promise.reject(new Error("no mock transport"));
  }
  if (m === "replay") {
    return async (p) => {
      const file = `${fixturesDir()}${await fixtureKey(p)}.json`;
      try {
        return JSON.parse(await Deno.readTextFile(file)).response as Anthropic.Message;
      } catch {
        throw new Error("fixture_missing");
      }
    };
  }
  if (m === "record") {
    return async (p) => {
      const res = await live(p);
      await Deno.mkdir(fixturesDir(), { recursive: true });
      await Deno.writeTextFile(`${fixturesDir()}${await fixtureKey(p)}.json`, JSON.stringify({ request: p, response: res }));
      return res;
    };
  }
  return live;
}

/** Today's (IST) Claude spend and the cap. */
export async function aiBudget(sql: postgres.Sql): Promise<{ spent: number; cap: number }> {
  const [r] = await sql`
    select
      coalesce((select (value #>> '{}')::numeric from settings where key = 'claude_daily_cap_usd'), 5) as cap,
      coalesce((select sum(cost_usd) from llm_call
                where at >= date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'), 0) as spent`;
  return { spent: Number(r.spent), cap: Number(r.cap) };
}

export function buildParams(req: ClaudeRequest): Params {
  const output_config: Record<string, unknown> = {};
  if (req.output_schema) output_config.format = { type: "json_schema", schema: req.output_schema };
  if (req.effort) output_config.effort = req.effort;
  const params: Record<string, unknown> = {
    model: req.model,
    max_tokens: req.max_tokens,
    // Stable system prompt first, marked for caching; per-item data goes in messages.
    system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
    messages: req.messages,
  };
  if (req.tools?.length) params.tools = req.tools;
  if (req.tool_choice) params.tool_choice = req.tool_choice;
  if (Object.keys(output_config).length) params.output_config = output_config;
  if (req.thinking === "off") {
    params.thinking = { type: req.model === "claude-sonnet-5-5" ? "between_tools" : "disabled" };
  }
  return params as unknown as Params;
}

/** Maps an SDK error to a reason. Spend limits count as budget; overload and network problems as rate_limit (try later). */
export function classifyError(e: unknown): { reason: FailReason; error: string } {
  const name = (e as Error)?.constructor?.name ?? "Error";
  const message = String((e as Error)?.message ?? "");
  if (e instanceof Anthropic.RateLimitError) {
    const spend = /spend_limit|spend limit/i.test(JSON.stringify(e.error ?? {}) + message);
    return { reason: spend ? "budget" : "rate_limit", error: spend ? "spend_limit" : name };
  }
  if (e instanceof Anthropic.APIError && e.status === 402) return { reason: "budget", error: name };
  if (e instanceof Anthropic.BadRequestError && /credit balance|spend limit|usage limit/i.test(message)) {
    return { reason: "budget", error: "spend_limit" };
  }
  if (e instanceof Anthropic.InternalServerError || e instanceof Anthropic.APIConnectionError) {
    return { reason: "rate_limit", error: name };
  }
  if (e instanceof Anthropic.APIError) return { reason: "error", error: `${name} ${e.status}` };
  return { reason: "error", error: message === "fixture_missing" ? message : name };
}

async function logCall(
  sql: postgres.Sql,
  req: ClaudeRequest,
  row: { usage?: Anthropic.Usage; cost: number; stop_reason: string | null; ok: boolean; error: string | null },
) {
  if (mode() === "replay") return; // replays cost nothing and are not real calls
  const u = row.usage;
  await sql`
    insert into llm_call (agent, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
                          cost_usd, stop_reason, ok, error, item_id, case_id)
    values (${req.agent}, ${req.model}, ${u?.input_tokens ?? 0}, ${u?.output_tokens ?? 0},
            ${u?.cache_read_input_tokens ?? 0}, ${u?.cache_creation_input_tokens ?? 0},
            ${row.cost}, ${row.stop_reason}, ${row.ok}, ${row.error}, ${req.item_id ?? null}, ${req.case_id ?? null})`;
}

export async function callClaude(sql: postgres.Sql, req: ClaudeRequest): Promise<ClaudeResult> {
  try {
    const { spent, cap } = await aiBudget(sql);
    const limit = req.agent === "analyst" ? cap : cap * NON_ANALYST_SHARE;
    if (spent >= limit) return { ok: false, reason: "budget", cost_usd: 0 };
  } catch {
    return { ok: false, reason: "error", error: "budget_check_failed", cost_usd: 0 };
  }

  let res: Anthropic.Message;
  try {
    res = await transportFor(mode())(buildParams(req));
  } catch (e) {
    const { reason, error } = classifyError(e);
    await logCall(sql, req, { cost: 0, stop_reason: null, ok: false, error }).catch(() => {});
    return { ok: false, reason, error, cost_usd: 0 };
  }

  const cost = costUsd(req.model, res.usage ?? {});
  const stop = res.stop_reason ?? null;
  const text = res.content.filter((b) => b.type === "text").map((b) => (b as Anthropic.TextBlock).text).join("");
  let parsed: unknown;
  let error: string | null = null;
  if (stop === "refusal") error = "refusal";
  else if (req.output_schema && stop !== "tool_use") {
    try {
      parsed = JSON.parse(text);
    } catch {
      error = stop === "max_tokens" ? "max_tokens" : "bad_json";
    }
  }
  await logCall(sql, req, { usage: res.usage, cost, stop_reason: stop, ok: !error, error }).catch(() => {});
  if (stop === "refusal") return { ok: false, reason: "refusal", cost_usd: cost };
  if (error) return { ok: false, reason: "error", error, cost_usd: cost };
  return { ok: true, parsed, text, content: res.content, stop_reason: stop, cost_usd: cost };
}
