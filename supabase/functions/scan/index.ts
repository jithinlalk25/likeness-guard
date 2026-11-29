// POST /scan  (x-cron-secret)  body: {"trigger":"cron"|"scan_now", "sources"?: [...], "ignore_pause"?: true}
import { getSql } from "../_shared/db.ts";
import { json, requireCronSecret } from "../_shared/http.ts";
import { type SourceName, SOURCES } from "../_shared/sources/index.ts";
import { runScan } from "./scan.ts";

const KNOWN = Object.keys(SOURCES) as SourceName[];

Deno.serve(async (req) => {
  const denied = requireCronSecret(req);
  if (denied) return denied;
  const body = await req.json().catch(() => ({}));
  const sources = Array.isArray(body.sources) ? KNOWN.filter((s) => body.sources.includes(s)) : undefined;
  try {
    const out = await runScan(getSql(), {
      trigger: body.trigger === "scan_now" ? "scan_now" : "cron",
      ignorePause: body.ignore_pause === true,
      sources,
    });
    return json(out);
  } catch (e) {
    const code = (e as { code?: unknown })?.code;
    console.error(JSON.stringify({ fn: "scan", error: e instanceof Error ? e.name : "unknown", code }));
    return json({ error: "scan_failed" }, 500);
  }
});
