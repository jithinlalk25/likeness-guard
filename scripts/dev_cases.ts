// Runs the case steps or the Watcher locally against the cloud DB (ignores engine_paused). Prints counts only.
//
//   LG_MODE=record deno run -A --no-lock --env-file=../.secrets/supabase.env --env-file=../.secrets/backend.env \
//     scripts/dev_cases.ts --steps clerk,counsel,checker --only <case-id>,<case-id>
//   ... scripts/dev_cases.ts --steps watcher --only <case-id> --force
//
// --only: refuse to run when any other case is waiting in a claimable stage (claims are not scoped
// by id), and limit the Watcher to these cases. Env: SUBJECT_NAME_VARIANTS; ANTHROPIC_API_KEY for
// live/record. SUPABASE_DB_URL defaults to the linked pooler URL with SUPABASE_DB_PASSWORD.
import { parseArgs } from "jsr:@std/cli@1.0.20/parse-args";
import { checker } from "../supabase/functions/cases/checker.ts";
import { clerk } from "../supabase/functions/cases/clerk.ts";
import { counsel } from "../supabase/functions/cases/counsel.ts";
import { getSql } from "../supabase/functions/_shared/db.ts";
import { getSettings } from "../supabase/functions/_shared/settings.ts";
import type { Ctx } from "../supabase/functions/process/common.ts";
import { runWatcher } from "../supabase/functions/watcher/run.ts";

if (!Deno.env.get("SUPABASE_DB_URL")) {
  Deno.env.set("SUPABASE_DB_URL", (await Deno.readTextFile(new URL("../supabase/.temp/pooler-url", import.meta.url))).trim());
}
if (!Deno.env.get("PGPASSWORD") && Deno.env.get("SUPABASE_DB_PASSWORD")) {
  Deno.env.set("PGPASSWORD", Deno.env.get("SUPABASE_DB_PASSWORD")!);
}

const args = parseArgs(Deno.args, {
  string: ["steps", "only"],
  boolean: ["force"],
  default: { steps: "clerk,counsel,checker" },
});
const only = args.only ? args.only.split(",").filter(Boolean) : undefined;
const sql = getSql();

if (only) {
  const [{ n }] = await sql<{ n: number }[]>`
    select count(*)::int as n from cases
     where stage in ('evidence', 'draft', 'check') and not (id = any(${only}::uuid[]))`;
  if (n > 0) {
    console.log(`refusing to run: ${n} other case(s) are waiting in evidence/draft/check`);
    await sql.end();
    Deno.exit(1);
  }
}

const ctx: Ctx = { sql, settings: await getSettings(sql), deadline: Date.now() + 140_000 };
const steps: Record<string, () => Promise<unknown>> = {
  clerk: () => clerk(ctx),
  counsel: () => counsel(ctx),
  checker: () => checker(ctx),
  watcher: () => runWatcher(sql, { ignorePause: true, force: args.force, caseIds: only }),
};
console.log(`mode=${Deno.env.get("LG_MODE") ?? "live"}`);
for (const s of args.steps.split(",")) {
  if (!steps[s]) throw new Error(`unknown step ${s}`);
  console.log(s, JSON.stringify(await steps[s]()));
}
await sql.end();
