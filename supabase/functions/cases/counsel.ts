// Counsel step: for each case in stage `draft`, plan the routes (code), get the factual fields from
// Claude Sonnet 5.5 (one call per case), render every notice from its template and store the drafts.
// The Analyst has budget priority: Counsel starts no call once today's spend reaches 80% of the cap,
// and cases wait in `draft`. Earlier drafts of the case are marked superseded. Case -> check.
import { aiBudget, NON_ANALYST_SHARE } from "../_shared/claude.ts";
import {
  type CounselEvidence, type CounselItem, planDrafts, type PlannedDraft, runCounsel, standardFacts,
} from "../_shared/counsel.ts";
import { logEvent } from "../_shared/events.ts";
import { isCaptureStatus } from "../_shared/evidence.ts";
import { parseVerdict } from "../_shared/gate.ts";
import {
  type Facts, renderDraft, type RenderedDraft, type TemplateEvidence, type TemplateItem,
} from "../_shared/templates/index.ts";
import type { CaseRow, Category, ItemRow } from "../_shared/types.ts";
import { errorCode, logEventThrottled, msLeft } from "../process/common.ts";
import {
  claimCases, type Ctx, failCase, itemRefs, loadCaseItems, loadEvidence, moveCase, openCaseTask, releaseCases,
  StageConflict,
} from "./common.ts";

/** An evidence row with its ref (E1, E2, ...), as loadEvidence returns it. */
export interface Ev {
  item_id: string | null;
  kind: string;
  data: unknown;
  sha256: string | null;
  ref: string;
}
const data = (e: Ev | undefined) => (e?.data ?? {}) as Record<string, unknown>;

/** Short code-written summary of an evidence record for the prompt (no URLs, dates or names). */
export function evidenceSummary(e: Ev): string {
  const d = data(e);
  switch (e.kind) {
    case "headers":
      return d.status ? `HTTP status ${d.status} (${(d.headers as Record<string, string>)?.["content-type"] ?? "unknown type"})` : "page did not respond";
    case "page_text": {
      const v = d.youtube as { found?: boolean; privacy_status?: string; channel_title?: string } | null | undefined;
      if (d.source === "youtube_api") {
        if (!v) return "YouTube Data API not available; stored title and snippet only";
        return v.found
          ? `YouTube Data API: video ${v.privacy_status ?? "found"}, channel ${v.channel_title ?? "unknown"}`
          : "YouTube Data API: video not found (removed or private)";
      }
      const linked = (d.linked_hosts as { operator: string; kind: string }[] | null | undefined) ?? [];
      const out = linked.length
        ? `; links out to ${linked.map((h) => `${h.operator} (${h.kind.replace("_", " ")})`).join(", ")} (not opened)`
        : "";
      if (d.fresh_skipped === "link_host") return `file locker or link service, never opened${out}`;
      return (d.fresh ? "page title and text captured" : "stored title and snippet only") + out;
    }
    case "rdap":
      return d.registrar ? `domain registered through ${d.registrar}` : "registration data not available";
    case "hashes":
      return d.sha256 ? "image SHA-256 and PDQ hash recorded" : "no image hash";
    default:
      return "manifest sealing all records";
  }
}

function counselItem(i: ItemRow, ref: string, pdqMatch: number): CounselItem {
  const v = parseVerdict(i.llm_verdict);
  return {
    ref, platform: i.platform, domain: i.domain, domain_class: i.domain_class, source: i.source,
    face_band: i.face_band, nsfw_label: i.nsfw_label, other_faces: i.other_faces,
    pdq_match: i.pdq_match_dist != null && i.pdq_match_dist <= pdqMatch,
    analyst_category: v?.category ?? null, analyst_reasons: v?.reasons ?? [],
    title: i.title, text_excerpt: i.text_excerpt ?? i.snippet,
  };
}

function templateItem(i: ItemRow, ref: string, evidence: Ev[]): TemplateItem {
  const h = data(evidence.find((e) => e.item_id === i.id && e.kind === "headers"));
  const x = data(evidence.find((e) => e.item_id === i.id && e.kind === "hashes"));
  const page = data(evidence.find((e) => e.item_id === i.id && e.kind === "page_text"));
  const video = page.youtube as
    | { fetched_at: string; found: boolean; privacy_status: string | null }
    | null
    | undefined;
  return {
    ref, url: i.url, image_url: i.image_url, platform: i.platform, domain: i.domain,
    first_seen_at: String(x.first_seen_at ?? new Date(i.first_seen_at).toISOString()),
    sha256: (x.sha256 as string) ?? null, pdq_hex: (x.pdq as string) ?? null,
    http_status: isCaptureStatus(Number(h.status ?? 0)) ? Number(h.status) : null,
    captured_at: (h.captured_at as string) ?? null,
    youtube: video
      ? { at: String(video.fetched_at), state: video.found ? video.privacy_status ?? "found" : "not found (removed or private)" }
      : null,
    linked_hosts: (page.linked_hosts as TemplateItem["linked_hosts"]) ?? null,
  };
}

/** Routes and recipients for a case; website notices go to the host's RDAP abuse address. */
export function casePlans(category: Category, items: ItemRow[], evidence: Ev[]): PlannedDraft[] {
  const refs = itemRefs(items);
  const abuse: Record<string, string | null> = {};
  for (const e of evidence.filter((e) => e.kind === "rdap")) {
    const d = data(e);
    if (d.domain) abuse[String(d.domain)] ??= (d.abuse_email as string) ?? null;
  }
  return planDrafts(category, items.map((i) => ({ ref: refs.get(i.id)!, platform: i.platform, domain: i.domain })), abuse);
}

/** Renders every planned notice from its template (pure). */
export function renderCaseDrafts(
  caseId: string,
  category: Category,
  items: ItemRow[],
  evidence: Ev[],
  plans: PlannedDraft[],
  facts: Facts,
): RenderedDraft[] {
  const refs = itemRefs(items);
  const manifest = evidence.find((e) => e.kind === "manifest");
  const tEvidence: TemplateEvidence[] = evidence.map((e) => ({
    ref: e.ref, kind: e.kind, item_ref: e.item_id ? refs.get(e.item_id) ?? null : null, sha256: e.sha256 ?? "",
  }));
  return plans.map((p) =>
    renderDraft({
      case_id: caseId, category, route: p.route, platform: p.platform, recipient: p.recipient, contact: p.contact,
      items: items.filter((i) => p.item_refs.includes(refs.get(i.id)!)).map((i) => templateItem(i, refs.get(i.id)!, evidence)),
      evidence: tEvidence, facts,
      manifest: { sha256: manifest?.sha256 ?? "", db_time: String(data(manifest).db_time ?? "") },
    })
  );
}

async function draftCase(ctx: Ctx, c: CaseRow, run: { stop: string | null; cost: number }) {
  const { sql, settings } = ctx;
  const items = await loadCaseItems(sql, c.id);
  const refs = itemRefs(items);
  const evidence = await loadEvidence(sql, c.id, items);
  const manifest = evidence.find((e) => e.kind === "manifest");
  if (!items.length || !manifest) {
    // The evidence is missing or out of date: rebuild it.
    await sql`update cases set stage = 'evidence', attempts = 0, lease_until = null where id = ${c.id} and stage = 'draft'`;
    return "rebuild";
  }
  const category = (c.category ?? "unknown") as Category;
  const plans = casePlans(category, items, evidence);
  if (!plans.length) {
    await sql.begin(async (tx) => {
      await moveCase(tx, c.id, "draft", "review");
      await openCaseTask(tx, c.id, [`No legal route in the registry fits a ${category.replace("_", " ")} case on these platforms`]);
    });
    return "no_route";
  }

  const evRefs = evidence.map((e) => e.ref);
  let facts: Facts;
  {
    const res = await runCounsel(
      sql, c.id, { category, platforms: c.platforms ?? [] },
      items.map((i) => counselItem(i, refs.get(i.id)!, settings.pdq.match)),
      evidence.map((e): CounselEvidence => ({
        ref: e.ref, kind: e.kind, item_ref: e.item_id ? refs.get(e.item_id) ?? null : null, summary: evidenceSummary(e),
      })),
    );
    run.cost += res.cost_usd;
    if (res.ok) facts = res.facts;
    else if (res.reason === "refusal") {
      facts = standardFacts(category, [...refs.values()], evRefs);
      await logEvent(sql, {
        agent: "counsel", action: "declined", case_id: c.id,
        message: "The AI declined to describe this case; standard wording is used and a person will read it",
      });
    } else if (res.reason === "budget" || res.reason === "rate_limit") {
      run.stop = res.reason;
      await releaseCases(sql, [c.id]);
      return "waiting";
    } else throw Object.assign(new Error("counsel"), { code: res.error ?? "error" });
  }

  const drafts = renderCaseDrafts(c.id, category, items, evidence, plans, facts);

  await sql.begin(async (tx) => {
    await moveCase(tx, c.id, "draft", "check");
    await tx`update draft set superseded = true where case_id = ${c.id} and not superseded`;
    for (const d of drafts) {
      await tx`
        insert into draft (case_id, route, variant, platform, fields, rendered_text, preview, due_hours)
        values (${c.id}, ${d.route}, ${d.variant}, ${d.platform}, ${JSON.stringify(d.fields)}::text::jsonb,
                ${d.rendered_text}, ${JSON.stringify(d.preview)}::text::jsonb, ${d.due_hours})`;
    }
  });
  const labels = [...new Set(drafts.map((d) => d.route === "it_rules" ? `IT Rules (${d.variant})` : d.route === "take_it_down" ? "TAKE IT DOWN" : "platform form"))];
  await logEvent(sql, {
    agent: "counsel", action: "drafted", case_id: c.id,
    message: `Drafted ${drafts.length} notice${drafts.length === 1 ? "" : "s"}: ${labels.join(", ")}`,
    data: { drafts: drafts.length, routes: drafts.map((d) => `${d.route}:${d.variant}`), facts: facts.source },
  });
  return "drafted";
}

export async function counsel(ctx: Ctx, limit = 3): Promise<Record<string, unknown>> {
  const { sql } = ctx;
  const out: Record<string, unknown> = { drafted: 0, held: 0, waiting: 0, failed: 0, cost_usd: 0 };
  const { spent, cap } = await aiBudget(sql);
  if (spent >= cap * NON_ANALYST_SHARE) {
    await logEventThrottled(sql, {
      agent: "counsel", action: "ai_budget_paused",
      message: "AI budget for drafting is used up today; cases wait for the next day",
    }, 180);
    return { ...out, paused: "budget" };
  }
  const run = { stop: null as string | null, cost: 0 };
  const cases = await claimCases(sql, "draft", limit);
  for (const c of cases) {
    if (run.stop || msLeft(ctx) < 30_000) {
      await releaseCases(sql, [c.id]);
      (out.waiting as number)++;
      continue;
    }
    try {
      const r = await draftCase(ctx, c, run);
      if (r === "drafted") (out.drafted as number)++;
      else if (r === "waiting") (out.waiting as number)++;
      else (out.held as number)++;
    } catch (e) {
      if (e instanceof StageConflict) continue;
      (out.failed as number)++;
      await failCase(sql, c, "counsel", errorCode(e));
    }
  }
  if (run.stop === "budget") {
    await logEventThrottled(sql, {
      agent: "counsel", action: "ai_budget_paused",
      message: "AI budget for drafting is used up today; cases wait for the next day",
    }, 180);
  } else if (run.stop === "rate_limit") {
    await logEventThrottled(sql, {
      agent: "counsel", action: "ai_busy", message: "The AI service is busy; drafting will be retried shortly",
    }, 30);
  }
  out.cost_usd = Math.round(run.cost * 1e6) / 1e6;
  return out;
}
