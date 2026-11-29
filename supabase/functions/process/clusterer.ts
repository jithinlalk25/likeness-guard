// Clusterer: puts auto and review items into cases. Joins an existing case when the image is a PDQ
// match (distance <= settings.pdq.match) to a member, or the item is on the same platform account;
// otherwise opens a new case. Review items get a review task. Closed cases are never joined.
import { logEvent } from "../_shared/events.ts";
import { type Category, INTIMATE, parseVerdict } from "../_shared/gate.ts";
import type { CaseStage, ItemRow } from "../_shared/types.ts";
import { claimItems, type Ctx, errorCode, failItem, type Sql } from "./common.ts";

export interface CaseState {
  stage: CaseStage;
  confirmed: boolean;
}

/**
 * Case stage after an item joins. A removed case reopens. An auto item confirms the
 * case and sends it back to evidence when drafts exist or it was waiting for review; old drafts
 * are then superseded so Counsel writes new ones.
 */
export function afterJoin(c: CaseState, auto: boolean): { stage: CaseStage; reopen: boolean; supersede: boolean } {
  if (c.stage === "removed") return { stage: "evidence", reopen: true, supersede: true };
  if (auto && ["draft", "check", "staged"].includes(c.stage)) return { stage: "evidence", reopen: false, supersede: true };
  if (auto && c.stage === "review" && !c.confirmed) return { stage: "evidence", reopen: false, supersede: false };
  return { stage: c.stage, reopen: false, supersede: false };
}

type Match = { case_id: string; via: "pdq" | "account" | "site"; dist?: number };

/** Case category: the Analyst's, except A5 items, which are intimate by definition (default synthetic_ncii). */
export function caseCategory(item: Pick<ItemRow, "llm_verdict" | "rules_fired">): Category {
  const c = parseVerdict(item.llm_verdict)?.category ?? "unknown";
  if ((item.rules_fired ?? []).includes("A5") && !INTIMATE.includes(c)) return "synthetic_ncii";
  return c;
}

/**
 * Auto-confirmed intimate content on a website (not a social platform) is grouped per site: one case
 * and one notice per site, listing all its URLs. A5 items always; A4 items too, when they have no platform.
 */
export function groupsBySite(item: Pick<ItemRow, "llm_verdict" | "rules_fired" | "route" | "platform">): boolean {
  const rules = item.rules_fired ?? [];
  if (rules.includes("A5")) return true;
  return item.route === "auto" && !item.platform && INTIMATE.includes(caseCategory(item));
}

async function findCase(sql: Sql, item: ItemRow, pdqMatch: number, minQuality: number): Promise<Match | null> {
  // One case per site for intimate content on websites (groupsBySite).
  if (groupsBySite(item)) {
    if (!item.domain) return null;
    const [m] = await sql<{ case_id: string }[]>`
      select c.id as case_id from cases c join item i on i.case_id = c.id
       where i.domain = ${item.domain} and i.id <> ${item.id} and c.stage <> 'closed'
         and c.category in ('morph', 'ncii', 'synthetic_ncii')
       order by c.created_at limit 1`;
    return m ? { case_id: m.case_id, via: "site" } : null;
  }
  if (item.pdq && (item.pdq_quality ?? 0) >= minQuality) {
    const [m] = await sql<{ case_id: string; dist: number }[]>`
      select n.case_id, n.dist from pdq_nearest(${item.pdq}::bit(256), ${item.id}) n
        join cases c on c.id = n.case_id
       where c.stage <> 'closed'`;
    if (m && m.dist <= pdqMatch) return { case_id: m.case_id, via: "pdq", dist: m.dist };
  }
  if (item.platform && item.handle_norm) {
    const [m] = await sql<{ case_id: string }[]>`
      select i.case_id from item i join cases c on c.id = i.case_id
       where i.platform = ${item.platform} and i.handle_norm = ${item.handle_norm}
         and i.id <> ${item.id} and c.stage <> 'closed'
       order by i.first_seen_at limit 1`;
    if (m) return { case_id: m.case_id, via: "account" };
  }
  return null;
}

async function clusterOne(ctx: Ctx, item: ItemRow): Promise<"joined" | "opened"> {
  const { sql, settings } = ctx;
  const auto = item.route === "auto";
  const category = caseCategory(item);
  const match = await findCase(sql, item, settings.pdq.match, settings.pdq.min_quality);

  return await sql.begin(async (tx) => {
    let caseId: string;
    let message: string;
    if (match) {
      caseId = match.case_id;
      const [c] = await tx<CaseState[]>`select stage, confirmed from cases where id = ${caseId} for update`;
      const next = afterJoin(c, auto);
      await tx`update item set case_id = ${caseId} where id = ${item.id}`;
      await tx`
        update cases set
          stage = ${next.stage},
          confirmed = confirmed or ${auto},
          reopen_count = reopen_count + ${next.reopen ? 1 : 0},
          category = case when category is null or category = 'unknown' then ${category} else category end,
          item_count = (select count(*) from item where case_id = ${caseId}),
          platforms = (select coalesce(array_agg(distinct platform) filter (where platform is not null), '{}')
                         from item where case_id = ${caseId}),
          removed_at = case when ${next.reopen} then null else removed_at end
        where id = ${caseId}`;
      if (next.supersede) await tx`update draft set superseded = true where case_id = ${caseId} and not superseded`;
      message = match.via === "pdq"
        ? `Joined an existing case: near-identical image (PDQ distance ${match.dist})`
        : match.via === "site"
        ? `Joined the open case for ${item.domain}`
        : "Joined an existing case: same account";
      if (next.reopen) message = "Reopened a removed case: the content is back";
    } else {
      const [c] = await tx<{ id: string }[]>`
        insert into cases (category, stage, confirmed, item_count, platforms, first_detected_at)
        values (${category}, ${auto ? "evidence" : "review"}, ${auto}, 1,
                ${item.platform ? [item.platform] : []}::text[], ${item.first_seen_at})
        returning id`;
      caseId = c.id;
      await tx`update item set case_id = ${caseId} where id = ${item.id}`;
      message = `Opened a new ${category.replaceAll("_", " ")} case${item.platform ? ` on ${item.platform}` : ""}`;
    }
    if (item.route === "review") {
      await tx`
        insert into review_task (kind, item_id, case_id, reasons)
        values ('item', ${item.id}, ${caseId}, ${item.rules_fired ?? []}::text[])
        on conflict do nothing`;
    }
    await tx`update item set stage = 'done', attempts = 0, lease_until = null, error = null where id = ${item.id}`;
    await logEvent(tx as unknown as Sql, {
      agent: "clusterer",
      action: match ? "joined_case" : "opened_case",
      item_id: item.id,
      case_id: caseId,
      message,
      data: { via: match?.via ?? null, dist: match?.dist ?? null, route: item.route },
    });
    return match ? "joined" : "opened";
  });
}

export async function cluster(ctx: Ctx, limit = 30): Promise<Record<string, number>> {
  const items = await claimItems(ctx.sql, "cluster", limit, 120);
  const out: Record<string, number> = {};
  // One at a time, so copies found in the same batch join the case the first one opened.
  for (const item of items) {
    try {
      const r = await clusterOne(ctx, item);
      out[r] = (out[r] ?? 0) + 1;
    } catch (e) {
      out.failed = (out.failed ?? 0) + 1;
      await failItem(ctx.sql, item, `cluster:${errorCode(e)}`);
    }
  }
  if (out.failed) {
    await logEvent(ctx.sql, { agent: "clusterer", action: "cluster_failed", message: `${out.failed} items could not be grouped; will retry`, data: out });
  }
  return out;
}
