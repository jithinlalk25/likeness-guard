// Reads rows and shapes them into the API types in web/lib/types.ts.
import type postgres from "npm:postgres@3.4.5";
import type {
  CaseRow as CaseDb, DraftRow, EventRow, ItemRow, ReviewTaskRow, SourceBudgetRow,
} from "../_shared/types.ts";
import { bitsToHex, contentHidden, plainWords } from "./logic.ts";

type Sql = postgres.Sql;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

// ---------------------------------------------------------------- events

/** SQL twin of contentHidden() in logic.ts (null-safe): adult site, sexual label or intimate category. */
export const hiddenSql = (sql: Sql) =>
  sql`(coalesce(domain_class, '') = 'adult' or coalesce(nsfw_label, '') = 'sexual'
       or coalesce(llm_verdict ->> 'category', '') in ('morph', 'ncii', 'synthetic_ncii'))`;

/** Analyst categories that count as likely harm in the review queue. */
export const HARM_CATEGORIES = ["ncii", "synthetic_ncii", "morph", "scam_ad", "impersonation"];

/**
 * Risk score of an open review task, as SQL over `review_task t left join item i on i.id = t.item_id`.
 * Each signal outweighs every signal after it (powers of two), so sorting by the score ranks tasks by
 * case task, harm category, NSFW `sexual`, PDQ match, AI-model tag, adult site, then a strong face match.
 * 0 = the "low" bucket; anything above is "harm".
 */
export const reviewRiskSql = (sql: Sql) =>
  sql`(case when t.kind = 'case' then 64 else 0 end
     + case when coalesce(i.llm_verdict ->> 'category', '') in ${sql(HARM_CATEGORIES)} then 32 else 0 end
     + case when i.nsfw_label = 'sexual' then 16 else 0 end
     + case when i.pdq_match_item_id is not null then 8 else 0 end
     + case when coalesce(i.tags, '{}') && array['likeness_model', 'voice_model']::text[] then 4 else 0 end
     + case when i.domain_class = 'adult' then 2 else 0 end
     + case when i.face_band in ('certain', 'confident') then 1 else 0 end)`;

/** Events written by local test runs (LG_EVENT_TEST=1) never reach the dashboard. */
export const realEvent = (sql: Sql) => sql`(data ->> 'test') is distinct from 'true'`;

export function eventOut(e: EventRow) {
  return {
    id: e.id, at: iso(e.at), agent: e.agent, action: e.action, item_id: e.item_id, case_id: e.case_id,
    message: e.message ?? "", data: e.data,
  };
}

// ---------------------------------------------------------------- items

export function itemSummary(i: ItemRow) {
  const hidden = contentHidden(i);
  return {
    id: i.id, url: i.url, page_url: i.page_url, domain: i.domain, platform: i.platform, source: i.source,
    title: hidden ? null : i.title, stage: i.stage, route: i.route,
    category: (i.llm_verdict?.category as string | undefined) ?? null,
    face_band: i.face_band, face_sim: i.face_sim, nsfw_label: i.nsfw_label, other_faces: i.other_faces,
    pdq_match_dist: i.pdq_match_dist, name_match: i.name_match, live_state: i.live_state,
    case_id: i.case_id, first_seen_at: iso(i.first_seen_at), last_checked_at: iso(i.last_checked_at),
    content_hidden: hidden, rules_text: plainWords(i.rules_fired), drop_reason: i.drop_reason, tags: i.tags ?? [],
  };
}

export function itemDetail(i: ItemRow) {
  const hidden = contentHidden(i);
  return {
    ...itemSummary(i),
    image_url: i.image_url, snippet: hidden ? null : i.snippet, text_excerpt: hidden ? null : i.text_excerpt,
    handle_norm: i.handle_norm, domain_class: i.domain_class, sha256: i.sha256, pdq: bitsToHex(i.pdq),
    pdq_quality: i.pdq_quality, nsfw_score: i.nsfw_score, face_count: i.face_count, llm_verdict: i.llm_verdict,
    rules_fired: i.rules_fired ?? [], rules_text: plainWords(i.rules_fired),
    gate_version: i.gate_version, drop_reason: i.drop_reason, error: i.error, linked_hosts: i.linked_hosts ?? [],
  };
}

// ---------------------------------------------------------------- cases and clocks

interface ClockDb {
  case_id: string; draft_id: string; route: string; variant: string | null; category: string | null;
  staged_at: Date; due_hours: number; due_at: Date; tts: number | null;
}

/**
 * Legal clocks: non-superseded drafts on staged cases that were themselves staged (a draft that
 * still needs a recipient has no staged_at and no clock), soonest first.
 */
export async function loadClocks(sql: Sql, caseIds?: string[]) {
  if (caseIds && !caseIds.length) return [];
  const rows = await sql<ClockDb[]>`
    select d.case_id, d.id as draft_id, d.route, d.variant, c.category, d.staged_at, d.due_hours,
           d.staged_at + make_interval(hours => d.due_hours) as due_at,
           extract(epoch from c.staged_at - c.first_detected_at) as tts
      from draft d
      join cases c on c.id = d.case_id
     where c.stage = 'staged' and not d.superseded and d.due_hours is not null and d.staged_at is not null
       ${caseIds ? sql`and d.case_id in ${sql(caseIds)}` : sql``}
     order by due_at`;
  return rows.map(({ tts, ...r }) => ({
    ...r, staged_at: iso(r.staged_at), due_at: iso(r.due_at),
    // How fast the case was staged after its first copy was detected (the case's own timestamps).
    time_to_staged_s: tts == null ? null : Math.round(Number(tts)),
  }));
}

/**
 * A person accepted a case: its current drafts start their clocks now, except a draft that still
 * needs a recipient (check_report.needs_contact), which gets no clock until it has one.
 */
export async function stampConfirmedDrafts(sql: Sql, caseId: string) {
  await sql`
    update draft set staged_at = now()
     where case_id = ${caseId} and not superseded and staged_at is null
       and coalesce((check_report ->> 'needs_contact')::boolean, false) = false`;
}

type CaseDbPlus = CaseDb & { domains: string[]; live_count: number; down_count: number };

export async function loadCases(sql: Sql, where: postgres.PendingQuery<postgres.Row[]>, limit = 500) {
  const rows = await sql<CaseDbPlus[]>`
    select c.*,
           array(select distinct i.domain from item i
                  where i.case_id = c.id and i.domain is not null order by 1) as domains,
           (select count(*) from item i where i.case_id = c.id and i.live_state = 'live')::int as live_count,
           (select count(*) from item i where i.case_id = c.id and i.live_state = 'down')::int as down_count
      from cases c
     where ${where}
     order by c.created_at desc
     limit ${limit}`;
  const clocks = await loadClocks(sql, rows.map((r) => r.id));
  return rows.map((c) => {
    const tts = c.staged_at && c.first_detected_at
      ? Math.round((c.staged_at.getTime() - c.first_detected_at.getTime()) / 1000)
      : null;
    return {
      id: c.id, category: c.category, stage: c.stage, confirmed: c.confirmed, item_count: c.item_count,
      domains: c.domains ?? [], platforms: c.platforms ?? [],
      first_detected_at: iso(c.first_detected_at), staged_at: iso(c.staged_at), time_to_staged_s: tts,
      live_count: c.live_count, down_count: c.down_count,
      clock: clocks.find((k) => k.case_id === c.id) ?? null, // clocks are sorted soonest first
      reopen_count: c.reopen_count, created_at: iso(c.created_at),
    };
  });
}

export function draftOut(d: DraftRow) {
  const dueAt = d.staged_at && d.due_hours != null ? new Date(d.staged_at.getTime() + d.due_hours * 3600_000) : null;
  return {
    id: d.id, route: d.route, variant: d.variant, platform: d.platform, fields: d.fields ?? {},
    rendered_text: d.rendered_text, check_report: d.check_report, due_hours: d.due_hours,
    staged_at: iso(d.staged_at), due_at: iso(dueAt), previewed_at: iso(d.previewed_at),
    superseded: d.superseded, transmitted: false as const,
  };
}

// ---------------------------------------------------------------- review tasks

export async function loadTasks(sql: Sql, tasks: ReviewTaskRow[]) {
  const itemIds = [...new Set(tasks.map((t) => t.item_id).filter((x): x is string => !!x))];
  const caseIds = [...new Set(tasks.map((t) => t.case_id).filter((x): x is string => !!x))];
  const items = itemIds.length ? await sql<ItemRow[]>`select * from item where id in ${sql(itemIds)}` : [];
  const cases = caseIds.length ? await loadCases(sql, sql`c.id in ${sql(caseIds)}`) : [];
  return tasks.map((t) => {
    const item = items.find((i) => i.id === t.item_id);
    return {
      id: t.id, kind: t.kind, created_at: iso(t.created_at), reasons: t.reasons ?? [],
      reasons_text: plainWords(t.reasons), item: item ? itemDetail(item) : null,
      case: cases.find((c) => c.id === t.case_id) ?? null, investigator_report: t.investigator_report,
      decision: t.decision, comment: t.comment, decided_at: iso(t.decided_at),
    };
  });
}

// ---------------------------------------------------------------- sources

export function sourceStatus(b: SourceBudgetRow, today: string) {
  const usedToday = b.day && b.day.toISOString().slice(0, 10) === today ? b.used_today : 0;
  const leftTotal = b.total_cap == null ? null : Math.max(0, b.total_cap - b.reserve - b.used_total);
  let leftToday = Math.max(0, b.daily_cap - usedToday);
  if (leftTotal != null) leftToday = Math.min(leftToday, leftTotal);
  return {
    source: b.source, enabled: b.enabled, every_minutes: b.every_minutes, last_run_at: iso(b.last_run_at), last_error: b.last_error,
    used_today: usedToday, daily_cap: b.daily_cap, left_today: leftToday, used_total: b.used_total,
    total_cap: b.total_cap, left_total: leftTotal, reserve: b.reserve,
  };
}

export async function loadSources(sql: Sql) {
  const [rows, [{ today }]] = await Promise.all([
    sql<SourceBudgetRow[]>`select * from source_budget order by source`,
    sql<{ today: string }[]>`select ist_today()::text as today`,
  ]);
  return rows.map((b) => sourceStatus(b, today));
}
