"use client";

import { useState } from "react";
import { ChevronDown } from "lucide-react";
import { Pill } from "@/components/badges";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { api, ApiError } from "@/lib/api";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { SOURCE_LABEL, fmtAgo } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import type { SourceStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

function every(min: number) {
  return min % 60 === 0 ? `every ${min / 60} h` : `every ${min} min`;
}

const isOn = (s: SourceStatus) => s.enabled !== false;

type Toggle = (s: SourceStatus, enabled: boolean) => void;

function SourceRow({ s, now, onToggle, busy }: { s: SourceStatus; now: number; onToggle?: Toggle; busy?: boolean }) {
  const pct = s.daily_cap ? Math.min(100, (s.used_today / s.daily_cap) * 100) : 0;
  const on = isOn(s);
  return (
    <TableRow className={cn(!on && "text-muted-foreground")}>
      {onToggle && (
        <TableCell className="w-10">
          <Switch
            size="sm"
            checked={on}
            disabled={busy}
            onCheckedChange={(v) => onToggle(s, v)}
            aria-label={`${SOURCE_LABEL[s.source] ?? s.source} on or off`}
          />
        </TableCell>
      )}
      <TableCell>
        <div className={cn("font-medium", !on && "font-normal")}>{SOURCE_LABEL[s.source] ?? s.source}</div>
        {!on ? null : s.last_error === "budget" ? (
          <div className="text-xs text-muted-foreground">Daily cap reached</div>
        ) : (
          s.last_error && (
            <div className="max-w-56 truncate text-xs text-destructive" title={s.last_error}>
              {s.last_error}
            </div>
          )
        )}
      </TableCell>
      <TableCell className="text-muted-foreground">{every(s.every_minutes)}</TableCell>
      <TableCell className="text-muted-foreground">{on ? fmtAgo(s.last_run_at, now) : <Pill>Off</Pill>}</TableCell>
      <TableCell className="text-right">
        <div className="font-mono tabular-nums">
          {s.used_today}/{s.daily_cap}
        </div>
        {on && (
          <div className="mt-1 ml-auto h-1 w-16 overflow-hidden rounded bg-muted">
            <div className={cn("h-full", pct >= 100 ? "bg-warning" : "bg-primary")} style={{ width: `${pct}%` }} />
          </div>
        )}
      </TableCell>
      <TableCell className="text-right font-mono tabular-nums">
        {s.left_total === null ? <span className="text-muted-foreground">no limit</span> : s.left_total}
      </TableCell>
    </TableRow>
  );
}

/**
 * Search budgets per source: free quotas, so each one has a daily cap and some have a lifetime cap.
 * Sources that are switched on come first; the ones still waiting for a key or wiring are folded under "Waiting".
 */
export function SourcesTable({ sources, onChanged }: { sources: SourceStatus[]; onChanged?: () => void }) {
  const now = useNow(30_000);
  const [showOff, setShowOff] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmOn, setConfirmOn] = useState<SourceStatus | null>(null);

  // With `onChanged`, each row gets an on/off switch (`POST /api/sources/toggle`). Turning one on asks first,
  // because it starts spending that source's quota.
  function send(s: SourceStatus, enabled: boolean) {
    setBusy(s.source);
    setError(null);
    api("/sources/toggle", { source: s.source, enabled })
      .then(onChanged, (e: ApiError) => setError(`${SOURCE_LABEL[s.source] ?? s.source}: ${e.message}`))
      .finally(() => setBusy(null));
  }
  const onToggle: Toggle | undefined = onChanged ? (s, v) => (v ? setConfirmOn(s) : send(s, false)) : undefined;
  if (!sources.length) return <p className="text-sm text-muted-foreground">No sources configured yet.</p>;
  const label = (s: SourceStatus) => SOURCE_LABEL[s.source] ?? s.source;
  const on = sources.filter(isOn).sort((a, b) => label(a).localeCompare(label(b)));
  const off = sources.filter((s) => !isOn(s)).sort((a, b) => label(a).localeCompare(label(b)));
  const cols = onToggle ? 6 : 5;
  return (
    <>
      {error && <p className="mb-2 text-sm text-destructive">{error}</p>}
      <Table>
        <TableHeader>
          <TableRow>
            {onToggle && <TableHead className="w-10">On</TableHead>}
            <TableHead>Source</TableHead>
            <TableHead>Cadence</TableHead>
            <TableHead>Last run</TableHead>
            <TableHead className="text-right">Today</TableHead>
            <TableHead className="text-right">Credits left</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {on.map((s) => (
            <SourceRow key={s.source} s={s} now={now} onToggle={onToggle} busy={busy === s.source} />
          ))}
          {off.length > 0 && (
            <TableRow className="hover:bg-transparent">
              <TableCell colSpan={cols} className="py-1.5">
                <Button
                  variant="ghost"
                  size="xs"
                  className="-ml-1.5 text-muted-foreground"
                  onClick={() => setShowOff((v) => !v)}
                  aria-expanded={showOff}
                >
                  <ChevronDown className={cn("transition-transform", showOff && "rotate-180")} />
                  Waiting: {off.length} {off.length === 1 ? "source is" : "sources are"} off (no key or not wired yet)
                </Button>
              </TableCell>
            </TableRow>
          )}
          {showOff && off.map((s) => <SourceRow key={s.source} s={s} now={now} onToggle={onToggle} busy={busy === s.source} />)}
        </TableBody>
      </Table>
      <AlertDialog open={!!confirmOn} onOpenChange={(o) => !o && setConfirmOn(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn on {confirmOn ? (SOURCE_LABEL[confirmOn.source] ?? confirmOn.source) : ""}?</AlertDialogTitle>
            <AlertDialogDescription>
              The Scout will start searching it on its schedule and spend its quota (up to {confirmOn?.daily_cap} a day). If it
              still needs a key, its runs will show an error until the key is set.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => confirmOn && send(confirmOn, true)}>Turn on</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
