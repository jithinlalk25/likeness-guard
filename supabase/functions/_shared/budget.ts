// Search budgets live in the source_budget table; spend_budget() is atomic (see the schema migration).
import type postgres from "npm:postgres@3.4.5";
import { getMode } from "./sources/fixtures.ts";

/** Spends `n` calls of a source's budget before calling it. False = over the daily or total cap.
 *  Replay and mock modes cost nothing, so they spend nothing. */
export async function spendBudget(sql: postgres.Sql, source: string, n = 1): Promise<boolean> {
  const mode = getMode();
  if (mode === "replay" || mode === "mock") return true;
  const [row] = await sql`select public.spend_budget(${source}, ${n}) as ok`;
  return row?.ok === true;
}
