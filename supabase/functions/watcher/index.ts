// POST /watcher  (x-cron-secret)  pg_cron every 6 h. Body (optional): {"force": true}
// Re-checks the links of staged and removed cases. Returns at once while settings.engine_paused is true.
import { getSql } from "../_shared/db.ts";
import { json, requireCronSecret } from "../_shared/http.ts";
import { runWatcher } from "./run.ts";

Deno.serve(async (req) => {
  const denied = requireCronSecret(req);
  if (denied) return denied;
  const body = await req.json().catch(() => ({}));
  try {
    return json(await runWatcher(getSql(), { force: body.force === true }));
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    console.error(JSON.stringify({ fn: "watcher", error: e instanceof Error ? e.name : "unknown", code }));
    return json({ error: "watcher_failed" }, 500);
  }
});
