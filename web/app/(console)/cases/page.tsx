"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { FolderKanban } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsTrigger } from "@/components/ui/tabs";
import { ScrollTabs } from "@/components/scroll-tabs";
import { CaseStageBadge, CategoryBadge, Pill } from "@/components/badges";
import { ClockCell } from "@/components/deadline-clock";
import { PageHeader } from "@/components/page-header";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { fmtAgo, fmtDateTime, fmtDuration, shortId } from "@/lib/format";
import { POLL_MS, useApi, useNow } from "@/lib/hooks";
import type { CaseRow } from "@/lib/types";

const FILTERS = [
  ["staged", "Staged"],
  ["open", "Open"],
  ["review", "Needs review"],
  ["removed", "Removed"],
  ["closed", "Closed"],
  ["all", "All"],
] as const;

function CasesTable({ cases }: { cases: CaseRow[] }) {
  const router = useRouter();
  const now = useNow(30_000);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Case</TableHead>
          <TableHead className="text-right">Copies</TableHead>
          <TableHead>Where</TableHead>
          <TableHead>Stage</TableHead>
          <TableHead>Detected</TableHead>
          <TableHead className="text-right">To staged</TableHead>
          <TableHead>Online</TableHead>
          <TableHead>Legal window</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {cases.map((c) => {
          const href = `/case/?id=${c.id}`;
          return (
            <TableRow key={c.id} className="cursor-pointer" onClick={() => router.push(href)}>
              <TableCell>
                <Link href={href} className="flex flex-col gap-1" onClick={(e) => e.stopPropagation()}>
                  <CategoryBadge category={c.category} />
                  <span className="font-mono text-xs text-muted-foreground">
                    {shortId(c.id)}
                    {c.reopen_count > 0 && ` · reopened ${c.reopen_count}×`}
                  </span>
                </Link>
              </TableCell>
              <TableCell className="text-right font-mono tabular-nums">{c.item_count}</TableCell>
              <TableCell className="max-w-56">
                <p className="truncate" title={c.domains.join(", ")}>
                  {c.domains.slice(0, 3).join(", ") || "—"}
                  {c.domains.length > 3 && ` +${c.domains.length - 3}`}
                </p>
              </TableCell>
              <TableCell>
                <div className="flex flex-col items-start gap-1">
                  <CaseStageBadge stage={c.stage} />
                  {!c.confirmed && c.stage !== "closed" && <Pill tone="warn">Unconfirmed</Pill>}
                </div>
              </TableCell>
              <TableCell className="text-muted-foreground" title={fmtDateTime(c.first_detected_at)}>
                {fmtAgo(c.first_detected_at, now)}
              </TableCell>
              <TableCell className="text-right font-mono tabular-nums">{fmtDuration(c.time_to_staged_s)}</TableCell>
              <TableCell className="whitespace-nowrap">
                <span className={c.live_count ? "text-destructive" : "text-muted-foreground"}>{c.live_count} up</span>
                <span className="text-muted-foreground"> · </span>
                <span className={c.down_count ? "text-success" : "text-muted-foreground"}>{c.down_count} down</span>
              </TableCell>
              <TableCell className="whitespace-nowrap">
                {c.clock ? <ClockCell route={c.clock.route} dueHours={c.clock.due_hours} /> : <span className="text-muted-foreground">—</span>}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/** Narrow screens: one compact card per case instead of a wide table. */
function CasesList({ cases }: { cases: CaseRow[] }) {
  const now = useNow(30_000);
  return (
    <ul className="divide-y">
      {cases.map((c) => (
        <li key={c.id}>
          <Link href={`/case/?id=${c.id}`} className="block space-y-1.5 py-3">
            <div className="flex flex-wrap items-center gap-1.5">
              <CategoryBadge category={c.category} />
              <CaseStageBadge stage={c.stage} />
              {!c.confirmed && c.stage !== "closed" && <Pill tone="warn">Unconfirmed</Pill>}
            </div>
            <p className="truncate text-sm">
              <span className="font-mono tabular-nums">{c.item_count}</span> {c.item_count === 1 ? "copy" : "copies"} ·{" "}
              {c.domains.slice(0, 2).join(", ") || "—"}
              {c.domains.length > 2 && ` +${c.domains.length - 2}`}
            </p>
            <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
              <span>{fmtAgo(c.first_detected_at, now)}</span>
              <span>
                {c.live_count} up · {c.down_count} down
              </span>
              {c.clock && <ClockCell route={c.clock.route} dueHours={c.clock.due_hours} />}
              <span className="font-mono">{shortId(c.id)}</span>
            </div>
          </Link>
        </li>
      ))}
    </ul>
  );
}

export default function CasesPage() {
  const [stage, setStage] = useState<string>("staged");
  const state = useApi<{ cases: CaseRow[] }>(`/cases?stage=${stage}`, { poll: POLL_MS * 2 });
  return (
    <>
      <PageHeader
        title="Cases"
        description="Copies of the same image or account, grouped. Each case gets one evidence pack and one notice per legal route."
      />
      <Tabs value={stage} onValueChange={setStage} className="mb-4">
        <ScrollTabs>
          {FILTERS.map(([v, label]) => (
            <TabsTrigger key={v} value={v}>
              {label}
            </TabsTrigger>
          ))}
        </ScrollTabs>
      </Tabs>
      <Card>
        <CardContent>
          {state.data ? (
            state.data.cases.length ? (
              <>
                <div className="md:hidden">
                  <CasesList cases={state.data.cases} />
                </div>
                <div className="hidden overflow-x-auto md:block">
                  <CasesTable cases={state.data.cases} />
                </div>
              </>
            ) : (
              <EmptyState icon={FolderKanban} title="No cases here">
                The Clusterer opens a case when an item is handled automatically or sent to review.
              </EmptyState>
            )
          ) : state.error ? (
            <ErrorState error={state.error} onRetry={state.reload} />
          ) : (
            <LoadingRows rows={6} />
          )}
        </CardContent>
      </Card>
    </>
  );
}
