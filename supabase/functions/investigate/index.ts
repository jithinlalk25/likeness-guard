// POST /investigate  (x-cron-secret; called by api for POST /api/review/investigate)  body {"task_id": uuid}
// Runs the Investigator on one review task and returns {report}. It never changes a route or decision.
import { getSql } from "../_shared/db.ts";
import { json, requireCronSecret } from "../_shared/http.ts";
import { investigate } from "../_shared/investigator.ts";
import { getSettings } from "../_shared/settings.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

Deno.serve(async (req) => {
  const denied = requireCronSecret(req);
  if (denied) return denied;
  const started = Date.now();
  const body = await req.json().catch(() => ({}));
  if (typeof body.task_id !== "string" || !UUID.test(body.task_id)) return json({ error: "bad_id" }, 400);
  try {
    const sql = getSql();
    const s = await getSettings(sql);
    // 404 is reserved: api maps it to "not built". Unknown tasks come back as 422.
    const out = await investigate(sql, body.task_id, { dailyRuns: s.investigator_daily_runs, deadline: started + 125_000 });
    return "report" in out ? json({ report: out.report }) : json({ error: out.error }, out.status);
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    console.error(JSON.stringify({ fn: "investigate", error: e instanceof Error ? e.name : "unknown", code }));
    return json({ error: "investigate_failed" }, 500);
  }
});
