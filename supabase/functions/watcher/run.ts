// Watcher (code): re-checks the links of staged and removed cases. YouTube videos through the
// YouTube Data API (videos.list: missing or private = down), everything else by HTTP status, soft-404 text
// ("page not found", "video unavailable", ...) and, for image links, whether the bytes still match
// the Verifier's SHA-256 (hashed in memory, never stored). Updates item liveness; when every item
// of a staged case is down the case is `removed`; a removed case with an item back up is `staged`.
// Gentle on hosts: one request at a time per domain, a few domains in parallel, timeouts, capped bodies.
import {
  judgeLive, type LiveVerdict, probe, type ProbeResult, youtubeId, youtubeLive, youtubeLookup, type YoutubeLookup,
} from "../_shared/evidence.ts";
import { logEvent } from "../_shared/events.ts";
import { lookupHost } from "../_shared/lockers.ts";
import { getSettings } from "../_shared/settings.ts";
import type { LiveState } from "../_shared/types.ts";
import { errorCode, mapLimit, type Sql } from "../process/common.ts";

interface WatchItem {
  id: string;
  case_id: string;
  url: string;
  image_url: string | null;
  sha256: string | null;
  domain: string | null;
  live_state: LiveState;
}

export interface WatchOptions {
  budgetMs?: number;
  ignorePause?: boolean;
  limit?: number;
  /** Re-check items checked within the last `minAgeHours` too (default: skip them). */
  force?: boolean;
  caseIds?: string[]; // local runs: only these cases
  probe?: (url: string, image: boolean) => Promise<ProbeResult>;
  youtube?: (ids: string[]) => Promise<YoutubeLookup>;
}

/** Verdict for a YouTube item from the API lookup (pure). An API failure tells us nothing. */
export function youtubeVerdict(id: string, yt: YoutubeLookup): LiveVerdict {
  if (!yt.ok) return { state: "unknown", reason: "youtube_api_error" };
  const v = yt.videos.get(id);
  return v ? youtubeLive(v) : { state: "unknown", reason: "youtube_not_asked" };
}

const MIN_AGE_HOURS = 5;

/** Next case stage from its items' states (pure). Null = no change. */
export function nextCaseStage(stage: string, states: LiveState[]): "removed" | "staged" | null {
  if (!states.length) return null;
  if (stage === "staged" && states.every((s) => s === "down")) return "removed";
  if (stage === "removed" && states.some((s) => s === "live")) return "staged";
  return null;
}

const online = (ms: number) => (ms < 3_600_000 ? "within an hour" : `about ${Math.round(ms / 3_600_000)} h`);

export async function runWatcher(sql: Sql, opts: WatchOptions = {}) {
  const start = Date.now();
  const settings = await getSettings(sql);
  if (settings.engine_paused && !opts.ignorePause) return { paused: true };
  const deadline = start + (opts.budgetMs ?? 100_000);
  const doProbe = opts.probe ??
    ((url: string, image: boolean) =>
      probe(url, { body: "any", maxBytes: image ? 8_000_000 : 300_000, timeoutMs: 8_000 }));

  const items = await sql<WatchItem[]>`
    select i.id, i.case_id, i.url, i.image_url, i.sha256, i.domain, i.live_state
      from item i join cases c on c.id = i.case_id
     where c.stage in ('staged', 'removed')
       and (${opts.force === true} or i.last_checked_at is null
            or i.last_checked_at < now() - make_interval(hours => ${MIN_AGE_HOURS}))
       ${opts.caseIds ? sql`and c.id in ${sql(opts.caseIds)}` : sql``}
     order by (i.live_state = 'unknown') desc, i.last_checked_at nulls first
     limit ${opts.limit ?? 60}`;

  // YouTube: one videos.list call for every video in this run (watch pages answer bots with 429).
  const videoIds = items.map((i) => youtubeId(i.url)).filter((x): x is string => !!x);
  const yt = videoIds.length ? await (opts.youtube ?? youtubeLookup)(videoIds) : null;

  // One queue per domain, so each host sees at most one request at a time.
  const byDomain = new Map<string, WatchItem[]>();
  for (const it of items) byDomain.set(it.domain ?? it.url, [...(byDomain.get(it.domain ?? it.url) ?? []), it]);

  const counts = { live: 0, down: 0, unknown: 0, failed: 0, skipped: 0 };
  const touched = new Set<string>();
  await mapLimit([...byDomain.values()], 4, async (queue) => {
    for (const it of queue) {
      if (Date.now() > deadline - 10_000) {
        counts.skipped++;
        continue;
      }
      try {
        const image = it.image_url != null && it.url === it.image_url;
        const vid = youtubeId(it.url);
        const v: LiveVerdict = vid && yt
          ? youtubeVerdict(vid, yt)
          : it.domain && lookupHost(it.domain)
          ? { state: "unknown", reason: "link_host_not_opened" } // lockers and short links are never opened
          : judgeLive(await doProbe(it.url, image), image ? it.sha256 : null);
        await sql`
          update item set
            live_state = case when ${v.state} = 'unknown' then live_state else ${v.state} end,
            down_since = case when ${v.state} = 'down' then coalesce(down_since, now())
                              when ${v.state} = 'live' then null else down_since end,
            live_checks = live_checks + 1,
            last_checked_at = now()
          where id = ${it.id}`;
        counts[v.state]++;
        if (v.state !== "unknown" && v.state !== it.live_state) touched.add(it.case_id);
      } catch (e) {
        counts.failed++;
        console.error(JSON.stringify({ fn: "watcher", item: it.id, error: errorCode(e) }));
      }
    }
  });

  // Case transitions for cases whose items changed state.
  const transitions = { removed: 0, restaged: 0 };
  for (const caseId of touched) {
    const [c] = await sql<{ stage: string; first_detected_at: Date | null; staged_at: Date | null }[]>`
      select stage, first_detected_at, staged_at from cases where id = ${caseId}`;
    const states = (await sql<{ live_state: LiveState }[]>`select live_state from item where case_id = ${caseId}`)
      .map((r) => r.live_state);
    const next = c ? nextCaseStage(c.stage, states) : null;
    if (!next) continue;
    const moved = await sql`
      update cases set stage = ${next}, removed_at = ${next === "removed" ? sql`now()` : null}
       where id = ${caseId} and stage = ${c.stage} returning id`;
    if (!moved.length) continue;
    if (next === "removed") {
      transitions.removed++;
      const since = c.first_detected_at ?? c.staged_at;
      await logEvent(sql, {
        agent: "watcher", action: "removed", case_id: caseId,
        message: `${states.length === 1 ? "The link is" : `All ${states.length} links are`} down; case marked removed` +
          (since ? ` (${online(Date.now() - since.getTime())} after detection)` : ""),
        data: { items: states.length },
      });
    } else {
      transitions.restaged++;
      await logEvent(sql, {
        agent: "watcher", action: "back_online", case_id: caseId,
        message: "Content is back online; the case is staged again",
        data: { live: states.filter((s) => s === "live").length, items: states.length },
      });
    }
  }

  if (items.length) {
    await logEvent(sql, {
      agent: "watcher", action: "checked",
      message: `Re-checked ${items.length - counts.skipped} link${items.length === 1 ? "" : "s"}: ` +
        `${counts.live} live, ${counts.down} down, ${counts.unknown + counts.failed} could not tell`,
      data: { ...counts, ...transitions },
    });
  }
  return { paused: false, ms: Date.now() - start, checked: items.length, ...counts, ...transitions };
}
