// Re-gate: re-runs gate() under the current gate version on items held for review whose review task
// has no human decision, using the stored inputs (no new Claude calls). Items that the new rules
// ignore are detached from their case, their open task is removed, and empty cases close. Items that
// stay in review are stamped with the new gate_version and rules_fired (and their open task's reasons).
// Auto is applied only for A5 (adult site naming Subject A, g4): route auto, stage cluster, open task
// removed, item detached, so the Clusterer files it under its site's case. Any other auto or a
// minor_stop result is only counted, never applied here. Adult-site items that were ignored are
// re-evaluated too. Prints counts only.
//
//   deno run -A --no-lock --env-file=../.secrets/supabase.env --env-file=../.secrets/backend.env scripts/regate.ts [--apply]
import { parseArgs } from "jsr:@std/cli@1.0.20/parse-args";
import { getSql } from "../supabase/functions/_shared/db.ts";
import { logEvent } from "../supabase/functions/_shared/events.ts";
import { describeGate, gate } from "../supabase/functions/_shared/gate.ts";
import { getSettings } from "../supabase/functions/_shared/settings.ts";
import type { ItemRow } from "../supabase/functions/_shared/types.ts";
import { loadAllowlist, type Sql } from "../supabase/functions/process/common.ts";
import { gateInput } from "../supabase/functions/process/gatekeeper.ts";

if (!Deno.env.get("SUPABASE_DB_URL")) {
  Deno.env.set("SUPABASE_DB_URL", (await Deno.readTextFile(new URL("../supabase/.temp/pooler-url", import.meta.url))).trim());
}
if (!Deno.env.get("PGPASSWORD") && Deno.env.get("SUPABASE_DB_PASSWORD")) {
  Deno.env.set("PGPASSWORD", Deno.env.get("SUPABASE_DB_PASSWORD")!);
}

const apply = parseArgs(Deno.args, { boolean: ["apply"] }).apply;
const sql = getSql();
const settings = await getSettings(sql);
const allow = await loadAllowlist(sql);

// Held for review, fully processed, with an open item task and no decided one.
const items = await sql<ItemRow[]>`
  select i.* from item i
   where i.stage = 'done'
     and not ('H1' = any(coalesce(i.rules_fired, '{}')))  -- a person sent it to review: leave it alone
     and not exists (select 1 from review_task t where t.item_id = i.id and t.decision is not null)
     and ((i.route = 'review'
           and exists (select 1 from review_task t where t.item_id = i.id and t.kind = 'item' and t.decision is null))
       or (i.route = 'ignore' and i.domain_class = 'adult'))`;
const confirmed = new Set((await sql<{ id: string }[]>`select id from cases where confirmed`).map((r) => r.id));

const toIgnore: { item: ItemRow; rules: string[] }[] = [];
const toStamp: { item: ItemRow; rules: string[] }[] = [];
const toAuto: { item: ItemRow; rules: string[] }[] = [];
const other: Record<string, number> = {};
const byRule: Record<string, number> = {};
for (const item of items) {
  const r = gate(gateInput(item, settings, allow, !!item.pdq_match_case_id && confirmed.has(item.pdq_match_case_id)), {
    gate_version: settings.gate_version,
  });
  if (r.route === "auto" && r.rules_fired.includes("A5")) {
    toAuto.push({ item, rules: r.rules_fired });
  } else if (item.route === "ignore") {
    if (r.route !== "ignore") other[`was_ignore_now_${r.route}`] = (other[`was_ignore_now_${r.route}`] ?? 0) + 1;
  } else if (r.route === "ignore") {
    toIgnore.push({ item, rules: r.rules_fired });
    for (const c of r.rules_fired) byRule[c] = (byRule[c] ?? 0) + 1;
  } else if (r.route === "review") {
    toStamp.push({ item, rules: r.rules_fired });
  } else {
    other[r.route] = (other[r.route] ?? 0) + 1;
  }
}

// Cases that would be left with no items.
const leaving = new Map<string, number>();
for (const { item } of [...toIgnore, ...toAuto]) if (item.case_id) leaving.set(item.case_id, (leaving.get(item.case_id) ?? 0) + 1);
const caseIds = [...leaving.keys()];
const counts = caseIds.length
  ? await sql<{ case_id: string; n: number }[]>`
      select case_id, count(*)::int as n from item where case_id = any(${caseIds}::uuid[]) group by case_id`
  : [];
const emptied = counts.filter((c) => c.n - (leaving.get(c.case_id) ?? 0) <= 0).length;

console.log(JSON.stringify({
  mode: apply ? "apply" : "dry_run",
  gate_version: settings.gate_version,
  candidates: items.length,
  regated_to_ignore: toIgnore.length,
  by_rule: byRule,
  to_auto_a5: toAuto.length,
  a5_domains: Object.values(toAuto.reduce((m, { item }) => ({ ...m, [item.domain ?? "?"]: (m[item.domain ?? "?"] ?? 0) + 1 }), {} as Record<string, number>)),
  still_review: toStamp.length,
  stamp_changes: toStamp.filter(({ item, rules }) =>
    item.gate_version !== settings.gate_version || (item.rules_fired ?? []).join() !== rules.join()
  ).length,
  left_alone_auto_or_minor: other,
  cases_touched: caseIds.length,
  cases_to_close: emptied,
}));

if (apply) {
  let closed = 0;
  for (const { item, rules } of toIgnore) {
    await sql.begin(async (tx) => {
      await tx`
        update item set route = 'ignore', rules_fired = ${rules}, gate_version = ${settings.gate_version},
               gated_at = now(), case_id = null
         where id = ${item.id} and route = 'review'`;
      await tx`delete from review_task where item_id = ${item.id} and kind = 'item' and decision is null`;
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
      await logEvent(tx as unknown as Sql, {
        agent: "gatekeeper",
        action: "regated",
        item_id: item.id,
        case_id: item.case_id,
        message: `Re-gated under ${settings.gate_version}. ${describeGate({ route: "ignore", rules_fired: rules, gate_version: settings.gate_version, llm_code_disagreement: false })}`,
        data: { from: "review", to: "ignore", rules, gate_version: settings.gate_version },
      });
    });
  }
  for (const { item, rules } of toAuto) {
    await sql.begin(async (tx) => {
      await tx`delete from review_task where item_id = ${item.id} and kind = 'item' and decision is null`;
      await tx`
        update item set route = 'auto', rules_fired = ${rules}, gate_version = ${settings.gate_version},
               gated_at = now(), case_id = null, stage = 'cluster', attempts = 0, lease_until = null
         where id = ${item.id}`;
      if (item.case_id) {
        const [c] = await tx<{ n: number }[]>`
          update cases set item_count = (select count(*) from item where case_id = ${item.case_id})
           where id = ${item.case_id} returning item_count as n`;
        if (c && c.n === 0) {
          await tx`update cases set stage = 'closed', closed_at = now() where id = ${item.case_id} and stage <> 'closed'`;
          closed++;
        }
      }
      await logEvent(tx as unknown as Sql, {
        agent: "gatekeeper",
        action: "regated",
        item_id: item.id,
        case_id: item.case_id,
        message: `Re-gated under ${settings.gate_version}. ${describeGate({ route: "auto", rules_fired: rules, gate_version: settings.gate_version, llm_code_disagreement: false })}`,
        data: { from: item.route, to: "auto", rules, gate_version: settings.gate_version },
      });
    });
  }
  for (const { item, rules } of toStamp) {
    await sql.begin(async (tx) => {
      await tx`
        update item set rules_fired = ${rules}, gate_version = ${settings.gate_version}, gated_at = now()
         where id = ${item.id} and route = 'review'`;
      await tx`update review_task set reasons = ${rules} where item_id = ${item.id} and kind = 'item' and decision is null`;
    });
  }
  console.log(JSON.stringify({ applied_auto_a5: toAuto.length, applied_ignore: toIgnore.length, stamped_review: toStamp.length, cases_closed: closed }));
}
await sql.end();
