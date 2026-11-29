// Gatekeeper step: builds GateInput from the item and runs the pure gate(). This is the only place
// that writes item.route. A possible minor (minor_stop) keeps only url and route; every other
// content field is cleared and nothing further is processed.
import { logEvent } from "../_shared/events.ts";
import { describeGate, gate, type GateInput, type GateResult, parseVerdict } from "../_shared/gate.ts";
import { findsName } from "../_shared/redact.ts";
import { routesFor } from "../_shared/routes.ts";
import type { Settings } from "../_shared/settings.ts";
import type { ItemRow } from "../_shared/types.ts";
import { type AllowEntry, claimItems, type Ctx, errorCode, failItem, isAllowlisted, loadAllowlist, type Sql } from "./common.ts";

export function gateInput(
  i: ItemRow,
  s: Pick<Settings, "pdq">,
  allow: AllowEntry[],
  matchCaseConfirmed: boolean,
  finds: (s: string | null) => boolean = findsName,
): GateInput {
  const llm = parseVerdict(i.llm_verdict);
  const pdq_match = i.pdq_match_dist != null && i.pdq_match_dist <= s.pdq.match &&
    (i.pdq_quality ?? 0) >= s.pdq.min_quality;
  return {
    allowlisted: isAllowlisted(i, allow),
    face_band: i.face_band ?? "none",
    pdq_match,
    pdq_confirmed_match: pdq_match && matchCaseConfirmed,
    name_match: i.name_match === true,
    name_in_listing: [i.title, i.url, i.page_url, i.snippet].some((t) => finds(t)),
    tags: i.tags ?? [],
    domain_class: i.domain_class,
    platform: i.platform,
    nsfw_label: i.nsfw_label,
    other_faces: i.other_faces ?? 0,
    llm,
    has_route: routesFor(llm?.category, i.platform).length > 0,
  };
}

async function save(sql: Sql, item: ItemRow, r: GateResult) {
  const next = r.route === "auto" || r.route === "review" ? "cluster" : "done";
  if (r.route === "minor_stop") {
    // Keep url (and url_norm, which is derived from it and required) and the route. Clear everything else.
    await sql`
      update item set route = 'minor_stop', rules_fired = ${r.rules_fired}, gate_version = ${r.gate_version},
             gated_at = now(), stage = 'done', attempts = 0, lease_until = null,
             page_url = null, image_url = null, domain = null, platform = null, handle_norm = null, query_id = null,
             title = null, snippet = null, text_excerpt = null, name_match = null,
             sha256 = null, pdq = null, pdq_quality = null, width = null, height = null,
             nsfw_label = null, nsfw_score = null, face_count = null, face_sim = null, face_band = null, other_faces = null,
             pdq_match_item_id = null, pdq_match_dist = null, pdq_match_case_id = null, pdq_match_confirmed = null,
             domain_class = null, llm_verdict = null, case_id = null, error = null
       where id = ${item.id}`;
    return;
  }
  await sql`
    update item set route = ${r.route}, rules_fired = ${r.rules_fired}, gate_version = ${r.gate_version},
           gated_at = now(), stage = ${next}, attempts = 0, lease_until = null, error = null
     where id = ${item.id}`;
}

export async function gateStep(ctx: Ctx, limit = 50): Promise<Record<string, number>> {
  const { sql, settings } = ctx;
  const items = await claimItems(sql, "gate", limit, 120);
  if (!items.length) return {};
  const allow = await loadAllowlist(sql);
  const caseIds = [...new Set(items.map((i) => i.pdq_match_case_id).filter((x): x is string => !!x))];
  const confirmed = new Set(
    caseIds.length
      ? (await sql<{ id: string }[]>`select id from cases where id = any(${caseIds}::uuid[]) and confirmed`).map((r) => r.id)
      : [],
  );
  const out: Record<string, number> = {};
  for (const item of items) {
    try {
      const input = gateInput(item, settings, allow, !!item.pdq_match_case_id && confirmed.has(item.pdq_match_case_id));
      const r = gate(input, { gate_version: settings.gate_version });
      await save(sql, item, r);
      out[r.route] = (out[r.route] ?? 0) + 1;
      await logEvent(sql, {
        agent: "gatekeeper",
        action: r.route,
        item_id: item.id,
        message: describeGate(r),
        data: { rules: r.rules_fired, gate_version: r.gate_version },
      });
      if (r.llm_code_disagreement) {
        await logEvent(sql, {
          agent: "gatekeeper",
          action: "llm_code_disagreement",
          item_id: item.id,
          message: "The AI was confident, but the rules chose a different route",
          data: { route: r.route, rules: r.rules_fired },
        });
      }
    } catch (e) {
      out.failed = (out.failed ?? 0) + 1;
      await failItem(sql, item, `gate:${errorCode(e)}`);
    }
  }
  return out;
}
