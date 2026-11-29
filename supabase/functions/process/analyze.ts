// Analyst step: one Haiku call per item that has some identity signal. Items with none skip the
// call (gate rule R2 ignores them). When the AI budget is used up or the API is busy, items wait
// in `analyze` for a later run. A refusal sends the item on with no verdict (the gate then holds it for review).
import { runAnalyst } from "../_shared/analyst.ts";
import { logEvent } from "../_shared/events.ts";
import type { ItemRow } from "../_shared/types.ts";
import { claimItems, type Ctx, failItem, logDetail, logEventThrottled, mapLimit, msLeft, release } from "./common.ts";
import { hasAiModelTag, type LlmVerdict } from "../_shared/gate.ts";
import { redact } from "../_shared/redact.ts";

/** e.g. "Impersonation? Escalate (medium): Bio claims to be the official page." */
export function describeVerdict(v: LlmVerdict): string {
  const cat = v.category.replaceAll("_", " ");
  const head = `${cat[0].toUpperCase()}${cat.slice(1)}? ${v.recommendation[0].toUpperCase()}${v.recommendation.slice(1)} (${v.confidence})`;
  const why = (redact(v.reasons[0] ?? "") ?? "").replace(/https?:\/\/\S+/g, "[link]").slice(0, 140);
  return why ? `${head}: ${why}` : head;
}

/** Items claimed per run and Claude calls in flight. */
export const ANALYZE_BATCH = 24;
export const ANALYZE_CONCURRENCY = 4;
/** Stop starting calls when this much of the run budget is left, so the Verifier and Sifter still run. */
export const ANALYZE_RESERVE_MS = 50_000;

/** Same test as gate rule R2: no face, no PDQ match, no name. */
export function hasIdentitySignal(i: ItemRow, pdqMatch: number): boolean {
  const pdq = i.pdq_match_dist != null && i.pdq_match_dist <= pdqMatch;
  // AI likeness/voice models have no image; they always get an AI reading (gate R9 sends them to review).
  return (i.face_band != null && i.face_band !== "none") || pdq || i.name_match === true || hasAiModelTag(i.tags);
}

export async function analyze(ctx: Ctx, limit = ANALYZE_BATCH): Promise<Record<string, number>> {
  const { sql, settings } = ctx;
  const items = await claimItems(sql, "analyze", limit, 150);
  const out = { analysed: 0, skipped: 0, refused: 0, waiting: 0, failed: 0 };
  let stop = null as "budget" | "rate_limit" | null;

  // Up to ANALYZE_CONCURRENCY calls at once. A budget stop or a rate limit (429/overloaded, after the
  // SDK's own retry) stops new calls; unstarted items are released for the next run.
  await mapLimit(items, ANALYZE_CONCURRENCY, async (item) => {
    if (stop || msLeft(ctx) < ANALYZE_RESERVE_MS) {
      await release(sql, [item.id]);
      out.waiting++;
      return;
    }
    if (!hasIdentitySignal(item, settings.pdq.match)) {
      await sql`update item set llm_verdict = null, stage = 'gate', attempts = 0, lease_until = null where id = ${item.id}`;
      out.skipped++;
      await logDetail(sql, { agent: "analyst", action: "skipped", item_id: item.id, message: "Not sent to the AI: no face, image or name signal" });
      return;
    }
    const res = await runAnalyst(sql, {
      source: item.source,
      domain: item.domain,
      domain_class: item.domain_class,
      platform: item.platform,
      handle_norm: item.handle_norm,
      name_match: item.name_match === true,
      face_band: item.face_band ?? "none",
      face_sim: item.face_sim,
      other_faces: item.other_faces,
      nsfw_label: item.nsfw_label,
      pdq_match: item.pdq_match_dist != null && item.pdq_match_dist <= settings.pdq.match,
      title: item.title,
      snippet: item.snippet,
      text_excerpt: item.text_excerpt,
      tags: item.tags ?? [],
    }, item.id);

    if (res.ok) {
      await sql`
        update item set llm_verdict = ${sql.json(res.verdict as never)}, stage = 'gate', attempts = 0,
               lease_until = null, error = null
         where id = ${item.id}`;
      out.analysed++;
      const v = res.verdict;
      await logDetail(sql, {
        agent: "analyst",
        action: "analysed",
        item_id: item.id,
        message: describeVerdict(v),
        data: { category: v.category, recommendation: v.recommendation, confidence: v.confidence, cost_usd: res.cost_usd },
      });
    } else if (res.reason === "refusal") {
      await sql`update item set llm_verdict = null, stage = 'gate', attempts = 0, lease_until = null where id = ${item.id}`;
      out.refused++;
      await logDetail(sql, {
        agent: "analyst",
        action: "declined",
        item_id: item.id,
        message: "The AI declined to classify this item; a person will review it",
      });
    } else if (res.reason === "budget" || res.reason === "rate_limit") {
      stop = res.reason;
      await release(sql, [item.id]);
      out.waiting++;
    } else {
      out.failed++;
      await failItem(sql, item, `analyst:${res.error ?? "error"}`);
    }
  });

  if (out.analysed || out.refused) {
    await logEvent(sql, {
      agent: "analyst",
      action: "analysed_batch",
      message: `Read ${out.analysed} items${out.refused ? `, ${out.refused} declined` : ""}${out.skipped ? `, ${out.skipped} had no signal` : ""}`,
      data: out,
    });
  }

  if (stop === "budget") {
    await logEventThrottled(sql, {
      agent: "analyst",
      action: "ai_budget_paused",
      message: "AI budget paused for today; items wait for the next day",
      data: { waiting: out.waiting },
    }, 180);
  } else if (stop === "rate_limit") {
    await logEventThrottled(sql, {
      agent: "analyst",
      action: "ai_busy",
      message: "The AI service is busy; items will be retried shortly",
      data: { waiting: out.waiting },
    }, 30);
  }
  return out;
}
