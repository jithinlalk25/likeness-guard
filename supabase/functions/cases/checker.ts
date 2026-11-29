// Checker step: verifies every current draft of a case in stage `check` against its evidence pack.
//  - Any failure other than a missing recipient (a fact not in the evidence, a name, evidence that
//    could not be captured, ...) stops the whole case: `review` with a case task.
//  - A draft whose only problem is a missing recipient is not staged (no staged_at, no clock); its
//    check report carries needs_contact. The case is still `staged` if at least one draft passed.
//  - No draft passed -> `review`.
import { blockingFailures, checkDraft, type CheckReport } from "../_shared/checker.ts";
import { logEvent } from "../_shared/events.ts";
import type { DraftRow, EvidenceRow } from "../_shared/types.ts";
import { errorCode } from "../process/common.ts";
import { claimCases, type Ctx, failCase, moveCase, openCaseTask, StageConflict } from "./common.ts";

export type Outcome = { stage: "staged"; ready: string[] } | { stage: "review"; reasons: string[] };

/** Decides the case outcome from the drafts' reports (pure). `ids` are the draft ids, in order. */
export function caseOutcome(ids: string[], reports: CheckReport[]): Outcome {
  const blocking = [...new Set(reports.flatMap(blockingFailures))];
  if (!ids.length) return { stage: "review", reasons: ["There are no drafts to check"] };
  if (blocking.length) return { stage: "review", reasons: blocking.slice(0, 20) };
  const ready = ids.filter((_, n) => reports[n].ok);
  if (!ready.length) return { stage: "review", reasons: [...new Set(reports.flatMap((r) => r.failures))].slice(0, 20) };
  return { stage: "staged", ready };
}

export async function checker(ctx: Ctx, limit = 10): Promise<Record<string, number>> {
  const { sql } = ctx;
  const out = { staged: 0, held: 0, failed: 0 };
  const cases = await claimCases(sql, "check", limit, 60);
  for (const c of cases) {
    try {
      const drafts = await sql<DraftRow[]>`
        select * from draft where case_id = ${c.id} and not superseded order by created_at, id`;
      const evidence = await sql<EvidenceRow[]>`select * from evidence where case_id = ${c.id}`;
      const reports = drafts.map((d) => checkDraft(d, evidence));
      const outcome = caseOutcome(drafts.map((d) => d.id), reports);

      await sql.begin(async (tx) => {
        for (const [n, d] of drafts.entries()) {
          await tx`update draft set check_report = ${JSON.stringify(reports[n])}::text::jsonb where id = ${d.id}`;
        }
        if (outcome.stage === "staged") {
          await moveCase(tx, c.id, "check", "staged");
          // staged_at keeps the first staging (time-to-staged metric); each ready draft's own clock starts now.
          await tx`update cases set staged_at = coalesce(staged_at, now()), removed_at = null where id = ${c.id}`;
          await tx`update draft set staged_at = now() where id in ${tx(outcome.ready)}`;
        } else {
          await moveCase(tx, c.id, "check", "review");
          await openCaseTask(tx, c.id, outcome.reasons);
        }
      });

      if (outcome.stage === "staged") {
        out.staged++;
        const ready = drafts.filter((d) => outcome.ready.includes(d.id));
        const waiting = drafts.length - ready.length;
        const clocks = ready.map((d) => d.due_hours).filter((h): h is number => h != null);
        const shortest = clocks.length ? Math.min(...clocks) : null;
        await logEvent(sql, {
          agent: "checker", action: "staged", case_id: c.id,
          message: `Checked and staged ${ready.length} notice${ready.length === 1 ? "" : "s"}` +
            (waiting ? ` (${waiting} need${waiting === 1 ? "s" : ""} a contact)` : "") + "; " +
            (shortest == null ? "no legal clock (platform forms only)" : `shortest clock ${shortest} h if sent now`),
          data: {
            drafts: drafts.length, staged: ready.length, needs_contact: waiting, shortest_clock_h: shortest,
            warnings: reports.flatMap((r) => r.warnings).length,
          },
        });
      } else {
        out.held++;
        await logEvent(sql, {
          agent: "checker", action: "held", case_id: c.id,
          message: `Held for review: ${outcome.reasons.length} check${outcome.reasons.length === 1 ? "" : "s"} failed`,
          data: { failures: outcome.reasons.length },
        });
      }
    } catch (e) {
      if (e instanceof StageConflict) continue;
      out.failed++;
      await failCase(sql, c, "checker", errorCode(e));
    }
  }
  return out;
}
