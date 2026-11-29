// One process run: Clusterer <- Gatekeeper <- Analyst <- Verifier <- Sifter, each on a claimed batch,
// within a wall-clock budget (Edge Functions stop at 150 s; we aim for ~100 s).
import { getSettings } from "../_shared/settings.ts";
import { analyze } from "./analyze.ts";
import { cluster } from "./clusterer.ts";
import { type Ctx, msLeft, type Sql } from "./common.ts";
import { gateStep } from "./gatekeeper.ts";
import { sift } from "./sifter.ts";
import { verify } from "./verifier.ts";

// Drain from the end: downstream steps run first, so a slow upstream step (a busy image worker,
// slow page fetches) can never starve them. Items move one step per run at most.
export const STEPS = {
  cluster: (ctx: Ctx) => cluster(ctx),
  gate: (ctx: Ctx) => gateStep(ctx),
  analyze: (ctx: Ctx) => analyze(ctx),
  verify: (ctx: Ctx) => verify(ctx),
  sift: (ctx: Ctx) => sift(ctx),
};
export type StepName = keyof typeof STEPS;

export interface RunOptions {
  budgetMs?: number;
  ignorePause?: boolean; // local runner only
  steps?: StepName[];
}

export async function runProcess(sql: Sql, opts: RunOptions = {}) {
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
