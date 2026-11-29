// Records live API responses as fixtures (outside the repo) so development can run in replay mode for free.
// It runs the same requests the Scout would make for the chosen query rows, so a replay scan finds them.
//
//   LG_MODE=record deno run -A --no-lock scripts/record_fixtures.ts --serper-web 6 --serper-images 2 --youtube 6
//   LG_MODE=record deno run -A --no-lock scripts/record_fixtures.ts --lens-test <public photo URL, no people>
//
// Only queries with non-explicit concern words are recorded. Prints counts and domains only.
import { parseArgs } from "jsr:@std/cli@1.0.20/parse-args";
import { getSql } from "../supabase/functions/_shared/db.ts";
import { getNameVariants } from "../supabase/functions/_shared/redact.ts";
import { getMode } from "../supabase/functions/_shared/sources/fixtures.ts";
import {
  type Candidate,
  expandQuery,
  hasRecording,
  type QueryRow,
  searchSource,
  type SourceName,
} from "../supabase/functions/_shared/sources/index.ts";
import { normalizeUrl } from "../supabase/functions/_shared/url.ts";

const SAFE_CONCERNS = new Set(["official account", "fan page", "giveaway", "investment", "crypto", "deepfake"]);
const concernOf = (template: string) => template.replace(/"?\{name\}"?/, "").trim();

function summary(cands: Candidate[]) {
  const domains: Record<string, number> = {};
  for (const c of cands) {
    const d = normalizeUrl(c.url)?.domain ?? "?";
    domains[d] = (domains[d] ?? 0) + 1;
  }
  return { results: cands.length, with_image: cands.filter((c) => c.image_url).length, domains };
}

async function recordSource(source: SourceName, n: number) {
  const sql = getSql();
  const rows = await sql<QueryRow[]>`
    select id, template, runs, last_run_at, opts from public.query where source = ${source} and enabled
     order by last_run_at asc nulls first, created_at, id`;
  const picked = rows.filter((q) => SAFE_CONCERNS.has(concernOf(q.template))).slice(0, n);
  for (const q of picked) {
    const { text, opts } = expandQuery(source, q, getNameVariants());
    if (await hasRecording(source, text, opts)) {
      console.log(source, concernOf(q.template), "already recorded");
      continue;
    }
    const { candidates: cands } = await searchSource(source, text, opts);
    console.log(source, concernOf(q.template), JSON.stringify(summary(cands)));
  }
}

if (import.meta.main) {
  if (getMode() !== "record") throw new Error("run with LG_MODE=record");
  const args = parseArgs(Deno.args, { string: ["serper-web", "serper-images", "serper-videos", "youtube", "lens-test"] });
  try {
    if (args["serper-web"]) await recordSource("serper_web", Number(args["serper-web"]));
    if (args["serper-images"]) await recordSource("serper_images", Number(args["serper-images"]));
    if (args["serper-videos"]) await recordSource("serper_videos", Number(args["serper-videos"]));
    if (args.youtube) await recordSource("youtube", Number(args.youtube));
    if (args["lens-test"]) console.log("lens test", JSON.stringify(summary((await searchSource("lens", args["lens-test"])).candidates)));
  } finally {
    await getSql().end();
  }
}
