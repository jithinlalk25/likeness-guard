// Dashboard API (types: web/lib/types.ts). Every route needs a session token, and every
// response body passes through redactDeep() so Subject A's name never leaves the server.
import { Hono } from "npm:hono@4.13.14";
import type postgres from "npm:postgres@3.4.5";
import { requireSession, signGoLink, verifyGoLink } from "../_shared/auth.ts";
import { getSql } from "../_shared/db.ts";
import { logEvent } from "../_shared/events.ts";
import { investigatorRunsToday } from "../_shared/investigator_runs.ts";
import { corsHeaders, json } from "../_shared/http.ts";
import { redactDeep } from "../_shared/redact.ts";
import { getSettings, setSetting } from "../_shared/settings.ts";
import type {
  AllowlistRow, DomainClassRow, DraftRow, EvalResultRow, EventRow, EvidenceRow, ItemRow, QueryRow, ReviewTaskRow,
} from "../_shared/types.ts";
import { checkUrl } from "../_shared/safe_fetch.ts";
import { normalizeUrl } from "../_shared/url.ts";
import { draftOut, eventOut, hiddenSql, realEvent, stampConfirmedDrafts, itemDetail, itemSummary, loadCases, loadClocks, loadSources, loadTasks, reviewRiskSql } from "./data.ts";
import {
  allowlistEntryFor, checkDecision, checkSendToReview, contentHidden, settingsChanges, normalizeDomain, normalizeHandle, redirectTarget,
  validateSettingsPatch,
} from "./logic.ts";
import { loadGateRoutes, loadTimeToStaged, workerOk } from "./overview.ts";

type Sql = postgres.Sql;
type Frag = postgres.PendingQuery<postgres.Row[]>;

const send = (data: unknown, status = 200) => json(redactDeep(data), status);
const fail = (error: string, status: number, extra: Record<string, unknown> = {}) => send({ error, ...extra }, status);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isUuid = (s: unknown): s is string => typeof s === "string" && UUID.test(s);
const limitOf = (v: string | undefined, dflt = 50, max = 200) => Math.min(max, Math.max(1, Number(v) || dflt));
const and = (sql: Sql, conds: Frag[]) => conds.reduce((a, b) => sql`${a} and ${b}`, sql`true`);
const bodyOf = async (req: Request): Promise<Record<string, unknown>> => {
  const b = await req.json().catch(() => null);
  return b && typeof b === "object" && !Array.isArray(b) ? b : {};
};

/** Start of today in India, as SQL. */
const dayStart = (sql: Sql) => sql`(ist_today()::timestamp at time zone 'Asia/Kolkata')`;

const ITEM_STAGES = ["new", "verify", "analyze", "gate", "cluster", "done", "dropped", "error"];
const ROUTES = ["auto", "review", "ignore", "minor_stop"];
/** Every value item.source can take (search sources plus hand-added items). */
const SOURCES = [
  "serper_web", "serper_images", "serper_videos", "lens", "youtube",
  "serper_news", "youtube_handles", "brightdata_lens", "brightdata_shorts", "brightdata_bing", "exa", "bing_images",
  "google_short_videos", "bing_videos", "bing_reverse_image", "google_play", "ads_transparency",
  "dailymotion", "gdelt", "rss", "huggingface", "wordpress",
  "urlscan", "fishaudio", "vision", "manual",
];
const CASE_STAGES = ["evidence", "draft", "check", "staged", "review", "removed", "closed"];
const RELATIONSHIPS = ["official", "agency", "production", "family", "press", "other"];

const app = new Hono().basePath("/api");

app.use("*", async (c, next) => {
  if (c.req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  // GET /go is a browser navigation without a token: its signed query string is the auth.
  if (c.req.method === "GET" && c.req.path === "/api/go") return await next();
  const denied = await requireSession(c.req.raw);
  if (denied) return denied;
  await next();
});

app.notFound(() => fail("not_found", 404));
app.onError((e) => {
  console.error(JSON.stringify({ fn: "api", error: e instanceof Error ? e.name : "unknown", code: (e as { code?: unknown }).code }));
  return fail("internal", 500);
});

// ---------------------------------------------------------------- overview

app.get("/overview", async () => {
  const sql = getSql();
  const [s, [n], sources, clocks, gateRoutes, speed, review] = await Promise.all([
    getSettings(sql),
    sql`
      select
        (select count(*) from item where first_seen_at >= ${dayStart(sql)}) as found_today,
        (select count(*) from item where first_seen_at >= now() - interval '7 days') as found_week,
        (select count(*) from item) as total_items,
        (select count(*) from item where stage in ('new', 'verify', 'analyze', 'gate', 'cluster')) as in_pipeline,
        (select count(*) from item where route = 'auto') as auto,
        (select count(*) from review_task where decision is null) as review_open,
        (select count(*) from item where route = 'ignore') as ignored,
        (select count(*) from item where route = 'minor_stop') as minor_stop,
        (select count(*) from cases where stage <> 'closed') as open_cases,
        (select count(*) from cases where stage = 'staged') as staged_cases,
        (select count(*) from item where case_id is not null and live_state = 'live') as live_items,
        (select count(*) from item where case_id is not null and live_state = 'down') as down_items,
        (select round(100.0 * count(*) filter (where route = 'auto')
                      / nullif(count(*) filter (where route in ('auto', 'review')), 0), 1)
           from item where gated_at >= now() - interval '7 days') as auto_pct,
        (select coalesce(sum(cost_usd), 0) from llm_call where at >= ${dayStart(sql)}) as spend_today,
        (select count(*) from llm_call where at >= ${dayStart(sql)}) as calls_today,
        (select max(started_at) from scan_run) as last_scan_at,
        (select max(at) from event where agent = 'verifier' and action = 'verified' and ${realEvent(sql)}) as worker_checked_at,
        (select max(at) from event where agent = 'verifier' and action = 'worker_unavailable' and ${realEvent(sql)}) as worker_down_at,
        (select coalesce(json_object_agg(stage, k), '{}') from (select stage, count(*) as k from item
            where stage in ('new', 'verify', 'analyze', 'gate', 'cluster') group by stage) x) as item_stages,
        (select coalesce(json_object_agg(stage, k), '{}') from (select stage, count(*) as k from cases
            where stage in ('evidence', 'draft', 'check', 'staged') group by stage) x) as case_stages`,
    loadSources(sql),
    loadClocks(sql),
    loadGateRoutes(sql),
    loadTimeToStaged(sql),
    reviewCounts(sql),
  ]);
  const last = s.last_scan_now_at ? new Date(s.last_scan_now_at).getTime() : 0;
  const availableAt = last + s.scan_now_cooldown_min * 60_000;
  return send({
    status: {
      engine_paused: s.engine_paused,
      ai_paused_today: n.spend_today >= s.claude_daily_cap_usd,
      last_scan_at: n.last_scan_at?.toISOString() ?? null,
      worker_ok: workerOk(n.worker_checked_at, n.worker_down_at),
    },
    counts: {
      found_today: n.found_today, found_week: n.found_week, total_items: n.total_items, in_pipeline: n.in_pipeline,
      auto: n.auto, review_open: n.review_open, ignored: n.ignored, minor_stop: n.minor_stop,
      open_cases: n.open_cases, staged_cases: n.staged_cases, live_items: n.live_items, down_items: n.down_items,
      review_harm: review.harm, review_low: review.low,
    },
    gate_routes: gateRoutes,
    auto_pct: n.auto_pct,
    median_time_to_staged_s: speed.median_s,
    time_to_staged: speed,
    pipeline: { items: n.item_stages, cases: n.case_stages },
    sources,
    claude: { spend_today_usd: n.spend_today, cap_usd: s.claude_daily_cap_usd, calls_today: n.calls_today },
    clocks: clocks.slice(0, 10),
    scan_now: { available_at: availableAt > Date.now() ? new Date(availableAt).toISOString() : null },
  });
});

// ---------------------------------------------------------------- events and items

app.get("/events", async (c) => {
  const sql = getSql();
  const q = c.req.query();
  const conds: Frag[] = [realEvent(sql)];
  if (q.after && Number.isInteger(Number(q.after))) conds.push(sql`id > ${Number(q.after)}`);
  if (q.before && Number.isInteger(Number(q.before))) conds.push(sql`id < ${Number(q.before)}`);
  if (q.agent) conds.push(sql`agent = ${q.agent}`);
  if (q.case_id) {
    if (!isUuid(q.case_id)) return fail("bad_id", 400);
    conds.push(sql`case_id = ${q.case_id}`);
  }
  if (q.item_id) {
    if (!isUuid(q.item_id)) return fail("bad_id", 400);
    conds.push(sql`item_id = ${q.item_id}`);
  }
  // Per-item detail events stay out of the main feed unless asked for or scoped to an item/case.
  if (!q.item_id && !q.case_id && q.detail !== "1") conds.push(sql`(data ->> 'detail') is distinct from 'true'`);
  const rows = await sql<EventRow[]>`
    select * from event where ${and(sql, conds)} order by id desc limit ${limitOf(q.limit)}`;
  return send({ events: rows.map(eventOut) });
});

app.get("/items", async (c) => {
  const sql = getSql();
  const q = c.req.query();
  const conds: Frag[] = [];
  if (q.stage) {
    if (!ITEM_STAGES.includes(q.stage)) return fail("bad_stage", 400);
    conds.push(sql`stage = ${q.stage}`);
  }
  if (q.route) {
    if (!ROUTES.includes(q.route)) return fail("bad_route", 400);
    conds.push(sql`route = ${q.route}`);
  }
  if (q.source) {
    if (!SOURCES.includes(q.source)) return fail("bad_source", 400);
    conds.push(sql`source = ${q.source}`);
  }
  if (q.q) {
    const like = `%${q.q.replace(/[\\%_]/g, "\\$&")}%`;
    // Titles of hidden (adult) items are never searched: domain only for those.
    conds.push(sql`(domain ilike ${like} or (title ilike ${like} and not ${hiddenSql(sql)}))`);
  }
  if (q.before) {
    const t = new Date(q.before);
    if (isNaN(t.getTime())) return fail("bad_before", 400);
    conds.push(sql`first_seen_at < ${t}`);
  }
  const rows = await sql<ItemRow[]>`
    select * from item where ${and(sql, conds)} order by first_seen_at desc limit ${limitOf(q.limit)}`;
  return send({ items: rows.map(itemSummary) });
});

app.get("/item", async (c) => {
  const id = c.req.query("id");
  if (!isUuid(id)) return fail("bad_id", 400);
  const sql = getSql();
  const [item] = await sql<ItemRow[]>`select * from item where id = ${id}`;
  if (!item) return fail("not_found", 404);
  const events = await sql<EventRow[]>`select * from event where item_id = ${id} and ${realEvent(sql)} order by id desc limit 100`;
  return send({ item: itemDetail(item), events: events.map(eventOut) });
});

app.post("/items", async (c) => {
  const b = await bodyOf(c.req.raw);
  const raw = typeof b.url === "string" ? b.url.trim() : "";
  const n = raw.length <= 2048 ? normalizeUrl(raw) : null;
  // No internal or non-public hosts (IP literals that aren't globally routable, localhost, .local, ...).
  if (!n || !checkUrl(raw).ok || !checkUrl(n.url_norm).ok) return fail("bad_url", 400);
  const sql = getSql();
  const [row] = await sql<{ id: string }[]>`
    insert into item (url, url_norm, page_url, domain, platform, handle_norm, source, stage)
    values (${raw}, ${n.url_norm}, ${raw}, ${n.domain}, ${n.platform}, ${n.handle_norm}, 'manual', 'new')
    on conflict (url_norm) do nothing
    returning id`;
  if (!row) {
    const [existing] = await sql<{ id: string }[]>`select id from item where url_norm = ${n.url_norm}`;
    return fail("exists", 409, { item_id: existing?.id ?? null });
  }
  const note = typeof b.note === "string" && b.note.trim() ? b.note.trim().slice(0, 500) : null;
  await logEvent(sql, {
    agent: "human", action: "item_added", item_id: row.id,
    message: `Added a link by hand on ${n.domain}`, data: note ? { note } : null,
  });
  return send({ item_id: row.id, stage: "new" }, 201);
});

// An ignored item can be sent back to a person: it re-enters the pipeline at the Clusterer,
// which puts it in a case and opens a review task with the reasons in rules_fired (incl. H1).
app.post("/items/review", async (c) => {
  const b = await bodyOf(c.req.raw);
  if (!isUuid(b.item_id)) return fail("bad_id", 400);
  const comment = typeof b.comment === "string" && b.comment.trim() ? b.comment.trim().slice(0, 2000) : null;
  const sql = getSql();
  const [item] = await sql<ItemRow[]>`
    update item
       set route = 'review', stage = 'cluster', attempts = 0, lease_until = null, error = null,
           rules_fired = case when 'H1' = any(coalesce(rules_fired, '{}')) then rules_fired
                              else array_append(coalesce(rules_fired, '{}'), 'H1') end
     where id = ${b.item_id} and route = 'ignore'
    returning *`;
  if (!item) {
    const [row] = await sql<{ route: string | null }[]>`select route from item where id = ${b.item_id}`;
    if (!row) return fail("not_found", 404);
    const code = checkSendToReview(row.route) ?? "not_ignored";
    return fail(code, 409, code === "minor_stop" ? { message: "Items about a possible minor are never reopened." } : {});
  }
  await logEvent(sql, {
    agent: "human", action: "sent_to_review", item_id: item.id,
    message: `Sent an ignored item${item.domain ? ` on ${item.domain}` : ""} to review`,
    data: comment ? { comment } : null,
  });
  return send({ ok: true, item: itemDetail(item) });
});

// ---------------------------------------------------------------- cases

app.get("/cases", async (c) => {
  const sql = getSql();
  const stage = c.req.query("stage") ?? "open";
  let where: Frag;
  if (stage === "open") where = sql`c.stage <> 'closed'`;
  else if (stage === "all") where = sql`true`;
  else if (CASE_STAGES.includes(stage)) where = sql`c.stage = ${stage}`;
  else return fail("bad_stage", 400);
  return send({ cases: await loadCases(sql, where) });
});

app.get("/case", async (c) => {
  const id = c.req.query("id");
  if (!isUuid(id)) return fail("bad_id", 400);
  const sql = getSql();
  const [kase] = await loadCases(sql, sql`c.id = ${id}`);
  if (!kase) return fail("not_found", 404);
  const [items, evidence, drafts, events, tasks] = await Promise.all([
    sql<ItemRow[]>`select * from item where case_id = ${id} order by first_seen_at`,
    sql<EvidenceRow[]>`select * from evidence where case_id = ${id} order by captured_at`,
    sql<DraftRow[]>`select * from draft where case_id = ${id} order by created_at desc`,
    sql<EventRow[]>`
      select * from event
       where (case_id = ${id} or item_id in (select i.id from item i where i.case_id = ${id}))
         and ${realEvent(sql)}
       order by id desc limit 200`,
    sql<ReviewTaskRow[]>`
      select * from review_task
       where case_id = ${id} or item_id in (select i.id from item i where i.case_id = ${id})
       order by created_at desc`,
  ]);
  // Page text captured from adult content is not shown either (same rule as item text).
  const hiddenItems = new Set(items.filter(contentHidden).map((i) => i.id));
  return send({
    case: kase,
    items: items.map(itemDetail),
    evidence: evidence.map((e) => ({
      id: e.id, item_id: e.item_id, kind: e.kind, sha256: e.sha256, captured_at: e.captured_at.toISOString(),
      data: e.kind === "page_text" && e.item_id && hiddenItems.has(e.item_id) ? { hidden: "adult content" } : e.data,
    })),
    drafts: drafts.map(draftOut),
    events: events.map(eventOut),
    review_tasks: await loadTasks(sql, tasks),
  });
});

// ---------------------------------------------------------------- review

/** Open review tasks in the review_task t / item i join, with their risk score (see reviewRiskSql). */
type RiskTaskRow = ReviewTaskRow & { risk: number | null };
/** "Likely harm" needs a signal beyond a strong face match (weight 1): a clear photo of her is not harm. */
const HARM_MIN = 2;
const bucketOf = (t: RiskTaskRow) => (t.decision || t.risk == null ? null : t.risk >= HARM_MIN ? "harm" : "low");

async function reviewCounts(sql: Sql) {
  const [n] = await sql<{ harm: number; low: number }[]>`
    select count(*) filter (where r >= ${HARM_MIN})::int as harm, count(*) filter (where r < ${HARM_MIN})::int as low
      from (select ${reviewRiskSql(sql)} as r
              from review_task t left join item i on i.id = t.item_id
             where t.decision is null) s`;
  return n;
}

async function tasksOut(sql: Sql, rows: RiskTaskRow[]) {
  const tasks = await loadTasks(sql, rows);
  return tasks.map((t, k) => ({ ...t, risk: rows[k].decision ? null : rows[k].risk, bucket: bucketOf(rows[k]) }));
}

app.get("/review", async (c) => {
  const sql = getSql();
  const q = c.req.query();
  const status = q.status ?? "open";
  if (status !== "open" && status !== "decided") return fail("bad_status", 400);
  const bucket = q.bucket ?? "all";
  if (!["harm", "low", "all"].includes(bucket)) return fail("bad_bucket", 400);
  const limit = limitOf(q.limit, 100, 200);
  const offset = Math.max(0, Math.floor(Number(q.offset) || 0));
  const counts = await reviewCounts(sql);

  // Deep link: one task by id, open or decided.
  if (q.task !== undefined) {
    if (!isUuid(q.task)) return fail("bad_id", 400);
    const rows = await sql<RiskTaskRow[]>`
      select t.*, ${reviewRiskSql(sql)} as risk
        from review_task t left join item i on i.id = t.item_id where t.id = ${q.task}`;
    if (!rows.length) return fail("not_found", 404);
    return send({ tasks: await tasksOut(sql, rows), total: 1, counts });
  }

  if (status === "decided") {
    const [rows, [{ n }]] = await Promise.all([
      sql<RiskTaskRow[]>`
        select t.*, null::int as risk from review_task t
         where t.decision is not null order by t.decided_at desc limit ${limit} offset ${offset}`,
      sql<{ n: number }[]>`select count(*)::int as n from review_task where decision is not null`,
    ]);
    return send({ tasks: await tasksOut(sql, rows), total: n, counts });
  }

  const risk = reviewRiskSql(sql);
  const cond = bucket === "harm" ? sql`${risk} >= ${HARM_MIN}` : bucket === "low" ? sql`${risk} < ${HARM_MIN}` : sql`true`;
  // Highest risk first, then newest first.
  const rows = await sql<RiskTaskRow[]>`
    select t.*, ${reviewRiskSql(sql)} as risk
      from review_task t left join item i on i.id = t.item_id
     where t.decision is null and ${cond}
     order by risk desc, t.created_at desc, t.id
     limit ${limit} offset ${offset}`;
  const total = bucket === "harm" ? counts.harm : bucket === "low" ? counts.low : counts.harm + counts.low;
  return send({ tasks: await tasksOut(sql, rows), total, counts });
});

const DECISION_MESSAGES: Record<string, string> = {
  "item:confirm": "Confirmed a held item; its case goes ahead",
  "item:false_positive": "Marked a held item as a false positive",
  "item:whitelist": "Allowlisted the account or site and dismissed the item",
  "item:leave_alone": "Chose to leave a held item alone",
  "case:confirm": "Accepted the drafts; the case is staged",
  "case:false_positive": "Closed a case as a false positive",
  "case:leave_alone": "Closed a case: leave alone",
};

/** Recomputes a case's item count and platforms; an empty case is closed. */
async function recountCase(sql: Sql, caseId: string) {
  await sql`
    update cases c
       set item_count = s.n,
           platforms  = s.platforms,
           stage      = case when s.n = 0 then 'closed' else c.stage end,
           closed_at  = case when s.n = 0 then now() else c.closed_at end
      from (select count(*)::int as n,
                   coalesce(array_agg(distinct platform) filter (where platform is not null), '{}') as platforms
              from item where case_id = ${caseId}) s
     where c.id = ${caseId}`;
}

type DecideError = { error: string; status: number };

/**
 * Decides one review task in its own transaction: the single place where a decision changes items,
 * cases and the allowlist. `lowOnly` refuses a task that is no longer in the low bucket (bulk
 * "leave alone" must never touch a likely-harm task); `log: false` skips the per-task event (the
 * bulk route logs one event for the whole batch).
 */
async function decideTask(
  sql: Sql, taskId: string, decision: string, comment: string | null,
  opts: { lowOnly?: boolean; log?: boolean } = {},
): Promise<DecideError | null> {
  return await sql.begin(async (tx) => {
    const [t] = await tx<ReviewTaskRow[]>`select * from review_task where id = ${taskId} for update`;
    if (!t) return { error: "not_found", status: 404 };
    if (t.decision) return { error: "already_decided", status: 409 };
    const bad = checkDecision(t.kind, decision, comment);
    if (bad) return { error: bad, status: 400 };
    if (opts.lowOnly) {
      const [{ risk }] = await tx<{ risk: number }[]>`
        select ${reviewRiskSql(tx)} as risk from review_task t left join item i on i.id = t.item_id where t.id = ${t.id}`;
      if (risk >= HARM_MIN) return { error: "not_low", status: 409 };
    }

    let caseId = t.case_id;
    if (t.kind === "item") {
      const [item] = await tx<ItemRow[]>`select * from item where id = ${t.item_id} for update`;
      if (!item) return { error: "not_found", status: 404 };
      caseId = item.case_id ?? caseId;
      if (decision === "confirm") {
        if (item.case_id) {
          await tx`
            update cases set confirmed = true, lease_until = null, attempts = 0,
                   stage = case when stage = 'closed' then stage else 'evidence' end
             where id = ${item.case_id}`;
        }
      } else {
        if (decision === "whitelist") {
          const entry = allowlistEntryFor(item);
          if (!entry) return { error: "nothing_to_allowlist", status: 400 };
          await tx`
            insert into allowlist (platform, handle_norm, domain, relationship, note, added_by)
            values (${entry.platform}, ${entry.handle_norm}, ${entry.domain}, 'other', ${comment}, 'human')`;
        }
        await tx`update item set route = 'ignore', case_id = null where id = ${item.id}`;
        if (item.case_id) await recountCase(tx, item.case_id);
      }
    } else if (decision === "confirm") {
      await tx`update cases set stage = 'staged', staged_at = now(), lease_until = null where id = ${t.case_id}`;
      await stampConfirmedDrafts(tx, t.case_id!);
    } else {
      await tx`update cases set stage = 'closed', closed_at = now(), lease_until = null where id = ${t.case_id}`;
    }

    await tx`update review_task set decision = ${decision}, comment = ${comment}, decided_at = now() where id = ${t.id}`;
    if (opts.log !== false) {
      await logEvent(tx, {
        agent: "human", action: "review_decided", item_id: t.item_id, case_id: caseId,
        message: DECISION_MESSAGES[`${t.kind}:${decision}`], data: { task_id: t.id, decision },
      });
    }
    return null;
  });
}

app.post("/review/decide", async (c) => {
  const b = await bodyOf(c.req.raw);
  if (!isUuid(b.task_id)) return fail("bad_id", 400);
  const comment = typeof b.comment === "string" && b.comment.trim() ? b.comment.trim().slice(0, 2000) : null;
  const sql = getSql();
  const outcome = await decideTask(sql, b.task_id, b.decision as string, comment);
  if (outcome) return fail(outcome.error, outcome.status);
  const rows = await sql<RiskTaskRow[]>`select *, null::int as risk from review_task where id = ${b.task_id}`;
  const [task] = await tasksOut(sql, rows);
  return send({ ok: true, task });
});

const BULK_MAX = 500;
/** Stop starting new decisions after this long, well inside the Edge Function time limit. */
const BULK_BUDGET_MS = 90_000;

// "Leave alone" for every open low-signal task (bucket "low"), or for a list of task ids. Each task
// goes through decideTask(), so the state changes are exactly those of POST /review/decide.
app.post("/review/bulk", async (c) => {
  const b = await bodyOf(c.req.raw);
  const sql = getSql();
  let ids: string[];
  let lowOnly: boolean;
  if (b.task_ids !== undefined) {
    const raw = b.task_ids;
    if (!Array.isArray(raw) || !raw.length || raw.length > BULK_MAX || !raw.every(isUuid)) return fail("bad_ids", 400);
    ids = [...new Set(raw as string[])];
    lowOnly = false;
  } else if (b.bucket === "low") {
    const rows = await sql<{ id: string }[]>`
      select t.id from review_task t left join item i on i.id = t.item_id
       where t.decision is null and ${reviewRiskSql(sql)} < ${HARM_MIN}
       order by t.created_at limit ${BULK_MAX}`;
    ids = rows.map((r) => r.id);
    lowOnly = true;
  } else {
    return fail("bucket_or_ids_required", 400, { message: 'Send { "bucket": "low" } or { "task_ids": [...] }.' });
  }
  const comment = typeof b.comment === "string" && b.comment.trim()
    ? b.comment.trim().slice(0, 2000)
    : lowOnly ? "Bulk: low signal" : "Bulk: leave alone";

  const stopAt = Date.now() + BULK_BUDGET_MS;
  let decided = 0, skipped = 0, processed = 0;
  for (const id of ids) {
    if (Date.now() > stopAt) break;
    processed++;
    if (await decideTask(sql, id, "leave_alone", comment, { lowOnly, log: false })) skipped++;
    else decided++;
  }
  const remaining = lowOnly ? (await reviewCounts(sql)).low : ids.length - processed;
  if (decided) {
    await logEvent(sql, {
      agent: "human", action: "review_bulk_decided",
      message: lowOnly
        ? `Left ${decided} low-signal held ${decided === 1 ? "item" : "items"} alone in one step`
        : `Left ${decided} held ${decided === 1 ? "task" : "tasks"} alone in one step`,
      data: { count: decided, decision: "leave_alone", bucket: lowOnly ? "low" : null },
    });
  }
  return send({ ok: true, decided, skipped, remaining });
});

app.post("/review/investigate", async (c) => {
  const b = await bodyOf(c.req.raw);
  if (!isUuid(b.task_id)) return fail("bad_id", 400);
  const sql = getSql();
  const [t] = await sql<ReviewTaskRow[]>`select * from review_task where id = ${b.task_id}`;
  if (!t) return fail("not_found", 404);

  const s = await getSettings(sql);
  // Runs are counted from the append-only event log, so deleting tasks can't reset the limit.
  if (await investigatorRunsToday(sql) >= s.investigator_daily_runs) return fail("investigator_limit", 429);
  const [{ spend }] = await sql`select coalesce(sum(cost_usd), 0) as spend from llm_call where at >= ${dayStart(sql)}`;
  if (spend >= s.claude_daily_cap_usd) return fail("ai_paused", 503);

  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/investigate`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-cron-secret": Deno.env.get("CRON_SECRET") ?? "" },
    body: JSON.stringify({ task_id: t.id }),
    signal: AbortSignal.timeout(140_000),
  }).catch(() => null);
  if (!res) return fail("investigate_failed", 502);
  if (res.status === 404) {
    await res.body?.cancel();
    return fail("not_built", 501, { message: "The Investigator is not deployed yet." });
  }
  const out = await res.json().catch(() => null);
  if (!res.ok) return send(out ?? { error: "investigate_failed" }, res.status);
  return send({ report: out?.report ?? out });
});

// ---------------------------------------------------------------- Open link (signed redirect)
// Response bodies are redacted, so a URL containing the name cannot be opened from the
// dashboard. POST /link hands out a 60-second signed URL; GET /go checks it and redirects.
// The Location header of /go is the only place an unredacted URL leaves the server.

const EXPIRED_TEXT = "This link has expired. Go back and click Open link again.";
const plain = (text: string, status: number) =>
  new Response(text, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

app.post("/link", async (c) => {
  const b = await bodyOf(c.req.raw);
  if (!isUuid(b.item_id)) return fail("bad_id", 400);
  const [item] = await getSql()<Pick<ItemRow, "id" | "route">[]>`select id, route from item where id = ${b.item_id}`;
  if (!item) return fail("not_found", 404);
  if (item.route === "minor_stop") return fail("minor_stop", 409, { message: "Links to a possible minor are never opened." });
  const { i, e, s } = await signGoLink(item.id);
  const q = new URLSearchParams({ i, e: String(e), s });
  return send({
    url: `${Deno.env.get("SUPABASE_URL")}/functions/v1/api/go?${q}`,
    expires_at: new Date(e * 1000).toISOString(),
  });
});

app.get("/go", async (c) => {
  const { i, e, s } = c.req.query();
  if (!isUuid(i) || !(await verifyGoLink(i, e, s))) return plain(EXPIRED_TEXT, 403);
  const sql = getSql();
  const [item] = await sql<Pick<ItemRow, "id" | "url" | "route">[]>`select id, url, route from item where id = ${i}`;
  if (!item) return plain("This item no longer exists.", 404);
  if (item.route === "minor_stop") return plain("Links to a possible minor are never opened.", 403);
  const target = redirectTarget(item.url);
  if (!target) return plain("This link is not a web address and cannot be opened.", 400);
  await logEvent(sql, { agent: "human", action: "link_opened", item_id: item.id, message: "Opened an item's link" });
  return new Response(null, {
    status: 302,
    headers: { Location: target, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
});

// ---------------------------------------------------------------- drafts and scanning

app.post("/draft/preview", async (c) => {
  const b = await bodyOf(c.req.raw);
  if (!isUuid(b.draft_id)) return fail("bad_id", 400);
  const sql = getSql();
  const [d] = await sql<DraftRow[]>`select * from draft where id = ${b.draft_id}`;
  if (!d) return fail("not_found", 404);
  if (!d.preview) return fail("not_ready", 409, { message: "This draft has no preview yet." });
  const [{ previewed_at }] = await sql<{ previewed_at: Date }[]>`
    update draft set previewed_at = now() where id = ${d.id} returning previewed_at`;
  await logEvent(sql, {
    agent: "human", action: "send_previewed", case_id: d.case_id,
    message: "Opened a send preview; nothing was sent", data: { draft_id: d.id, route: d.route },
  });
  return send({
    preview: d.preview,
    banner: "Likeness Guard never sends. Filing is switched off until there is a signed mandate.",
    previewed_at: previewed_at.toISOString(),
  });
});

app.post("/scan-now", async () => {
  const sql = getSql();
  const s = await getSettings(sql);
  if (s.engine_paused) return fail("engine_paused", 409);
  // Claim the cooldown atomically so two clicks cannot both start a scan.
  const [claimed] = await sql<{ started_at: string }[]>`
    update settings set value = to_jsonb(now())
     where key = 'last_scan_now_at'
       and (value = 'null'::jsonb
            or (value #>> '{}')::timestamptz <= now() - make_interval(mins => ${s.scan_now_cooldown_min}))
    returning value #>> '{}' as started_at`;
  if (!claimed) {
    const [{ v }] = await sql<{ v: string | null }[]>`select value #>> '{}' as v from settings where key = 'last_scan_now_at'`;
    const at = new Date(new Date(v ?? Date.now()).getTime() + s.scan_now_cooldown_min * 60_000);
    return fail("cooldown", 429, { available_at: at.toISOString() });
  }
  const scan = fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/scan`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-cron-secret": Deno.env.get("CRON_SECRET") ?? "" },
    body: JSON.stringify({ trigger: "scan_now" }),
  })
    .then((r) => r.body?.cancel())
    .catch((e) => console.error(JSON.stringify({ fn: "api", scan_now: e instanceof Error ? e.name : "unknown" })));
  // Keep the isolate alive until the scan request completes, without making the user wait.
  (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime?.waitUntil(scan);
  await logEvent(sql, { agent: "human", action: "scan_now", message: "Started a scan from the dashboard" });
  return send({ ok: true, started_at: new Date(claimed.started_at).toISOString() }, 202);
});

// ---------------------------------------------------------------- settings

async function settingsPayload(sql: Sql) {
  const [s, allowlist, domainClasses, queries, sources, [{ faces }]] = await Promise.all([
    getSettings(sql),
    sql<AllowlistRow[]>`select * from allowlist order by created_at desc`,
    sql<DomainClassRow[]>`select * from domain_class order by class, domain`,
    sql<QueryRow[]>`select * from query order by source, created_at`,
    loadSources(sql),
    sql<{ faces: number }[]>`select count(*) as faces from reference_face`,
  ]);
  let lens = 0;
  return {
    settings: {
      engine_paused: s.engine_paused, claude_daily_cap_usd: s.claude_daily_cap_usd, face_bands: s.face_bands,
      pdq: s.pdq, gate_version: s.gate_version, investigator_daily_runs: s.investigator_daily_runs,
      scan_now_cooldown_min: s.scan_now_cooldown_min,
    },
    allowlist: allowlist.map((a) => ({ ...a, created_at: a.created_at.toISOString() })),
    domain_classes: domainClasses,
    queries: queries.map((q) => ({
      id: q.id, source: q.source, enabled: q.enabled, opts: q.opts ?? {}, runs: q.runs, new_items: q.new_items,
      template: q.source === "lens" ? `reference photo #${++lens}` : q.template, // never show photo URLs
      last_run_at: q.last_run_at?.toISOString() ?? null,
    })),
    sources,
    reference_faces: faces,
  };
}

app.get("/settings", async () => send(await settingsPayload(getSql())));

app.post("/settings", async (c) => {
  const v = validateSettingsPatch(await c.req.json().catch(() => null));
  if ("error" in v) return fail(v.error, 400, { message: v.message });
  const sql = getSql();
  await sql.begin(async (tx) => {
    // Only fields that differ from their current value are written and logged.
    const { changed, message } = settingsChanges(await getSettings(tx), v.patch);
    if (!message) return;
    for (const [k, val] of Object.entries(changed)) await setSetting(tx, k as keyof typeof changed, val as never);
    await logEvent(tx, { agent: "human", action: "settings_changed", message, data: changed });
  });
  return send(await settingsPayload(sql));
});

app.post("/allowlist", async (c) => {
  const b = await bodyOf(c.req.raw);
  const relationship = b.relationship as string;
  if (!RELATIONSHIPS.includes(relationship)) return fail("bad_relationship", 400);
  const handle = typeof b.handle === "string" && b.handle.trim() ? normalizeHandle(b.handle) : null;
  let domain: string | null = null;
  if (typeof b.domain === "string" && b.domain.trim()) {
    domain = normalizeDomain(b.domain);
    if (!domain) return fail("bad_domain", 400);
  }
  if (!handle && !domain) return fail("handle_or_domain_required", 400);
  const platform = typeof b.platform === "string" && b.platform.trim() ? b.platform.trim().toLowerCase() : null;
  const note = typeof b.note === "string" && b.note.trim() ? b.note.trim().slice(0, 500) : null;
  const sql = getSql();
  const [row] = await sql<{ id: string }[]>`
    insert into allowlist (platform, handle_norm, domain, relationship, note, added_by)
    values (${platform}, ${handle}, ${domain}, ${relationship}, ${note}, 'human') returning id`;
  await logEvent(sql, {
    agent: "human", action: "allowlist_added", message: `Added an allowlist entry (${relationship})`,
    data: { allowlist_id: row.id, platform },
  });
  return send({ ok: true, id: row.id });
});

app.post("/allowlist/delete", async (c) => {
  const b = await bodyOf(c.req.raw);
  if (!isUuid(b.id)) return fail("bad_id", 400);
  const sql = getSql();
  const rows = await sql`delete from allowlist where id = ${b.id} returning id`;
  if (!rows.length) return fail("not_found", 404);
  await logEvent(sql, {
    agent: "human", action: "allowlist_removed", message: "Removed an allowlist entry", data: { allowlist_id: b.id },
  });
  return send({ ok: true });
});

// Turns a search source on or off; scan skips sources whose source_budget.enabled is false.
app.post("/sources/toggle", async (c) => {
  const b = await bodyOf(c.req.raw);
  if (typeof b.source !== "string" || b.source === "manual" || !SOURCES.includes(b.source)) return fail("bad_source", 400);
  if (typeof b.enabled !== "boolean") return fail("bad_value", 400);
  const sql = getSql();
  const rows = await sql<{ before: boolean }[]>`
    update source_budget s set enabled = ${b.enabled}
      from (select enabled as before from source_budget where source = ${b.source}) old
     where s.source = ${b.source}
    returning old.before`;
  if (!rows.length) return fail("not_found", 404);
  if (rows[0].before !== b.enabled) {
    await logEvent(sql, {
      agent: "human", action: "source_toggled",
      message: `Turned ${b.enabled ? "on" : "off"} the ${b.source} search source`, data: { source: b.source, enabled: b.enabled },
    });
  }
  return send({ ok: true });
});

app.post("/queries/toggle", async (c) => {
  const b = await bodyOf(c.req.raw);
  if (!isUuid(b.id)) return fail("bad_id", 400);
  if (typeof b.enabled !== "boolean") return fail("bad_value", 400);
  const sql = getSql();
  const rows = await sql<{ source: string }[]>`update query set enabled = ${b.enabled} where id = ${b.id} returning source`;
  if (!rows.length) return fail("not_found", 404);
  await logEvent(sql, {
    agent: "human", action: "query_toggled",
    message: `Turned ${b.enabled ? "on" : "off"} a ${rows[0].source} query`, data: { query_id: b.id, enabled: b.enabled },
  });
  return send({ ok: true });
});

// ---------------------------------------------------------------- evals

app.get("/evals", async () => {
  const rows = await getSql()<EvalResultRow[]>`select * from eval_result order by suite, id`;
  return send({ results: rows.map((r) => ({ ...r, computed_at: r.computed_at.toISOString() })) });
});

Deno.serve(app.fetch);
