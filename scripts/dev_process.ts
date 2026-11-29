// Runs process steps locally against the cloud DB (ignores engine_paused). Prints counts only.
//
//   LG_MODE=replay deno run -A --no-lock --env-file=../.secrets/supabase.env --env-file=../.secrets/backend.env \
//     scripts/dev_process.ts --steps sift --limit 3
//
// Env: SUBJECT_NAME_VARIANTS; ANTHROPIC_API_KEY for live/record; WORKER_URL + WORKER_TOKEN.
// SUPABASE_DB_URL defaults to the linked pooler URL with SUPABASE_DB_PASSWORD.
import { parseArgs } from "jsr:@std/cli@1.0.20/parse-args";
import { getSql } from "../supabase/functions/_shared/db.ts";
import { getSettings } from "../supabase/functions/_shared/settings.ts";
import { analyze } from "../supabase/functions/process/analyze.ts";
import { cluster } from "../supabase/functions/process/clusterer.ts";
import type { Ctx } from "../supabase/functions/process/common.ts";
import { gateStep } from "../supabase/functions/process/gatekeeper.ts";
import { sift } from "../supabase/functions/process/sifter.ts";
import { verify } from "../supabase/functions/process/verifier.ts";

if (!Deno.env.get("SUPABASE_DB_URL")) {
  Deno.env.set("SUPABASE_DB_URL", (await Deno.readTextFile(new URL("../supabase/.temp/pooler-url", import.meta.url))).trim());
}
if (!Deno.env.get("PGPASSWORD") && Deno.env.get("SUPABASE_DB_PASSWORD")) {
  Deno.env.set("PGPASSWORD", Deno.env.get("SUPABASE_DB_PASSWORD")!);
}

const args = parseArgs(Deno.args, { string: ["steps", "limit"], default: { steps: "sift,verify,analyze,gate,cluster" } });
const limit = args.limit ? Number(args.limit) : undefined;
const sql = getSql();
const ctx: Ctx = { sql, settings: await getSettings(sql), deadline: Date.now() + 140_000 };
const steps: Record<string, () => Promise<unknown>> = {
  sift: () => sift(ctx, limit),
  verify: () => verify(ctx, undefined, limit),
  analyze: () => analyze(ctx, limit),
  gate: () => gateStep(ctx, limit),
  cluster: () => cluster(ctx, limit),
};
console.log(`mode=${Deno.env.get("LG_MODE") ?? "live"}`);
for (const s of args.steps.split(",")) {
  if (!steps[s]) throw new Error(`unknown step ${s}`);
  console.log(s, JSON.stringify(await steps[s]()));
}
await sql.end();
