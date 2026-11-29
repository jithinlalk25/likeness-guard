// POST /cases  (x-cron-secret)  pg_cron every 5 min. Body (optional): {"steps": ["clerk", "counsel", "checker"]}
// Clerk -> Counsel -> Checker. Returns at once while settings.engine_paused is true.
import { getSql } from "../_shared/db.ts";
import { json, requireCronSecret } from "../_shared/http.ts";
import { runCases, type StepName, STEPS } from "./run.ts";

Deno.serve(async (req) => {
  const denied = requireCronSecret(req);
  if (denied) return denied;
  const body = await req.json().catch(() => ({}));
  const steps = Array.isArray(body.steps)
    ? (Object.keys(STEPS) as StepName[]).filter((s) => body.steps.includes(s))
    : undefined;
  try {
    return json(await runCases(getSql(), { steps }));
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    console.error(JSON.stringify({ fn: "cases", error: e instanceof Error ? e.name : "unknown", code }));
    return json({ error: "cases_failed" }, 500);
  }
});
