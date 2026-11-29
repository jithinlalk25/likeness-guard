// Activity feed / audit log. Messages are one short plain sentence and never
// contain page titles, URLs, page text or handles (use domains, counts, scores).
import type postgres from "npm:postgres@3.4.5";
import type { Agent } from "./types.ts";

export interface EventInput {
  agent: Agent;
  action: string;
  item_id?: string | null;
  case_id?: string | null;
  message: string;
  data?: Record<string, unknown> | null;
}

/**
 * Local test runs set LG_EVENT_TEST=1 so their rows are marked {test: true} in data
 * (the event table is append-only, so test events stay but can be told apart).
 * Hosted functions never set it.
 */
export function eventData(
  data: Record<string, unknown> | null | undefined,
  testRun = Deno.env.get("LG_EVENT_TEST") === "1",
): Record<string, unknown> | null {
  if (testRun) return { ...(data ?? {}), test: true };
  return data ?? null;
}

export async function logEvent(sql: postgres.Sql, e: EventInput): Promise<void> {
  const data = eventData(e.data);
  await sql`
    insert into event (agent, action, item_id, case_id, message, data)
    values (${e.agent}, ${e.action}, ${e.item_id ?? null}, ${e.case_id ?? null}, ${e.message},
            ${data == null ? null : JSON.stringify(data)}::text::jsonb)`;
}
