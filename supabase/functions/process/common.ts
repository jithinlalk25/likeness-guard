// Shared plumbing for the process steps: run context, leases, retries, throttled events.
import type postgres from "npm:postgres@3.4.5";
import { type EventInput, logEvent } from "../_shared/events.ts";
import type { Settings } from "../_shared/settings.ts";
import type { ItemRow } from "../_shared/types.ts";

export type Sql = postgres.Sql;

export interface Ctx {
  sql: Sql;
  settings: Settings;
  deadline: number; // epoch ms; steps stop starting new work after it
}

export const msLeft = (ctx: Ctx) => ctx.deadline - Date.now();

export const MAX_ATTEMPTS = 3;

export function claimItems(sql: Sql, stage: string, limit: number, leaseS = 180): Promise<ItemRow[]> {
  return sql<ItemRow[]>`select * from claim_items(${stage}, ${limit}, ${leaseS})`;
}

/** Gives items back for a later run without counting the attempt (outages, AI budget, rate limits). */
export async function release(sql: Sql, ids: string[]) {
  if (!ids.length) return;
  await sql`update item set lease_until = null, attempts = greatest(attempts - 1, 0) where id = any(${ids}::uuid[])`;
}

/** A step failed on this item: retry on a later run, or park it in `error` after MAX_ATTEMPTS. */
export async function failItem(sql: Sql, item: ItemRow, code: string) {
  const final = item.attempts >= MAX_ATTEMPTS;
  await sql`
    update item set lease_until = null, error = ${code.slice(0, 80)},
           stage = ${final ? "error" : item.stage}
     where id = ${item.id}`;
}

/** A short error code that never contains a URL or page text. */
export function errorCode(e: unknown): string {
  if (e instanceof DOMException && e.name === "TimeoutError") return "timeout";
  const code = (e as { code?: unknown })?.code;
  return typeof code === "string" ? code : e instanceof Error ? e.name : "unknown";
}

/** Logs an event unless the same action was logged in the last `minutes` (avoids a feed full of repeats). */
export async function logEventThrottled(sql: Sql, e: EventInput, minutes = 60) {
  const [recent] = await sql`
    select 1 from event where action = ${e.action} and at > now() - make_interval(mins => ${minutes}) limit 1`;
  if (!recent) await logEvent(sql, e);
}

/** One short per-item trail event (data.detail = true; the main feed hides these). No titles, URLs or handles. */
export async function logDetail(
  sql: Sql,
  e: { agent: EventInput["agent"]; action: string; item_id: string; case_id?: string | null; message: string; data?: Record<string, unknown> },
) {
  await logEvent(sql, { ...e, data: { ...e.data, detail: true } });
}

/** Runs fn over items with at most `n` in flight. */
export async function mapLimit<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, worker));
  return out;
}

export interface AllowEntry {
  platform: string | null;
  handle_norm: string | null;
  domain: string | null;
}

/** Allowlist match: same platform + handle, or the item's domain equals or is a subdomain of a listed domain. */
export function isAllowlisted(
  item: { platform: string | null; handle_norm: string | null; domain: string | null },
  list: AllowEntry[],
): boolean {
  return list.some((a) => {
    if (a.handle_norm && item.handle_norm && a.handle_norm === item.handle_norm && (a.platform ?? null) === item.platform) {
      return true;
    }
    if (!a.handle_norm && a.domain && item.domain) {
      return item.domain === a.domain || item.domain.endsWith(`.${a.domain}`);
    }
    return false;
  });
}

export function loadAllowlist(sql: Sql): Promise<AllowEntry[]> {
  return sql<AllowEntry[]>`select platform, handle_norm, domain from allowlist`;
}
