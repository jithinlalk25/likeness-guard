"use client";

import { useState } from "react";
import Link from "next/link";
import { Activity, ChevronDown, ChevronRight, Hourglass, PauseCircle, Sparkles } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { CategoryBadge } from "@/components/badges";
import { DeadlineClock } from "@/components/deadline-clock";
import { EventList, useEventFeed } from "@/components/event-feed";
import { useOverview } from "@/components/overview-context";
import { AddUrlDialog, EngineSwitch, ScanNowButton } from "@/components/overview-controls";
import { OverviewPipeline } from "@/components/overview-pipeline";
import { PageHeader } from "@/components/page-header";
import { KindLegend } from "@/components/pipeline-strip";
import { SourcesTable } from "@/components/sources-table";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { fmtDuration, fmtUsd, shortId } from "@/lib/format";
import type { Overview, Route, SourceStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

const fmtInt = (n: number) => n.toLocaleString("en-US");

function Stat({ label, value, sub, href }: { label: string; value: number | string; sub?: React.ReactNode; href?: string }) {
  const body = (
    <Card size="sm" className={cn("h-full transition-colors", href && "hover:bg-muted/40")}>
      <CardContent>
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="mt-1 text-2xl font-semibold tabular-nums">{typeof value === "number" ? fmtInt(value) : value}</p>
        {sub && <p className="mt-0.5 text-xs text-muted-foreground">{sub}</p>}
      </CardContent>
    </Card>
  );
  return href ? <Link href={href}>{body}</Link> : body;
}

/** The Gatekeeper's four routes, in the order they read best: what code settled, then what it didn't. */
const DECIDED: { route: Route; label: string; color: string }[] = [
  { route: "auto", label: "Acted on by code", color: "bg-success" },
  { route: "ignore", label: "Left alone by code", color: "bg-muted-foreground/40" },
  { route: "minor_stop", label: "Hard safety stop", color: "bg-warning" },
  { route: "review", label: "To the exception queue", color: "bg-primary" },
];

/** "80% settled outright by code". Safety stops never count as settled. */
function decidedHeadline(r: Record<Route, number>, total: number): string {
  const settled = Math.round((100 * (r.auto + r.ignore)) / total);
  return `${settled}% settled outright by code`;
}

function WhoDecided({ routes, total }: { routes: Record<Route, number>; total: number }) {
  if (!total) return <p className="text-sm text-muted-foreground">No item has reached the Gatekeeper yet.</p>;
  const pct = (n: number) => (100 * n) / total;
  return (
    <div className="space-y-3">
      <p className="text-lg font-semibold tracking-tight">{decidedHeadline(routes, total)}</p>
      <div
        className="flex h-3 gap-px overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={DECIDED.map((d) => `${d.label} ${pct(routes[d.route]).toFixed(1)}%`).join(", ")}
      >
        {DECIDED.map((d) =>
          routes[d.route] > 0 ? <div key={d.route} className={d.color} style={{ width: `${pct(routes[d.route])}%`, minWidth: 3 }} /> : null,
        )}
      </div>
      <ul className="grid gap-x-6 gap-y-1.5 text-sm sm:grid-cols-2">
        {DECIDED.map((d) => (
          <li key={d.route} className="flex items-center gap-2">
            <span className={cn("inline-block size-2 shrink-0 rounded-full", d.color)} aria-hidden />
            <span className="flex-1">{d.label}</span>
            <span className="font-mono tabular-nums">{fmtInt(routes[d.route])}</span>
            <span className="w-12 text-right font-mono text-muted-foreground tabular-nums">{pct(routes[d.route]).toFixed(1)}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Folded by default: the quotas matter to the operator, not to the first look at the page. */
function SearchBudgets({ sources }: { sources: SourceStatus[] }) {
  const [open, setOpen] = useState(false);
  const on = sources.filter((s) => s.enabled !== false).length;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Search budgets</CardTitle>
        <CardDescription>Free quotas. The Scout stops before a reserve is touched.</CardDescription>
        <CardAction>
          <Button variant="ghost" size="sm" onClick={() => setOpen((v) => !v)} aria-expanded={open} aria-controls="search-budgets">
            {on} {on === 1 ? "source" : "sources"} on · {open ? "Hide" : "Show"}
            <ChevronDown className={cn("transition-transform", open && "rotate-180")} />
          </Button>
        </CardAction>
      </CardHeader>
      {open && (
        <CardContent id="search-budgets">
          <SourcesTable sources={sources} />
        </CardContent>
      )}
    </Card>
  );
}

/** Staged notices listed on the Overview; the rest are on the Cases page. */
const CLOCKS_SHOWN = 5;

function OverviewBody({ o }: { o: Overview }) {
  const c = o.counts;
  const claudePct = o.claude.cap_usd ? Math.min(100, (o.claude.spend_today_usd / o.claude.cap_usd) * 100) : 0;
  // Older API versions lack the fields below; the page falls back to what they do send.
  const routes = o.gate_routes;
  const gated = routes ? DECIDED.reduce((n, d) => n + routes[d.route], 0) : 0;
  const tts = o.time_to_staged;
  const median = tts ? tts.median_s : o.median_time_to_staged_s;

  return (
    <div className="space-y-6">
      {o.status.engine_paused && (
        <Alert>
          <PauseCircle />
          <AlertTitle>The engine is paused</AlertTitle>
          <AlertDescription>No searches or checks run until it is switched on. Existing cases and clocks are kept.</AlertDescription>
        </Alert>
      )}
      {o.status.ai_paused_today && (
        <Alert>
          <Sparkles />
          <AlertTitle>AI budget paused for today</AlertTitle>
          <AlertDescription>
            Today&apos;s Claude cap is reached. Items wait in the Analyst step and continue tomorrow (IST). Plain-code agents keep running.
          </AlertDescription>
        </Alert>
      )}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
        <Stat label="Found today" value={c.found_today} sub={`${fmtInt(c.found_week)} this week · ${fmtInt(c.total_items)} total`} href="/items/" />
        <Stat
          label="In the pipeline"
          value={c.in_pipeline}
          sub={o.status.worker_ok === false ? "waiting for image check" : "being checked now"}
          href="/items/"
        />
        {routes ? (
          <Stat label="Settled by code" value={routes.auto + routes.ignore} sub={`${fmtInt(routes.auto)} acted on · ${fmtInt(routes.ignore)} left alone`} />
        ) : (
          <Stat label="Handled automatically" value={c.auto} sub={`${fmtInt(c.ignored)} ignored`} />
        )}
        {c.review_harm !== undefined ? (
          <Stat label="Exceptions: likely harm" value={c.review_harm} sub={`+ ${fmtInt(c.review_low ?? 0)} low signal`} href="/review/" />
        ) : (
          <Stat label="Exception queue" value={c.review_open} sub="Investigator on hand" href="/review/" />
        )}
        <Stat label="Staged cases" value={c.staged_cases} sub="notices ready to file" href="/cases/" />
        <Stat
          label="Still online"
          value={c.live_items}
          sub={`${c.down_items ? `${fmtInt(c.down_items)} taken down · ` : ""}filing off: no mandate`}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Agent pipeline</CardTitle>
          <CardDescription>What waits at each step right now. Code decides; Claude only judges and drafts.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <OverviewPipeline o={o} />
          <div className="border-t pt-3">
            <KindLegend />
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
        <Card className="md:col-span-2">
          <CardHeader>
            <CardTitle>Who decided</CardTitle>
            <CardDescription>
              {routes
                ? `All ${fmtInt(gated)} items that reached the Gatekeeper, by the route its rules chose. A later exception decision doesn't change it.`
                : "By the route the Gatekeeper's rules chose."}
            </CardDescription>
          </CardHeader>
          <CardContent>
            {routes ? <WhoDecided routes={routes} total={gated} /> : <p className="text-sm text-muted-foreground">Shown once the API is updated.</p>}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Detection to checked notice</CardTitle>
            <CardDescription>
              {tts ? `Median over ${tts.cases} ${tts.cases === 1 ? "case" : "cases"} that went straight through.` : "Median time."}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-1">
            <p className="font-mono text-2xl font-semibold tabular-nums">{median === null ? "—" : fmtDuration(median)}</p>
            <p className="text-xs text-muted-foreground">
              {median === null ? "No notices staged yet." : "detection → checked notice · the platform's 2-h clock starts on complaint"}
            </p>
            {tts && tts.backlog_cases > 0 && (
              <p className="text-xs text-muted-foreground">
                Not counted: {tts.backlog_cases} {tts.backlog_cases === 1 ? "case" : "cases"} detected while the image worker was down.
              </p>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Claude spend today</CardTitle>
            <CardDescription>{o.claude.calls_today} calls · daily cap {fmtUsd(o.claude.cap_usd)}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-2">
            <p className="font-mono text-2xl font-semibold tabular-nums">{fmtUsd(o.claude.spend_today_usd, o.claude.spend_today_usd < 1 ? 3 : 2)}</p>
            <div className="h-1.5 overflow-hidden rounded bg-muted">
              <div className={cn("h-full", claudePct >= 100 ? "bg-warning" : "bg-ai")} style={{ width: `${claudePct}%` }} />
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle>Staged notices</CardTitle>
            <CardDescription>
              Ready to file. Filing is switched off until there is a signed mandate; the legal window starts at filing.
            </CardDescription>
            {o.clocks.length > CLOCKS_SHOWN && (
              <CardAction>
                <Button variant="ghost" size="sm" asChild>
                  <Link href="/cases/">
                    All staged cases <ChevronRight />
                  </Link>
                </Button>
              </CardAction>
            )}
          </CardHeader>
          <CardContent>
            {o.clocks.length === 0 ? (
              <EmptyState icon={Hourglass} title="No notices staged yet">
                Each staged notice carries its legal window: 2 hours for intimate or morphed images under the IT Rules 2026, 48 hours
                under the TAKE IT DOWN Act, 7 days for grievances.
              </EmptyState>
            ) : (
              <ul className="divide-y">
                {o.clocks.slice(0, CLOCKS_SHOWN).map((k) => (
                  <li key={k.draft_id} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3">
                    <DeadlineClock route={k.route} dueHours={k.due_hours} stagedAfterS={k.time_to_staged_s} className="min-w-64 flex-1" />
                    <div className="flex items-center gap-2">
                      <CategoryBadge category={k.category} />
                      <Button variant="outline" size="sm" asChild>
                        <Link href={`/case/?id=${k.case_id}`}>
                          Case {shortId(k.case_id)} <ChevronRight />
                        </Link>
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <RecentActivity />
      </div>

      <SearchBudgets sources={o.sources} />
    </div>
  );
}

function RecentActivity() {
  const feed = useEventFeed({ limit: 7 });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent activity</CardTitle>
        <CardDescription>What the agents did last.</CardDescription>
        <CardAction>
          <Button variant="ghost" size="sm" asChild>
            <Link href="/activity/">
              All activity <ChevronRight />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent>
        {feed.events ? (
          feed.events.length ? (
            <EventList events={feed.events.slice(0, 7)} />
          ) : (
            <EmptyState icon={Activity} title="No activity yet">
              Agent steps appear here as soon as the engine runs.
            </EmptyState>
          )
        ) : feed.error ? (
          <ErrorState error={feed.error} onRetry={feed.retry} />
        ) : (
          <LoadingRows rows={5} />
        )}
      </CardContent>
    </Card>
  );
}

export default function OverviewPage() {
  const overview = useOverview();
  const o = overview.data;
  return (
    <>
      <PageHeader
        title="Overview"
        description="Agents search the open web for impersonation, scam ads and morphed or intimate images of Subject A, verify each find and stage the notice. Filing is the one step switched off: it needs a signed mandate, so the app never sends."
        actions={
          o && (
            <>
              <EngineSwitch paused={o.status.engine_paused} onChange={overview.reload} />
              <AddUrlDialog onAdded={overview.reload} />
              <ScanNowButton availableAt={o.scan_now.available_at} paused={o.status.engine_paused} onDone={overview.reload} />
            </>
          )
        }
      />
      {o ? (
        <OverviewBody o={o} />
      ) : overview.error ? (
        <ErrorState error={overview.error} onRetry={overview.reload} />
      ) : (
        <LoadingRows rows={6} />
      )}
    </>
  );
}
