// Overview numbers that need more than a count: who decided, detection-to-notice speed and the
// image worker's health. Every figure comes from the engine's own rows and events.
import type postgres from "npm:postgres@3.4.5";
import { realEvent } from "./data.ts";

type Sql = postgres.Sql;

export type GateRoutes = { auto: number; review: number; ignore: number; minor_stop: number };

/** Route counts in a fixed shape, zero for a route no item took. */
export function gateRouteCounts(rows: { route: string | null; n: number }[]): GateRoutes {
  const out: GateRoutes = { auto: 0, review: 0, ignore: 0, minor_stop: 0 };
  for (const r of rows) if (r.route && r.route in out) out[r.route as keyof GateRoutes] += r.n;
  return out;
}

/**
 * The Gatekeeper's own route for every gated item, all time. A reviewer's later decision changes
 * item.route ("leave alone" sets it to ignore, "send to review" to review), so the route is read from
 * the item's last Gatekeeper event, re-gates included. Human decisions are never credited to code.
 */
export async function loadGateRoutes(sql: Sql): Promise<GateRoutes> {
  const rows = await sql<{ route: string | null; n: number }[]>`
    select coalesce(g.route, i.route) as route, count(*)::int as n
      from item i
      left join (select distinct on (item_id) item_id,
                        case when action = 'regated' then data ->> 'to' else action end as route
                   from event
                  where agent = 'gatekeeper' and item_id is not null and ${realEvent(sql)}
                    and action in ('auto', 'review', 'ignore', 'minor_stop', 'regated')
                  order by item_id, id desc) g on g.item_id = i.id
     where i.gated_at is not null
     group by 1`;
  return gateRouteCounts(rows);
}

export type TimeToStaged = { median_s: number | null; cases: number; backlog_cases: number };

/**
 * Median detection-to-staged time over cases that reached a notice on their own: stage staged or
 * removed, with no review decision on the case or its items before staged_at.
 *
 * Cases that waited out an image-worker outage (detected before it ended, staged after it began) are
 * counted apart as backlog_cases: their time measures the outage, not the agents. An outage is a gap of
 * more than an hour between successful image checks ("verified" events) during which the Verifier
 * reported the worker unavailable; one still going on lasts until the next successful check.
 */
export async function loadTimeToStaged(sql: Sql): Promise<TimeToStaged> {
  const [r] = await sql<{ median_s: number | null; cases: number; backlog_cases: number }[]>`
    with checks as materialized (
      select at, lead(at) over (order by at) as next_at
        from event where agent = 'verifier' and action = 'verified' and ${realEvent(sql)}
    ), outage as materialized (
      select k.at as from_at, coalesce(k.next_at, 'infinity') as to_at
        from checks k
       where coalesce(k.next_at, now()) - k.at > interval '1 hour'
         and exists (select 1 from event u
                      where u.agent = 'verifier' and u.action = 'worker_unavailable'
                        and u.at > k.at and u.at < coalesce(k.next_at, 'infinity'))
    ), staged as materialized (
      select extract(epoch from c.staged_at - c.first_detected_at) as s,
             exists (select 1 from outage o
                      where c.first_detected_at < o.to_at and c.staged_at > o.from_at) as backlog
        from cases c
       where c.stage in ('staged', 'removed') and c.staged_at is not null and c.first_detected_at is not null
         and not exists (select 1 from review_task t
                          where (t.case_id = c.id or t.item_id in (select i.id from item i where i.case_id = c.id))
                            and t.decided_at <= c.staged_at)
    )
    select percentile_cont(0.5) within group (order by s) filter (where not backlog) as median_s,
           count(*) filter (where not backlog)::int as cases,
           count(*) filter (where backlog)::int as backlog_cases
      from staged`;
  return { median_s: r.median_s == null ? null : Math.round(r.median_s), cases: r.cases, backlog_cases: r.backlog_cases };
}

/**
 * While image checks wait, the Verifier logs "worker_unavailable" at most once an hour
 * (logEventThrottled), on a 2-minute cron: a report inside this window means the worker is still down.
 */
export const WORKER_REPORT_WINDOW_MS = 70 * 60_000;

/**
 * Image worker health from the Verifier's own events; the worker itself is never pinged (that would
 * keep it warm and cost money). false: a recent "worker_unavailable" with no successful check since.
 * true: a recent successful check. null: no recent signal either way.
 */
export function workerOk(lastChecked: Date | null, lastUnavailable: Date | null, now = Date.now()): boolean | null {
  const recent = (d: Date | null): d is Date => !!d && now - d.getTime() <= WORKER_REPORT_WINDOW_MS;
  if (recent(lastUnavailable) && (!lastChecked || lastChecked.getTime() < lastUnavailable.getTime())) return false;
  if (recent(lastChecked)) return true;
  return null;
}
