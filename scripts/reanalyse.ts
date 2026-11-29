// Re-runs open review items through the real pipeline (after an Analyst prompt change). For each item
// held for review with no human decision: delete the open review task, detach it from its case (empty
// cases close), clear the verdict and route, and put it back in `analyze`. The live cron then
// re-analyses, gates and clusters it as usual. Dry run by default; --apply writes. Prints counts only.
//
//   deno run -A --no-lock --env-file=../.secrets/supabase.env --env-file=../.secrets/backend.env scripts/reanalyse.ts [--apply]
import { parseArgs } from "jsr:@std/cli@1.0.20/parse-args";
import { getSql } from "../supabase/functions/_shared/db.ts";
import type { ItemRow } from "../supabase/functions/_shared/types.ts";
import { logDetail, type Sql } from "../supabase/functions/process/common.ts";

if (!Deno.env.get("SUPABASE_DB_URL")) {
  Deno.env.set("SUPABASE_DB_URL", (await Deno.readTextFile(new URL("../supabase/.temp/pooler-url", import.meta.url))).trim());
}
if (!Deno.env.get("PGPASSWORD") && Deno.env.get("SUPABASE_DB_PASSWORD")) {
  Deno.env.set("PGPASSWORD", Deno.env.get("SUPABASE_DB_PASSWORD")!);
}

const apply = parseArgs(Deno.args, { boolean: ["apply"] }).apply;
const sql = getSql();

const items = await sql<ItemRow[]>`
  select i.* from item i
   where i.route = 'review'
     and not ('H1' = any(coalesce(i.rules_fired, '{}')))            -- a person sent it to review
     and exists (select 1 from review_task t where t.item_id = i.id and t.kind = 'item' and t.decision is null)
     and not exists (select 1 from review_task t where t.item_id = i.id and t.decision is not null)`;

const leaving = new Map<string, number>();
for (const i of items) if (i.case_id) leaving.set(i.case_id, (leaving.get(i.case_id) ?? 0) + 1);
const caseIds = [...leaving.keys()];
const counts = caseIds.length
  ? await sql<{ case_id: string; n: number }[]>`
      select case_id, count(*)::int as n from item where case_id = any(${caseIds}::uuid[]) group by case_id`
  : [];
const emptied = counts.filter((c) => c.n - (leaving.get(c.case_id) ?? 0) <= 0).length;
console.log(JSON.stringify({ mode: apply ? "apply" : "dry_run", items: items.length, cases_touched: caseIds.length, cases_to_close: emptied }));

if (apply) {
  let closed = 0;
  for (const item of items) {
    await sql.begin(async (tx) => {
      await tx`delete from review_task where item_id = ${item.id} and kind = 'item' and decision is null`;
      await tx`
        update item set case_id = null, llm_verdict = null, route = null, rules_fired = null, gated_at = null,
               stage = 'analyze', attempts = 0, lease_until = null, error = null
         where id = ${item.id} and route = 'review'`;
      if (item.case_id) {
        const [c] = await tx<{ n: number }[]>`
          update cases set
            item_count = (select count(*) from item where case_id = ${item.case_id}),
            platforms = (select coalesce(array_agg(distinct platform) filter (where platform is not null), '{}')
                           from item where case_id = ${item.case_id})
           where id = ${item.case_id}
          returning item_count as n`;
        if (c && c.n === 0) {
          await tx`update cases set stage = 'closed', closed_at = now() where id = ${item.case_id} and stage <> 'closed'`;
          closed++;
        }
      }
      await logDetail(tx as unknown as Sql, {
        agent: "analyst",
        action: "reanalysis_queued",
        item_id: item.id,
        case_id: item.case_id,
        message: "Queued for a fresh AI reading with the updated Analyst instructions",
      });
    });
  }
  console.log(JSON.stringify({ requeued: items.length, cases_closed: closed }));
}
await sql.end();
