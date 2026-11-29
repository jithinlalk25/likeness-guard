"use client";

import { Hourglass, TimerOff, Zap } from "lucide-react";
import { useNow } from "@/lib/hooks";
import { LEGAL_ROUTE_LABEL, fmtDateTime, fmtDuration } from "@/lib/format";
import type { LegalRoute } from "@/lib/types";
import { cn } from "@/lib/utils";

interface ClockProps {
  route: LegalRoute;
  dueHours: number | null;
  /** Seconds from first detection to the staged notice, if known. */
  stagedAfterS?: number | null;
  className?: string;
}

/** A legal window in plain words: "2 hours", "48 hours", "7 days". */
export function fmtWindow(hours: number): string {
  if (hours >= 72 && hours % 24 === 0) return `${hours / 24} days`;
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
}

/** "Staged 3m after detection": how fast the agents built the notice. */
export function StagedAfter({ seconds, className }: { seconds: number | null | undefined; className?: string }) {
  if (seconds === null || seconds === undefined) return null;
  return (
    <p className={cn("flex items-center gap-1 text-xs", className)}>
      <Zap className="size-3.5 text-success" aria-hidden />
      Staged{" "}
      <span className="font-mono font-medium text-foreground tabular-nums">{seconds < 60 ? "under 1m" : fmtDuration(seconds)}</span> after
      detection
    </p>
  );
}

/**
 * The legal window a staged notice carries. Likeness Guard never sends, so the clock would only start
 * when the notice is filed: show the window and the due time if it were filed now, never "overdue".
 */
export function DeadlineClock({ route, dueHours, stagedAfterS, className }: ClockProps) {
  const now = useNow(30_000);
  if (route === "platform_form" || dueHours === null) {
    return (
      <div className={cn("flex items-start gap-2 text-sm text-muted-foreground", className)}>
        <TimerOff className="mt-0.5 size-4 shrink-0" aria-hidden />
        <div className="space-y-0.5">
          <p>No legal clock for a platform form.</p>
          <p className="text-xs">The Watcher re-checks the link every 6 hours.</p>
          <StagedAfter seconds={stagedAfterS} />
        </div>
      </div>
    );
  }
  const dueIfFiledNow = new Date(now + dueHours * 3600_000).toISOString();
  return (
    <div className={cn("flex items-start gap-2", className)}>
      <Hourglass className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
      <div className="min-w-0 space-y-0.5">
        <p className="leading-tight">
          <span className="text-lg font-semibold tabular-nums">{fmtWindow(dueHours)}</span>{" "}
          <span className="text-sm text-muted-foreground">· {LEGAL_ROUTE_LABEL[route]}</span>
        </p>
        <p className="text-xs text-muted-foreground">Platform must act within {fmtWindow(dueHours)} of filing.</p>
        <p className="text-xs text-muted-foreground">
          If filed now, due by <span className="font-medium text-foreground">{fmtDateTime(dueIfFiledNow)}</span>
        </p>
        <StagedAfter seconds={stagedAfterS} className="text-muted-foreground" />
      </div>
    </div>
  );
}

/** One-line version for tables: the window the platform gets once the notice is filed. */
export function ClockCell({ route, dueHours }: { route: LegalRoute; dueHours: number | null }) {
  if (route === "platform_form" || dueHours === null) return <span className="text-muted-foreground">No clock</span>;
  return (
    <span className="tabular-nums" title={`${LEGAL_ROUTE_LABEL[route]}: the platform must act within ${fmtWindow(dueHours)} of filing`}>
      {fmtWindow(dueHours)} <span className="text-muted-foreground">from filing</span>
    </span>
  );
}
