// Backfills item.domain_class from the current domain_class table, using the Sifter's classFor()
// (parent domains, adult TLDs, platform fallback). Re-runnable; dry run by default, --apply writes.
// Run scripts/regate.ts afterwards so the gate sees the new classes. Prints counts only.
//
//   deno run -A --no-lock --env-file=../.secrets/supabase.env --env-file=../.secrets/backend.env scripts/reclassify.ts [--apply]
import { parseArgs } from "jsr:@std/cli@1.0.20/parse-args";
import { getSql } from "../supabase/functions/_shared/db.ts";
import type { DomainClass } from "../supabase/functions/_shared/types.ts";
import { classFor } from "../supabase/functions/process/sifter.ts";

if (!Deno.env.get("SUPABASE_DB_URL")) {
  Deno.env.set("SUPABASE_DB_URL", (await Deno.readTextFile(new URL("../supabase/.temp/pooler-url", import.meta.url))).trim());
}
if (!Deno.env.get("PGPASSWORD") && Deno.env.get("SUPABASE_DB_PASSWORD")) {
  Deno.env.set("PGPASSWORD", Deno.env.get("SUPABASE_DB_PASSWORD")!);
}

const apply = parseArgs(Deno.args, { boolean: ["apply"] }).apply;
const sql = getSql();
const classes = new Map(
  (await sql<{ domain: string; class: DomainClass }[]>`select domain, class from domain_class`).map((r) => [r.domain, r.class]),
);
// minor_stop items have no domain (cleared on purpose) and are skipped.
const items = await sql<{ id: string; domain: string; platform: string | null; domain_class: string | null; route: string | null }[]>`
  select id, domain, platform, domain_class, route from item where domain is not null`;

const changes = new Map<DomainClass, string[]>();
const shifts: Record<string, number> = {};
const domainsChanged = new Set<string>();
for (const i of items) {
  const c = classFor(i.domain, classes, i.platform);
  if (c === i.domain_class) continue;
  changes.set(c, [...(changes.get(c) ?? []), i.id]);
  const k = `${i.domain_class ?? "null"} -> ${c}`;
  shifts[k] = (shifts[k] ?? 0) + 1;
  domainsChanged.add(i.domain);
}
const total = [...changes.values()].reduce((a, ids) => a + ids.length, 0);
console.log(JSON.stringify({
  mode: apply ? "apply" : "dry_run",
  table_domains: classes.size,
  items_checked: items.length,
  items_changed: total,
  domains_changed: domainsChanged.size,
  shifts,
}));

if (apply) {
  for (const [c, ids] of changes) {
    await sql`update item set domain_class = ${c} where id = any(${ids}::uuid[])`;
  }
  console.log(JSON.stringify({ updated: total }));
}
await sql.end();
