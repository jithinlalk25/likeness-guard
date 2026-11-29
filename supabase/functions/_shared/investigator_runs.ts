// Investigator runs today (IST), counted from the append-only event table, so deleting review tasks
// (re-gate, re-analysis, test clean-up) can never reset the daily limit. Shared by investigate and api.
import type postgres from "npm:postgres@3.4.5";

/** Runs that reached the model today: finished ones plus failures other than "AI budget used up". */
export async function investigatorRunsToday(sql: postgres.Sql): Promise<number> {
  const [r] = await sql<{ n: number }[]>`
    select count(*)::int as n from event
     where agent = 'investigator'
       and action in ('investigated', 'investigation_failed')
       and coalesce(data ->> 'reason', '') <> 'budget'
       and at >= date_trunc('day', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata'`;
  return r?.n ?? 0;
}
