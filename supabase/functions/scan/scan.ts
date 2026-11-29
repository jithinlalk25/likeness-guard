// Scout: runs the enabled search sources that are due (rotating queries, least recently run first)
// and saves every new result as an item in stage 'new'. Budget is spent before each call.
import type postgres from "npm:postgres@3.4.5";
import { spendBudget } from "../_shared/budget.ts";
import { logEvent } from "../_shared/events.ts";
import { getNameVariants } from "../_shared/redact.ts";
import { getSettings } from "../_shared/settings.ts";
import {
  type Candidate,
  expandQuery,
  hasRecording,
  type QueryRow,
  searchSource,
  SOURCE_LABEL,
  type SourceName,
  SOURCES,
} from "../_shared/sources/index.ts";
import { getMode, SourceError } from "../_shared/sources/fixtures.ts";
import { normalizeUrl } from "../_shared/url.ts";

type Sql = postgres.Sql;
export type Trigger = "cron" | "scan_now";

export interface ScanOptions {
  trigger: Trigger;
  ignorePause?: boolean; // one-off manual checks only
  sources?: SourceName[]; // limit the run to these sources
  deadlineMs?: number; // stop starting new queries after this long
}

const MAX_PAGES = 2; // per query run, for sources that return a next-page token (YouTube)
const FOLLOW_MIN_NEW = 25; // follow the next page only when this page brought this many new items
const SLACK_MIN = 2; // cron ticks are 15 min apart, so a 16-min source runs on most ticks

export interface SourceResult {
  source: SourceName;
  queries: number;
  results: number;
  new_items: number;
  error: string | null;
}

export async function runScan(sql: Sql, opts: ScanOptions) {
  const settings = await getSettings(sql);
  if (settings.engine_paused && !opts.ignorePause) return { paused: true };

  // A "budget" error from an earlier (IST) day no longer applies once the day has rolled over.
  await sql`update public.source_budget set last_error = null
             where last_error = 'budget' and day is distinct from public.ist_today()`;
  const budgets = await sql<{ source: SourceName; every_minutes: number; last_run_at: Date | null; last_error: string | null }[]>`
    select source, every_minutes, last_run_at, last_error from public.source_budget where enabled order by source`;
  const now = Date.now();
  const isDue = (b: (typeof budgets)[number]) =>
    !b.last_run_at || (now - b.last_run_at.getTime()) / 60_000 + SLACK_MIN >= b.every_minutes;
  // "Scan now" runs every source once, except daily ones (photo searches, handle probes) inside
  // their window: they would repeat the same calls and spend the day's budget for nothing new.
  const due = budgets.filter((b) =>
    (!opts.sources || opts.sources.includes(b.source)) &&
    (isDue(b) || (opts.trigger === "scan_now" && b.every_minutes < 1440))
  );

  const deadline = now + (opts.deadlineMs ?? 100_000);
  const ran: SourceResult[] = [];
  for (const b of due) ran.push(await runSource(sql, b.source, b.last_error, opts.trigger, deadline));
  return { paused: false, ran };
}

async function pickQueries(sql: Sql, source: SourceName, n: number, variants: string[]): Promise<QueryRow[]> {
  const replay = getMode() === "replay";
  const rows = await sql<QueryRow[]>`
    select id, template, runs, last_run_at, opts from public.query
     where source = ${source} and enabled
     order by last_run_at asc nulls first, created_at, id
     limit ${replay ? 500 : n}`;
  if (!replay) return rows;
  // Replay can only answer requests that were recorded.
  const out: QueryRow[] = [];
  for (const q of rows) {
    if (out.length >= n) break;
    const { text, opts } = expandQuery(source, q, variants);
    if (await hasRecording(source, text, opts)) out.push(q);
  }
  return out;
}

/** Inserts candidates as new items; returns how many were new. */
export async function insertItems(sql: Sql, cands: Candidate[], queryId: string): Promise<number> {
  const rows = new Map<string, Record<string, unknown>>();
  for (const c of cands) {
    const n = normalizeUrl(c.url);
    if (!n || rows.has(n.url_norm)) continue;
    rows.set(n.url_norm, {
      url: c.url,
      url_norm: n.url_norm,
      page_url: c.page_url,
      image_url: c.image_url,
      domain: n.domain,
      platform: n.platform,
      handle_norm: c.handle_norm ?? n.handle_norm,
      source: c.source,
      query_id: queryId,
      title: c.title?.slice(0, 500) ?? null,
      snippet: c.snippet?.slice(0, 1000) ?? null,
      tags: (c.tags ?? []).filter((t) => /^[a-z_]{1,32}$/.test(t)),
      stage: "new",
    });
  }
  if (rows.size === 0) return 0;
  const inserted = await sql`
    insert into public.item ${sql([...rows.values()])}
    on conflict (url_norm) do nothing
    returning id`;
  return inserted.length;
}

/** A short error code that is safe to store and log (never a message that could hold a URL). */
function errorCode(e: unknown): string {
  if (e instanceof SourceError) return e.message;
  const code = (e as { code?: unknown })?.code;
  return typeof code === "string" && /^[\w]{1,12}$/.test(code) ? `db_${code}` : "internal";
}

/** Runs one query: spends budget before every call, and follows the next page while it keeps paying off. */
async function runQuery(sql: Sql, source: SourceName, q: QueryRow, variants: string[]) {
  const first = expandQuery(source, q, variants);
  const text = first.text;
  let opts = first.opts;
  const out = { calls: 0, results: 0, fresh: 0, budgetHit: false };
  while (true) {
    if (!(await spendBudget(sql, source, SOURCES[source]!.cost(text, opts)))) {
      out.budgetHit = true;
      return out;
    }
    const r = await searchSource(source, text, opts);
    const fresh = await insertItems(sql, r.candidates, q.id);
    out.calls++;
    out.results += r.candidates.length;
    out.fresh += fresh;
    if (!r.next || out.calls >= MAX_PAGES || fresh < (SOURCES[source]!.followMinNew ?? FOLLOW_MIN_NEW)) return out;
    opts = { ...opts, pageToken: r.next };
  }
}

async function runSource(sql: Sql, source: SourceName, lastError: string | null, trigger: Trigger, deadline: number): Promise<SourceResult> {
  const label = SOURCE_LABEL(source);
  const variants = getNameVariants();
  const res: SourceResult = { source, queries: 0, results: 0, new_items: 0, error: null };
  const def = SOURCES[source];
  if (!def) return { ...res, error: "not_wired" };
  const queries = await pickQueries(sql, source, def.perRun, variants);
  if (queries.length === 0) return { ...res, error: "no_queries" };

  const [run] = await sql<{ id: string }[]>`
    insert into public.scan_run (source, trigger, mode) values (${source}, ${trigger}, ${getMode()}) returning id`;

  for (const q of queries) {
    if (Date.now() > deadline) break;
    try {
      const r = await runQuery(sql, source, q, variants);
      if (r.calls === 0) {
        res.error = "budget";
        break;
      }
      res.queries++;
      res.results += r.results;
      res.new_items += r.fresh;
      await sql`update public.query
                   set runs = runs + 1, last_run_at = now(), new_items = new_items + ${r.fresh}
                 where id = ${q.id}`;
      if (r.budgetHit) {
        res.error = "budget";
        break;
      }
    } catch (e) {
      res.error = errorCode(e);
      // Move a failing query to the back of the rotation so it cannot block the others.
      await sql`update public.query set last_run_at = now() where id = ${q.id}`;
      break;
    }
  }

  await sql`update public.scan_run
               set queries = ${res.queries}, results = ${res.results}, new_items = ${res.new_items},
                   error = ${res.error}, ended_at = now()
             where id = ${run.id}`;
  await sql`update public.source_budget
               set last_error = ${res.error},
                   last_run_at = case when ${res.queries} > 0 then now() else last_run_at end
             where source = ${source}`;

  const data = { source, scan_run_id: run.id, queries: res.queries, results: res.results, new_items: res.new_items, error: res.error };
  if (res.queries > 0) {
    const n = res.new_items;
    await logEvent(sql, {
      agent: "scout",
      action: "scan",
      message: `Found ${n} new result${n === 1 ? "" : "s"} on ${label}`,
      data,
    });
  }
  if (res.error === "budget" && lastError !== "budget") {
    await logEvent(sql, { agent: "scout", action: "budget_exhausted", message: `Search budget used up for ${label}`, data });
  } else if (res.error === "http_429") {
    // Rate limits are soft (GDELT throttles shared cloud IPs): log only when they start.
    if (lastError !== "http_429") await logEvent(sql, { agent: "scout", action: "rate_limited", message: `${label} is rate-limiting us; will retry`, data });
  } else if (res.error && res.error !== "budget") {
    await logEvent(sql, { agent: "scout", action: "scan_error", message: `${label} search failed (${res.error})`, data });
  }
  console.log(JSON.stringify({ fn: "scan", ...data }));
  return res;
}
