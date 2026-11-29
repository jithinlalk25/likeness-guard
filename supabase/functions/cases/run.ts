// One cases run: Clerk -> Counsel -> Checker, each on a claimed batch, within a wall-clock budget
// (Edge Functions stop at 150 s; we aim for ~100 s). A case can go from evidence to staged in one run.
import { getSettings } from "../_shared/settings.ts";
import { type Ctx, msLeft, type Sql } from "../process/common.ts";
import { checker } from "./checker.ts";
import { clerk } from "./clerk.ts";
import { counsel } from "./counsel.ts";

export const STEPS = {
  clerk: (ctx: Ctx) => clerk(ctx),
  counsel: (ctx: Ctx) => counsel(ctx),
  checker: (ctx: Ctx) => checker(ctx),
};
export type StepName = keyof typeof STEPS;

export interface RunOptions {
  budgetMs?: number;
  ignorePause?: boolean; // local runner only
  steps?: StepName[];
}

export async function runCases(sql: Sql, opts: RunOptions = {}) {
  const start = Date.now();
  const settings = await getSettings(sql);
  if (settings.engine_paused && !opts.ignorePause) return { paused: true };
  const ctx: Ctx = { sql, settings, deadline: start + (opts.budgetMs ?? 100_000) };
  const results: Record<string, unknown> = {};
  for (const name of opts.steps ?? (Object.keys(STEPS) as StepName[])) {
    if (msLeft(ctx) < 10_000) {
      results[name] = "skipped: out of time";
      continue;
    }
    results[name] = await STEPS[name](ctx);
  }
  return { paused: false, ms: Date.now() - start, results };
}
