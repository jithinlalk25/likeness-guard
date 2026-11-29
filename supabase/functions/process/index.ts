// POST /process  (x-cron-secret)  pg_cron every 2 min. Body (optional): {"steps": [...], "ignore_pause": true}
import { getSql } from "../_shared/db.ts";
import { json, requireCronSecret } from "../_shared/http.ts";
import { runProcess, type StepName, STEPS } from "./run.ts";

Deno.serve(async (req) => {
  const denied = requireCronSecret(req);
  if (denied) return denied;
  const body = await req.json().catch(() => ({}));
  const steps = Array.isArray(body.steps)
    ? (Object.keys(STEPS) as StepName[]).filter((s) => body.steps.includes(s))
    : undefined;
  try {
    return json(await runProcess(getSql(), { steps, ignorePause: body.ignore_pause === true }));
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    console.error(JSON.stringify({ fn: "process", error: e instanceof Error ? e.name : "unknown", code }));
    return json({ error: "process_failed" }, 500);
  }
});
