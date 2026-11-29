"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { AgentIcon, AgentName, KindTag } from "@/components/agent";
import { api, ApiError, qs } from "@/lib/api";
import { CATEGORY_LABEL, LEGAL_ROUTE_LABEL, ROUTE_LABEL, fmtAgo, fmtDateTime, humanize, legalRouteLabel, recommendationLabel, shortId } from "@/lib/format";
import { POLL_MS, useNow, useVisibleInterval } from "@/lib/hooks";
import type { Category, Event, LegalRoute, Route } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Dollars: tiny values with 2 significant figures ($0.00018), others to 2 places. */
function fmtCost(v: number): string {
  return "$" + (v !== 0 && Math.abs(v) < 0.01 ? v.toPrecision(2) : v.toFixed(2));
}

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;
const routeLabel = (v: string) =>
  v.includes(":") ? legalRouteLabel(v) : LEGAL_ROUTE_LABEL[v as LegalRoute] ?? ROUTE_LABEL[v as Route] ?? humanize(v);

/**
 * The few `event.data` fields worth showing, in plain words. Everything else (rule codes, gate
 * version, domain class, ...) stays in the data and out of the feed.
 */
const FRIENDLY_CHIPS: [key: string, show: (v: unknown) => string | null][] = [
  ["count", (v) => (typeof v === "number" ? plural(v, "item") : null)],
  ["new_items", (v) => (typeof v === "number" ? `${v} new` : null)],
  ["results", (v) => (typeof v === "number" ? plural(v, "result") : null)],
  ["kept", (v) => (typeof v === "number" ? `${v} kept` : null)],
  ["analysed", (v) => (typeof v === "number" ? `${v} analysed` : null)],
  ["items", (v) => (typeof v === "number" ? plural(v, "item") : null)],
  ["drafts", (v) => (typeof v === "number" ? plural(v, "draft") : null)],
  ["staged", (v) => (typeof v === "number" ? `${v} staged` : null)],
  ["removed", (v) => (typeof v === "number" ? `${v} taken down` : null)],
  ["category", (v) => (typeof v === "string" ? CATEGORY_LABEL[v as Category] ?? humanize(v) : null)],
  ["route", (v) => (typeof v === "string" ? routeLabel(v) : null)],
  ["routes", (v) => (Array.isArray(v) && v.length && v.every((x) => typeof x === "string") ? v.map(routeLabel).join(", ") : null)],
  ["recommendation", (v) => (typeof v === "string" ? `AI suggests: ${recommendationLabel(v)}` : null)],
  ["cost_usd", (v) => (typeof v === "number" ? fmtCost(v) : null)],
];

/** `event.data` as an object (older rows may hold a JSON string). */
function dataObject(data: unknown): Record<string, unknown> | null {
  let obj = data;
  if (typeof obj === "string") {
    try {
      obj = JSON.parse(obj);
    } catch {
      return null;
    }
  }
  return obj && typeof obj === "object" && !Array.isArray(obj) ? (obj as Record<string, unknown>) : null;
}

/** Per-item detail steps (`data.detail = true`) are shown in a lighter style. */
export const isDetailEvent = (e: Event) => dataObject(e.data)?.detail === true;

/** A few friendly `data` fields (counts, cost, route or category) as small chips. */
function DataChips({ data }: { data: unknown }) {
  const obj = dataObject(data);
  if (!obj) return null;
  const chips = FRIENDLY_CHIPS.flatMap(([k, show]) => {
    const text = k in obj ? show(obj[k]) : null;
    return text ? [{ k, text }] : [];
  }).slice(0, 4);
  if (!chips.length) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {chips.map(({ k, text }) => (
        <span key={k} className="max-w-64 truncate rounded bg-muted px-1.5 py-px text-[0.7rem] text-muted-foreground tabular-nums">
          {text}
        </span>
      ))}
    </div>
  );
}

export function EventRow({ event, now, showLinks = true }: { event: Event; now: number; showLinks?: boolean }) {
  const detail = isDetailEvent(event);
  return (
    <li className={cn("flex gap-3 py-2.5", detail && "py-1.5 pl-5 opacity-80")}>
      <AgentIcon agent={event.agent} className={cn(detail && "size-6 [&_svg]:size-3.5")} />
      <div className="min-w-0 flex-1">
        <div className={cn("flex flex-wrap items-center gap-x-2 gap-y-0.5", detail ? "text-xs" : "text-sm")}>
          <AgentName agent={event.agent} />
          {!detail && <KindTag agent={event.agent} />}
          <span className="font-mono text-xs text-muted-foreground">{humanize(event.action).toLowerCase()}</span>
          <span className="ml-auto text-xs whitespace-nowrap text-muted-foreground" title={fmtDateTime(event.at)}>
            {fmtAgo(event.at, now)}
          </span>
        </div>
        <p className={detail ? "text-xs text-muted-foreground" : "text-sm"}>{event.message}</p>
        <DataChips data={event.data} />
        {showLinks && (event.case_id || event.item_id) && (
          <div className="mt-1 flex gap-3 text-xs">
            {event.case_id && (
              <Link href={`/case/?id=${event.case_id}`} className="inline-flex items-center text-primary hover:underline">
                Case {shortId(event.case_id)} <ChevronRight className="size-3" />
              </Link>
            )}
            {event.item_id && !event.case_id && (
              <Link href={`/items/?id=${event.item_id}`} className="inline-flex items-center text-primary hover:underline">
                Item {shortId(event.item_id)} <ChevronRight className="size-3" />
              </Link>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

export function EventList({ events, className, showLinks }: { events: Event[]; className?: string; showLinks?: boolean }) {
  const now = useNow(30_000);
  return (
    <ul className={cn("divide-y", className)}>
      {events.map((e) => (
        <EventRow key={e.id} event={e} now={now} showLinks={showLinks} />
      ))}
    </ul>
  );
}

/**
 * Live event feed: loads the newest page, then polls `after=<newest id>` while the tab is visible.
 * `loadOlder` pages back with `before`.
 */
export function useEventFeed(filter: { agent?: string; case_id?: string; limit?: number; detail?: boolean }) {
  const { agent, case_id, limit = 50 } = filter;
  // The API leaves out per-item detail steps unless asked (`detail=1`).
  const detail = filter.detail ? 1 : undefined;
  const [feed, setFeed] = useState<{ key: string; events: Event[] } | undefined>(undefined);
  const [error, setError] = useState<ApiError | undefined>(undefined);
  const [hasMore, setHasMore] = useState(true);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const eventsRef = useRef<Event[] | undefined>(undefined);
  const key = `${agent ?? ""}|${case_id ?? ""}|${limit}|${detail ?? 0}`;
  const keyRef = useRef(key);

  const apply = useCallback((next: Event[]) => {
    eventsRef.current = next;
    setFeed({ key: keyRef.current, events: next });
  }, []);

  // Initial page (and whenever the filter changes).
  useEffect(() => {
    keyRef.current = key;
    eventsRef.current = undefined;
    let alive = true;
    api<{ events: Event[] }>(`/events${qs({ agent, case_id, detail, limit })}`).then(
      (r) => {
        if (!alive) return;
        setError(undefined);
        setHasMore(r.events.length >= limit);
        apply(r.events);
      },
      (e: ApiError) => alive && setError(e),
    );
    return () => {
      alive = false;
    };
  }, [key, agent, case_id, detail, limit, apply]);

  const poll = useCallback(() => {
    const current = eventsRef.current;
    if (!current) return;
    const requestKey = keyRef.current;
    const after = current.length ? current[0].id : undefined;
    api<{ events: Event[] }>(`/events${qs({ agent, case_id, detail, after, limit: 200 })}`).then(
      (r) => {
        if (keyRef.current !== requestKey || !eventsRef.current) return;
        setError(undefined);
        if (!r.events.length) return;
        const seen = new Set(eventsRef.current.map((e) => e.id));
        apply([...r.events.filter((e) => !seen.has(e.id)), ...eventsRef.current]);
      },
      (e: ApiError) => setError(e),
    );
  }, [agent, case_id, detail, apply]);
  useVisibleInterval(poll, POLL_MS);

  const loadOlder = useCallback(() => {
    const current = eventsRef.current;
    if (!current?.length) return;
    const requestKey = keyRef.current;
    setLoadingOlder(true);
    api<{ events: Event[] }>(`/events${qs({ agent, case_id, detail, before: current[current.length - 1].id, limit })}`)
      .then(
        (r) => {
          if (keyRef.current !== requestKey || !eventsRef.current) return;
          setHasMore(r.events.length >= limit);
          apply([...eventsRef.current, ...r.events]);
        },
        (e: ApiError) => setError(e),
      )
      .finally(() => setLoadingOlder(false));
  }, [agent, case_id, detail, limit, apply]);

  const retry = useCallback(() => {
    setError(undefined);
    if (eventsRef.current) poll();
    else
      api<{ events: Event[] }>(`/events${qs({ agent, case_id, detail, limit })}`).then(
        (r) => apply(r.events),
        (e: ApiError) => setError(e),
      );
  }, [agent, case_id, detail, limit, apply, poll]);

  return { events: feed?.key === key ? feed.events : undefined, error, hasMore, loadOlder, loadingOlder, retry };
}
