// Shared plumbing for the case steps (Clerk, Counsel, Checker): claiming, loading a case's items
// and evidence, guarded stage moves, retries and review tasks.
import { logEvent } from "../_shared/events.ts";
import type { CaseRow, CaseStage, EvidenceRow, ItemRow } from "../_shared/types.ts";
import { type Ctx, MAX_ATTEMPTS, type Sql } from "../process/common.ts";

export type { Ctx, Sql };

export function claimCases(sql: Sql, stage: CaseStage, limit: number, leaseS = 150): Promise<CaseRow[]> {
  return sql<CaseRow[]>`select * from claim_cases(${stage}, ${limit}, ${leaseS})`;
}

/** Gives cases back for a later run without counting the attempt (AI budget, rate limits, time). */
export async function releaseCases(sql: Sql, ids: string[]) {
  if (!ids.length) return;
  await sql`update cases set lease_until = null, attempts = greatest(attempts - 1, 0) where id = any(${ids}::uuid[])`;
}

/** Thrown inside a transaction when another step moved the case first; the work is rolled back. */
export class StageConflict extends Error {
  override name = "StageConflict";
}

/** Moves a case only if it is still in the expected stage; resets attempts, lease and error. */
export async function moveCase(tx: Sql, id: string, from: CaseStage, to: CaseStage) {
  const rows = await tx`
    update cases set stage = ${to}, attempts = 0, lease_until = null, error = null
     where id = ${id} and stage = ${from}
    returning id`;
  if (!rows.length) throw new StageConflict();
}

/** Opens a case review task, or updates the reasons of the one already open. */
export async function openCaseTask(tx: Sql, caseId: string, reasons: string[]) {
  const [open] = await tx`
    select id from review_task where case_id = ${caseId} and kind = 'case' and decision is null limit 1`;
  if (open) await tx`update review_task set reasons = ${reasons}::text[] where id = ${open.id}`;
  else await tx`insert into review_task (kind, case_id, reasons) values ('case', ${caseId}, ${reasons}::text[])`;
}

const STEP_NAMES: Record<string, string> = { clerk: "Evidence", counsel: "Drafting", checker: "Checking" };

/** A step failed on a case: retry on a later run, or hold it for a person after MAX_ATTEMPTS. */
export async function failCase(sql: Sql, c: CaseRow, step: "clerk" | "counsel" | "checker", code: string) {
  const error = `${step}:${code}`.slice(0, 80);
  if (c.attempts < MAX_ATTEMPTS) {
    await sql`update cases set lease_until = null, error = ${error} where id = ${c.id}`;
    return;
  }
  await sql.begin(async (tx) => {
    await tx`
      update cases set stage = 'review', lease_until = null, attempts = 0, error = ${error}
       where id = ${c.id} and stage = ${c.stage}`;
    await openCaseTask(tx, c.id, [`${STEP_NAMES[step]} failed ${MAX_ATTEMPTS} times (${code}); a person should look at this case`]);
    await logEvent(tx, {
      agent: step, action: "failed", case_id: c.id,
      message: `${STEP_NAMES[step]} failed ${MAX_ATTEMPTS} times; the case is held for review`,
      data: { error },
    });
  });
}

/**
 * The items a notice may cite: auto-routed items, and review items a person confirmed.
 * Ordered so item refs (I1, I2, ...) are stable.
 */
export function loadCaseItems(sql: Sql, caseId: string): Promise<ItemRow[]> {
  return sql<ItemRow[]>`
    select i.* from item i
     where i.case_id = ${caseId}
       and (i.route = 'auto'
            or (i.route = 'review' and exists (
                  select 1 from review_task t
                   where t.item_id = i.id and t.kind = 'item' and t.decision = 'confirm')))
     order by i.first_seen_at, i.id`;
}

export const KIND_ORDER = ["headers", "page_text", "rdap", "hashes", "manifest"];

/** Evidence rows in a stable order (item order, then kind), with refs E1, E2, ... */
export async function loadEvidence(sql: Sql, caseId: string, items: ItemRow[]) {
  const rows = await sql<EvidenceRow[]>`select * from evidence where case_id = ${caseId}`;
  const pos = new Map(items.map((i, n) => [i.id, n]));
  rows.sort((a, b) =>
    (pos.get(a.item_id ?? "") ?? 1e9) - (pos.get(b.item_id ?? "") ?? 1e9) ||
    KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
  );
  return rows.map((e, n) => ({ ...e, ref: `E${n + 1}` }));
}

export const itemRefs = (items: ItemRow[]) => new Map(items.map((i, n) => [i.id, `I${n + 1}`]));
