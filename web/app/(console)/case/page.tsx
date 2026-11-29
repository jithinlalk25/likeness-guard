"use client";

import { Fragment, Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ChevronDown, CircleCheck, CircleX, FileText, Fingerprint, History, Inbox, Search, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CaseStageBadge, CategoryBadge, ItemStageBadge, LiveBadge, Pill, RouteBadge } from "@/components/badges";
import { DeadlineClock } from "@/components/deadline-clock";
import { EventList } from "@/components/event-feed";
import { ItemFacts, ItemText } from "@/components/item-detail";
import { AgentBlock, AnalystVerdictView, ItemScores, MinorStopNotice, RulesView } from "@/components/item-parts";
import { PageHeader } from "@/components/page-header";
import { SafeLink } from "@/components/safe-link";
import { SendPreviewButton } from "@/components/send-preview";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import {
  DECISION_LABEL, evidenceKindLabel, fmtAgo, fmtDateTime, fmtDuration, humanize, legalRouteLabel, platformLabel, shortId,
  variantLabel,
} from "@/lib/format";
import { POLL_MS, useApi, useNow } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import type { CaseDetail, Draft, Event, Evidence, ItemDetail } from "@/lib/types";

function DraftCard({ draft, items, onPreviewed }: { draft: Draft; items: ItemDetail[]; onPreviewed: () => void }) {
  const check = draft.check_report;
  const needsContact = check?.needs_contact === true;
  return (
    <div className={cn("space-y-3 rounded-lg border p-4", needsContact && "border-warning/40")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="font-medium">{legalRouteLabel(draft.route)}</p>
          <p className="text-xs text-muted-foreground">
            {variantLabel(draft.variant)}
            {draft.platform && ` · ${platformLabel(draft.platform)}`}
            {draft.staged_at && ` · staged ${fmtDateTime(draft.staged_at)}`}
          </p>
          {needsContact && (
            <Pill tone="warn" className="mt-1.5 h-auto py-0.5 whitespace-normal">
              <Search /> Needs a contact: find the platform&apos;s form or address
            </Pill>
          )}
        </div>
        <div className="flex items-center gap-2">
          {draft.previewed_at && <span className="text-xs text-muted-foreground">Previewed {fmtDateTime(draft.previewed_at)}</span>}
          <SendPreviewButton draft={draft} items={items} onPreviewed={onPreviewed} />
        </div>
      </div>
      {needsContact ? (
        <p className="text-sm text-muted-foreground">No clock yet: no filing contact is known for this notice.</p>
      ) : (
        <DeadlineClock route={draft.route} dueHours={draft.due_hours} />
      )}
      <AgentBlock agent="checker" title="Checker" className="p-2.5">
        {!check ? (
          <p className="text-sm text-muted-foreground">Not checked yet.</p>
        ) : check.ok ? (
          <p className="flex items-center gap-1.5 text-sm">
            <CircleCheck className="size-4 text-success" aria-hidden /> Every link, date, hash and platform name matches the evidence.
          </p>
        ) : (
          <ul className="space-y-1 text-sm">
            {(check.failures ?? []).map((f, i) => (
              <li key={i} className="flex gap-1.5">
                {needsContact && /no recipient known/i.test(f) ? (
                  <Search className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
                ) : (
                  <CircleX className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
                )}{" "}
                {f}
              </li>
            ))}
          </ul>
        )}
        {check?.warnings && check.warnings.length > 0 && (
          <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
            {check.warnings.map((w, i) => (
              <li key={i} className="flex gap-1.5">
                <TriangleAlert className="mt-px size-3.5 shrink-0 text-warning" aria-hidden /> {w}
              </li>
            ))}
          </ul>
        )}
      </AgentBlock>
      {draft.rendered_text && (
        <details>
          <summary className="cursor-pointer text-sm font-medium">Draft text (written by Counsel from a fixed template)</summary>
          <pre className="mt-2 max-h-80 overflow-y-auto rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
            {draft.rendered_text}
          </pre>
        </details>
      )}
    </div>
  );
}

function CopyCard({ item, index }: { item: ItemDetail; index: number }) {
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span className="font-mono">Copy {index + 1}</span>
        <ItemStageBadge stage={item.stage} />
        <RouteBadge route={item.route} />
        <span className="ml-auto">first seen {fmtDateTime(item.first_seen_at)}</span>
      </div>
      <SafeLink url={item.url} domain={item.domain} itemId={item.route === "minor_stop" ? undefined : item.id} hidden={item.content_hidden} />
      {item.route === "minor_stop" && <MinorStopNotice />}
      <ItemScores item={item} />
      <ItemText item={item} />
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        <AnalystVerdictView verdict={item.llm_verdict} />
        <RulesView item={item} />
      </div>
      <details>
        <summary className="cursor-pointer text-sm text-muted-foreground">Hashes and details</summary>
        <div className="mt-2">
          <ItemFacts item={item} />
        </div>
      </details>
    </div>
  );
}

/** The first two copies in full; the rest behind "Show N more copies". */
function CopyList({ items }: { items: ItemDetail[] }) {
  const [all, setAll] = useState(false);
  const shown = all ? items : items.slice(0, 2);
  const more = items.length - shown.length;
  return (
    <>
      {shown.map((it, i) => (
        <CopyCard key={it.id} item={it} index={i} />
      ))}
      {more > 0 && (
        <Button variant="outline" size="sm" className="w-full" onClick={() => setAll(true)}>
          <ChevronDown /> Show {more} more {more === 1 ? "copy" : "copies"}
        </Button>
      )}
    </>
  );
}

function EvidenceTable({ evidence, items }: { evidence: Evidence[]; items: ItemDetail[] }) {
  const [shown, setShown] = useState<string | null>(null);
  const hidden = new Set(items.filter((i) => i.content_hidden).map((i) => i.id));
  const index = new Map(items.map((i, n) => [i.id, n + 1]));
  const manifest = evidence.find((e) => e.kind === "manifest");
  const rest = evidence.filter((e) => e.kind !== "manifest");
  return (
    <div className="space-y-3">
      {manifest ? (
        <div className="rounded-lg border border-primary/30 bg-primary/5 p-3">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <Fingerprint className="size-4 text-primary" aria-hidden /> Evidence manifest
          </p>
          <p className="mt-1 font-mono text-xs break-all">{manifest.sha256}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            SHA-256 over every record below, timestamped by the database at {fmtDateTime(manifest.captured_at)}.
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">The Clerk hasn&apos;t sealed a manifest for this case yet.</p>
      )}
      {rest.length > 0 && (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Record</TableHead>
              <TableHead>Copy</TableHead>
              <TableHead className="hidden sm:table-cell">SHA-256</TableHead>
              <TableHead className="hidden sm:table-cell">Captured</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rest.map((e) => {
              const isHidden = e.kind === "page_text" && !!e.item_id && hidden.has(e.item_id);
              return (
                <Fragment key={e.id}>
                  <TableRow>
                    <TableCell>{evidenceKindLabel(e.kind)}</TableCell>
                    <TableCell className="font-mono text-xs">{e.item_id ? `#${index.get(e.item_id) ?? shortId(e.item_id)}` : "case"}</TableCell>
                    <TableCell className="hidden max-w-48 truncate font-mono text-xs sm:table-cell" title={e.sha256 ?? ""}>
                      {e.sha256 ?? "—"}
                    </TableCell>
                    <TableCell className="hidden text-xs text-muted-foreground sm:table-cell">{fmtDateTime(e.captured_at)}</TableCell>
                    <TableCell className="text-right">
                      {isHidden ? (
                        <span className="text-xs text-muted-foreground">Text hidden (adult content)</span>
                      ) : (
                        <Button variant="ghost" size="xs" onClick={() => setShown(shown === e.id ? null : e.id)}>
                          {shown === e.id ? "Hide" : "Show"}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                  {shown === e.id && !isHidden && (
                    <TableRow>
                      <TableCell colSpan={5} className="whitespace-normal">
                        <pre className="max-h-64 overflow-auto rounded bg-muted/40 p-2 font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">
                          {JSON.stringify(e.data, null, 2)}
                        </pre>
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}

/** Pipeline agents whose steps are redone when a copy is re-analysed or the case is rebuilt. */
const REDONE_AGENTS = new Set(["sifter", "verifier", "analyst", "gatekeeper", "clusterer", "clerk", "counsel", "checker"]);
/** Notes that explain why a step was redone; they stay with the run they started. */
const NOTE_ACTIONS = new Set(["reanalysis_queued"]);
/** One pass of an agent writes its events within seconds, so steps further apart belong to different runs. */
const SAME_PASS_MS = 60_000;

/**
 * Splits a case timeline (newest first) into the latest run and earlier runs. A pipeline step is from
 * an earlier run when the same agent acted again later on the same copy (or on the case). People's
 * actions, the Watcher and notes always stay in the latest run.
 */
function splitRuns(events: Event[]): { latest: Event[]; earlier: Event[]; runs: number } {
  const keyOf = (e: Event) => (REDONE_AGENTS.has(e.agent) && !NOTE_ACTIONS.has(e.action) ? `${e.agent}|${e.item_id ?? "case"}` : null);
  const lastAt = new Map<string, number>();
  for (const e of events) {
    const k = keyOf(e);
    if (k) lastAt.set(k, Math.max(lastAt.get(k) ?? 0, Date.parse(e.at) || 0));
  }
  const latest: Event[] = [];
  const earlier: Event[] = [];
  const redoneCount = new Map<string, number>();
  for (const e of events) {
    const k = keyOf(e);
    const redone = k !== null && (lastAt.get(k) ?? 0) - (Date.parse(e.at) || 0) > SAME_PASS_MS;
    if (redone) redoneCount.set(k, (redoneCount.get(k) ?? 0) + 1);
    (redone ? earlier : latest).push(e);
  }
  // The step redone most often tells how many earlier runs there were.
  return { latest, earlier, runs: Math.max(0, ...redoneCount.values()) };
}

function CaseTimeline({ events }: { events: Event[] }) {
  if (!events.length) return <p className="text-sm text-muted-foreground">No events yet.</p>;
  const { latest, earlier, runs } = splitRuns(events);
  const steps = `${earlier.length} ${earlier.length === 1 ? "step" : "steps"}`;
  return (
    <>
      <EventList events={latest} showLinks={false} />
      {earlier.length > 0 && (
        <details className="border-t pt-2.5 text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            {runs > 1 ? `${runs} earlier runs` : "Earlier run"} ({steps}, redone later)
          </summary>
          <EventList events={earlier} showLinks={false} className="mt-1 opacity-70" />
        </details>
      )}
    </>
  );
}

function CaseView({ id }: { id: string }) {
  const state = useApi<CaseDetail>(`/case?id=${encodeURIComponent(id)}`, { poll: POLL_MS * 2 });
  const now = useNow(30_000);

  if (!state.data) {
    return state.error ? <ErrorState error={state.error} onRetry={state.reload} /> : <LoadingRows rows={8} />;
  }
  const { case: c, items = [], evidence = [], drafts = [], events = [], review_tasks = [] } = state.data;
  if (!c) {
    return (
      <EmptyState icon={FileText} title="Case not found">
        Pick a case from the <Link href="/cases/" className="underline">case list</Link>.
      </EmptyState>
    );
  }
  const domains = c.domains ?? [];
  const platforms = c.platforms ?? [];
  const current = drafts.filter((d) => !d.superseded);
  const superseded = drafts.filter((d) => d.superseded);
  const openTasks = review_tasks.filter((t) => !t.decision);

  return (
    <>
      <PageHeader
        title={
          <span className="flex flex-wrap items-center gap-2">
            Case <span className="font-mono">{shortId(c.id)}</span>
            <CategoryBadge category={c.category} />
            <CaseStageBadge stage={c.stage} />
            {c.confirmed ? <Pill tone="good">Confirmed</Pill> : <Pill tone="warn">Unconfirmed</Pill>}
            {c.reopen_count > 0 && <Pill tone="bad">Reopened {c.reopen_count}×</Pill>}
          </span>
        }
        description={
          <>
            {c.item_count} {c.item_count === 1 ? "copy" : "copies"} on {domains.join(", ") || "unknown sites"}
            {platforms.length > 0 && ` · ${platforms.map(platformLabel).join(", ")}`} · detected {fmtAgo(c.first_detected_at, now)}
          </>
        }
      />

      {openTasks.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm">
          <Inbox className="size-4 text-warning" aria-hidden />
          {openTasks.length} open review {openTasks.length === 1 ? "task" : "tasks"} for this case.
          <Button variant="outline" size="sm" className="ml-auto" asChild>
            <Link href="/review/">Open exception queue</Link>
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle>Notices</CardTitle>
              <CardDescription>One per legal route. Counsel fills facts into fixed legal wording; the Checker verifies them.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {current.length ? (
                current.map((d) => <DraftCard key={d.id} draft={d} items={items} onPreviewed={state.reload} />)
              ) : (
                <EmptyState icon={FileText} title="No notices drafted yet">
                  {c.confirmed
                    ? "Counsel drafts notices once the Clerk has finished the evidence pack."
                    : "Notices are drafted once this case clears the exception queue."}
                </EmptyState>
              )}
              {superseded.length > 0 && (
                <details className="text-sm">
                  <summary className="cursor-pointer text-muted-foreground">
                    {superseded.length} earlier {superseded.length === 1 ? "draft" : "drafts"}, replaced when the case was rebuilt
                  </summary>
                  <div className="mt-2 space-y-2 opacity-70">
                    {superseded.map((d) => (
                      <p key={d.id} className="text-xs">
                        {legalRouteLabel(d.route)} · {variantLabel(d.variant)}
                        {d.staged_at && ` · staged ${fmtDateTime(d.staged_at)}`}
                        {d.previewed_at && " · previewed"}
                      </p>
                    ))}
                  </div>
                </details>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Copies</CardTitle>
              <CardDescription>Each copy with its scores, the Analyst&apos;s reasons and the rules that fired.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {items.length ? (
                <CopyList items={items} />
              ) : (
                <p className="text-sm text-muted-foreground">No copies left in this case.</p>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Evidence pack</CardTitle>
              <CardDescription>Built by the Clerk: response headers, page text, domain records and hashes. No images.</CardDescription>
            </CardHeader>
            <CardContent>
              <EvidenceTable evidence={evidence} items={items} />
            </CardContent>
          </Card>
        </div>

        <div className="min-w-0 space-y-4">
          <Card>
            <CardHeader>
              <CardTitle>Legal window</CardTitle>
            </CardHeader>
            <CardContent>
              {c.clock ? (
                <DeadlineClock route={c.clock.route} dueHours={c.clock.due_hours} stagedAfterS={c.time_to_staged_s} />
              ) : (
                <p className="text-sm text-muted-foreground">Shown once a notice is staged.</p>
              )}
              <dl className="mt-3 grid grid-cols-[7rem_1fr] gap-y-1 text-sm">
                <dt className="text-muted-foreground">Detected</dt>
                <dd>{fmtDateTime(c.first_detected_at)}</dd>
                <dt className="text-muted-foreground">Staged</dt>
                <dd>{fmtDateTime(c.staged_at)}</dd>
                <dt className="text-muted-foreground">Took</dt>
                <dd className="font-mono">{fmtDuration(c.time_to_staged_s)}</dd>
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Still online?</CardTitle>
              <CardDescription>The Watcher re-checks every 6 hours.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              <p className="text-sm">
                <span className="font-mono font-semibold text-destructive">{c.live_count}</span> up ·{" "}
                <span className="font-mono font-semibold text-success">{c.down_count}</span> down
              </p>
              <ul className="space-y-1.5">
                {items.map((it, i) => (
                  <li key={it.id} className="flex items-center gap-2 text-xs">
                    <span className="font-mono text-muted-foreground">#{i + 1}</span>
                    <span className="min-w-0 flex-1 truncate">{it.domain}</span>
                    <LiveBadge state={it.live_state} />
                    <span className="text-muted-foreground">{it.last_checked_at ? fmtAgo(it.last_checked_at, now) : ""}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          {review_tasks.length > 0 && (
            <Card>
              <CardHeader>
                <CardTitle>Reviews</CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="space-y-2 text-sm">
                  {review_tasks.map((t) => (
                    <li key={t.id}>
                      <div className="flex items-center gap-2">
                        {t.decision ? <Pill tone="good">{DECISION_LABEL[t.decision] ?? humanize(t.decision)}</Pill> : <Pill tone="warn">Open</Pill>}
                        <span className="text-xs text-muted-foreground">{fmtAgo(t.decided_at ?? t.created_at, now)}</span>
                      </div>
                      <p className="mt-0.5 text-xs text-muted-foreground">{(t.reasons_text ?? []).join(" · ")}</p>
                      {t.comment && <p className="mt-0.5 text-xs">“{t.comment}”</p>}
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          )}

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-1.5">
                <History className="size-4" aria-hidden /> Timeline
              </CardTitle>
              <CardDescription>What each agent did for this case.</CardDescription>
            </CardHeader>
            <CardContent>
              <CaseTimeline events={events} />
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}

function CaseRoute() {
  const id = useSearchParams().get("id");
  return (
    <>
      <Button variant="ghost" size="sm" className="mb-2 -ml-2 text-muted-foreground" asChild>
        <Link href="/cases/">
          <ArrowLeft /> Cases
        </Link>
      </Button>
      {id ? (
        <CaseView id={id} />
      ) : (
        <EmptyState icon={FileText} title="No case selected">
          Pick a case from the <Link href="/cases/" className="underline">case list</Link>.
        </EmptyState>
      )}
    </>
  );
}

export default function CasePage() {
  return (
    <Suspense fallback={<LoadingRows rows={8} />}>
      <CaseRoute />
    </Suspense>
  );
}
