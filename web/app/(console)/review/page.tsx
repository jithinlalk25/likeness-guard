"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ChevronDown, ChevronRight, ChevronUp, Inbox, LoaderCircle, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle, CardDescription, CardAction } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Tabs, TabsTrigger } from "@/components/ui/tabs";
import { ScrollTabs } from "@/components/scroll-tabs";
import { Confirm } from "@/components/confirm";
import { Textarea } from "@/components/ui/textarea";
import { CaseStageBadge, CategoryBadge, Pill } from "@/components/badges";
import { InvestigatorPanel, InvestigatorReportView } from "@/components/investigator";
import { AgentBlock, AnalystVerdictView, ItemScores, MinorStopNotice } from "@/components/item-parts";
import { ItemText } from "@/components/item-detail";
import { useOverview } from "@/components/overview-context";
import { PageHeader } from "@/components/page-header";
import { SafeLink } from "@/components/safe-link";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { api, ApiError, qs } from "@/lib/api";
import { DECISION_LABEL, fmtAgo, fmtDateTime, shortId } from "@/lib/format";
import { useNow } from "@/lib/hooks";
import type { Decision, InvestigatorReport, ReviewList, ReviewTask } from "@/lib/types";
import { cn } from "@/lib/utils";

/** Tasks fetched per page; "Load more" fetches the next page. */
const PAGE_SIZE = 50;

const ITEM_DECISIONS: { d: Decision; help: string }[] = [
  { d: "confirm", help: "It is abuse. Build the case and the notices." },
  { d: "false_positive", help: "Not Subject A, or not abuse. Comment required." },
  { d: "whitelist", help: "A legitimate account or site. Never flag it again." },
  { d: "leave_alone", help: "Legitimate news or parody. Keep a record, no case." },
];
const CASE_DECISIONS: { d: Decision; help: string }[] = [
  { d: "confirm", help: "Accept the drafted notices and stage them." },
  { d: "false_positive", help: "Not abuse. Close the case. Comment required." },
  { d: "leave_alone", help: "Close the case without action." },
];

/** One line per reason, for the collapsed card. */
function ReasonsInline({ task }: { task: ReviewTask }) {
  return (
    <div className="text-sm">
      <span className="text-muted-foreground">Why held: </span>
      {task.reasons_text.length ? task.reasons_text.join(" · ") : task.reasons.join(", ") || "no reason recorded"}
    </div>
  );
}

function Reasons({ task }: { task: ReviewTask }) {
  return (
    <AgentBlock agent={task.kind === "item" ? "gatekeeper" : "checker"} title="Why it was held">
      <ul className="space-y-1 text-sm">
        {task.reasons.map((code, i) => (
          <li key={code + i} className="flex gap-2">
            {task.kind === "item" && <span className="w-9 shrink-0 font-mono text-xs leading-5 text-muted-foreground">{code}</span>}
            <span>{task.reasons_text[i] ?? code}</span>
          </li>
        ))}
        {task.reasons.length === 0 && <li className="text-muted-foreground">No reason recorded.</li>}
      </ul>
    </AgentBlock>
  );
}

function DecisionForm({
  task, recommended, onDecided,
}: { task: ReviewTask; recommended: Decision | null; onDecided: () => void }) {
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState<Decision | null>(null);
  const [error, setError] = useState<string | null>(null);
  const options = task.kind === "item" ? ITEM_DECISIONS : CASE_DECISIONS;

  function decide(decision: Decision) {
    if (decision === "false_positive" && !comment.trim()) {
      setError("Add a short comment to mark this as a false positive.");
      return;
    }
    setBusy(decision);
    setError(null);
    api("/review/decide", { task_id: task.id, decision, ...(comment.trim() ? { comment: comment.trim() } : {}) })
      .then(onDecided, (e: ApiError) => {
        setError(
          e.code === "comment_required" ? "A comment is required for a false positive." :
          e.code === "already_decided" ? "Someone already decided this task." :
          e.message,
        );
        if (e.code === "already_decided") onDecided();
      })
      .finally(() => setBusy(null));
  }

  const buttons = options.map(({ d, help }) => {
    const button = (
      <Button
        key={d}
        variant={d === "confirm" ? "default" : "outline"}
        className={cn(
          "h-auto flex-col items-start gap-0.5 py-2 text-left whitespace-normal",
          recommended === d && "ring-2 ring-ai/50",
        )}
        disabled={!!busy}
        title={help}
        onClick={d === "whitelist" ? undefined : () => decide(d)}
      >
        <span className="flex items-center gap-1.5">
          {busy === d && <LoaderCircle className="animate-spin" />}
          {DECISION_LABEL[d]}
          {recommended === d && <span className="text-[0.7rem] font-normal opacity-80">· Investigator&apos;s pick</span>}
        </span>
        <span className="text-xs font-normal opacity-75">{help}</span>
      </Button>
    );
    if (d !== "whitelist") return button;
    const target = task.item?.handle_norm
      ? `${task.item.platform ?? "the platform"} account @${task.item.handle_norm}`
      : task.item?.domain ?? "this site";
    return (
      <Confirm
        key={d}
        title="Add to the allowlist?"
        description={
          <>
            This adds {target} to the allowlist. The Sifter will skip everything from it from now on, and this item is treated as
            a false positive. You can undo it in Settings.
          </>
        }
        confirmLabel="Whitelist"
        onConfirm={() => decide("whitelist")}
      >
        {button}
      </Confirm>
    );
  });

  return (
    <AgentBlock agent="human" title="Resolution">
      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label htmlFor={`comment-${task.id}`} className="text-xs text-muted-foreground">
            Comment (required for false positive)
          </Label>
          <Textarea
            id={`comment-${task.id}`}
            rows={2}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Why you decided this"
          />
        </div>
        <div className="grid grid-cols-2 gap-2">{buttons}</div>
        {error && <p className="text-sm text-destructive">{error}</p>}
      </div>
    </AgentBlock>
  );
}

function TaskCard({
  task, onDecided, startOpen = false, highlight = false,
}: { task: ReviewTask; onDecided: () => void; startOpen?: boolean; highlight?: boolean }) {
  const now = useNow(30_000);
  const [open, setOpen] = useState(startOpen);
  const [report, setReport] = useState<InvestigatorReport | null>(task.investigator_report);
  const item = task.item;
  const kase = task.case;
  const caseId = item?.case_id ?? kase?.id ?? null;
  const decided = !!task.decision;

  return (
    <Card id={`task-${task.id}`} className={cn(highlight && "ring-2 ring-primary/40")}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {task.kind === "item" ? "Held item" : "Case needs a check"}
          <CategoryBadge category={item?.category ?? kase?.category ?? null} />
          {decided && <Pill tone="good">{DECISION_LABEL[task.decision!]}</Pill>}
        </CardTitle>
        <CardDescription>
          Held {fmtAgo(task.created_at, now)}
          {open && ` · task ${shortId(task.id)}`}
          {decided && task.decided_at && ` · decided ${fmtDateTime(task.decided_at)}`}
        </CardDescription>
        {caseId && (
          <CardAction>
            <Button variant="ghost" size="sm" asChild>
              <Link href={`/case/?id=${caseId}`}>
                Case {shortId(caseId)} <ChevronRight />
              </Link>
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-3">
        {item && (
          <>
            <SafeLink url={item.url} domain={item.domain} itemId={item.route === "minor_stop" ? undefined : item.id} hidden={item.content_hidden} />
            {item.route === "minor_stop" && <MinorStopNotice />}
            <ItemScores item={item} />
          </>
        )}
        {task.kind === "case" && kase && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <CaseStageBadge stage={kase.stage} />
            <span>
              {kase.item_count} {kase.item_count === 1 ? "copy" : "copies"} on {kase.domains.join(", ") || "unknown sites"}
            </span>
          </div>
        )}
        {open ? (
          <div className="grid gap-3 lg:grid-cols-2">
            <Reasons task={task} />
            {!decided && <DecisionForm task={task} recommended={report?.recommendation ?? null} onDecided={onDecided} />}
          </div>
        ) : (
          <ReasonsInline task={task} />
        )}
        {decided && (
          <div className="space-y-1 text-sm">
            {report && <Pill tone="ai">Investigator recommended: {DECISION_LABEL[report.recommendation]}</Pill>}
            {task.comment && <p>Comment: “{task.comment}”</p>}
          </div>
        )}
        {report && !open && !decided && (
          <p className="text-sm">
            <Pill tone="ai">Investigator recommends: {DECISION_LABEL[report.recommendation]}</Pill>
          </p>
        )}
        {!open && (
          <Button variant="outline" size="sm" onClick={() => setOpen(true)} aria-expanded={false}>
            <ChevronDown />
            {decided ? "Show details" : "Open to decide"}
          </Button>
        )}
        {open && (
          <div className="space-y-3">
            {item && <ItemText item={item} />}
            <div className="grid gap-3 lg:grid-cols-2">
              {item && <AnalystVerdictView verdict={item.llm_verdict} />}
              {task.kind === "item" &&
                (decided ? (
                  report && (
                    <AgentBlock agent="investigator" title="Investigator">
                      <InvestigatorReportView report={report} />
                    </AgentBlock>
                  )
                ) : (
                  <InvestigatorPanel taskId={task.id} report={report} onReport={setReport} />
                ))}
            </div>
            <Button variant="ghost" size="sm" className="-ml-2 text-muted-foreground" onClick={() => setOpen(false)} aria-expanded>
              <ChevronUp /> Collapse
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

type View = "harm" | "low" | "decided";

const VIEW_NOTE: Record<View, string> = {
  harm: "Highest risk first: harm category, sexual content, an image match, an AI-model tag, an adult site. A strong face match alone is low signal.",
  low: "No harm signal: no harmful category, no sexual image, no copy of a known image. Often an ordinary photo of her. Usually safe to leave alone.",
  decided: "Newest decision first.",
};

const listPath = (view: View, offset: number) =>
  `/review${qs(view === "decided" ? { status: "decided", limit: PAGE_SIZE, offset } : { bucket: view, limit: PAGE_SIZE, offset })}`;

/** "Leave all alone" for the low-signal bucket; repeats while the server reports more left. */
function LeaveAllAlone({ count, onDone }: { count: number; onDone: (decided: number) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setBusy(true);
    setError(null);
    let total = 0;
    try {
      for (let round = 0; round < 10; round++) {
        const r = await api<{ decided: number; remaining: number }>("/review/bulk", { bucket: "low" });
        total += r.decided;
        if (!r.remaining || !r.decided) break;
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    } finally {
      setBusy(false);
      onDone(total);
    }
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Confirm
        title={`Leave all ${count} low-signal items alone?`}
        description={
          <>
            Each item is marked &ldquo;Leave alone&rdquo; with the comment &ldquo;Bulk: low signal&rdquo;, exactly as if you decided it by
            hand, and its record is kept. Items with any harm signal (Likely harm) are never touched, even if one changes while this runs.
          </>
        }
        confirmLabel="Leave all alone"
        onConfirm={run}
      >
        <Button variant="outline" size="sm" disabled={busy || count === 0}>
          {busy ? <LoaderCircle className="animate-spin" /> : <ShieldCheck />}
          {busy ? "Working…" : "Leave all alone"}
        </Button>
      </Confirm>
      {error && <span className="text-xs text-destructive">{error}</span>}
    </div>
  );
}

function ReviewQueue() {
  const deepId = useSearchParams().get("task");
  const overview = useOverview();
  const [view, setView] = useState<View>("harm");
  const [list, setList] = useState<{ view: View; tasks: ReviewTask[]; total: number } | null>(null);
  const [counts, setCounts] = useState<ReviewList["counts"] | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [nonce, setNonce] = useState(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // A deep-linked task (?task=<id>) is pinned on top of its tab and opened.
  const [deep, setDeep] = useState<ReviewTask | null>(null);

  useEffect(() => {
    let alive = true;
    api<ReviewList>(listPath(view, 0)).then(
      (r) => {
        if (!alive) return;
        setError(null);
        setList({ view, tasks: r.tasks, total: r.total });
        setCounts(r.counts);
      },
      (e: ApiError) => alive && setError(e),
    );
    return () => {
      alive = false;
    };
  }, [view, nonce]);

  useEffect(() => {
    if (!deepId) return;
    let alive = true;
    api<ReviewList>(`/review${qs({ task: deepId })}`).then(
      (r) => {
        const t = r.tasks[0];
        if (!alive || !t) return;
        setDeep(t);
        setView(t.decision ? "decided" : (t.bucket ?? "harm"));
      },
      () => undefined, // an unknown or malformed id just shows the normal queue
    );
    return () => {
      alive = false;
    };
  }, [deepId]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);

  function switchView(v: View) {
    setView(v);
    setError(null);
    setNotice(null);
  }

  /** A decided task leaves the open list at once; counts follow without a refetch. */
  function onDecided(task: ReviewTask) {
    if (view !== "decided") {
      setList((l) => (l && l.tasks.some((t) => t.id === task.id) ? { ...l, tasks: l.tasks.filter((t) => t.id !== task.id), total: l.total - 1 } : l));
      if (task.bucket) setCounts((c) => (c ? { ...c, [task.bucket!]: Math.max(0, c[task.bucket!] - 1) } : c));
    }
    if (deep?.id === task.id) setDeep(null);
    overview.reload();
  }

  function loadMore() {
    if (!list) return;
    const at = list.view;
    setLoadingMore(true);
    api<ReviewList>(listPath(at, list.tasks.length))
      .then(
        (r) => {
          setList((l) => {
            if (!l || l.view !== at) return l;
            const seen = new Set(l.tasks.map((t) => t.id));
            return { ...l, tasks: [...l.tasks, ...r.tasks.filter((t) => !seen.has(t.id))], total: r.total };
          });
          setCounts(r.counts);
        },
        (e: ApiError) => setError(e),
      )
      .finally(() => setLoadingMore(false));
  }

  const current = list && list.view === view ? list : null;
  const pinned = deep && (deep.decision ? "decided" : (deep.bucket ?? "harm")) === view ? deep : null;
  const tasks = current ? current.tasks.filter((t) => t.id !== pinned?.id) : [];
  const shown = tasks.length + (pinned ? 1 : 0);
  const total = current ? Math.max(current.total, shown) : 0;

  return (
    <>
      <PageHeader
        title="Exception queue"
        description="Only items the rules couldn't settle come here: news, parody, weak face matches or an unsure AI. The likeliest harm comes first. The Investigator researches each one; then resolve it."
      />
      <Tabs value={view} onValueChange={(v) => switchView(v as View)} className="mb-4">
        <ScrollTabs>
          <TabsTrigger value="harm">Likely harm{counts && ` (${counts.harm})`}</TabsTrigger>
          <TabsTrigger value="low">Low signal{counts && ` (${counts.low})`}</TabsTrigger>
          <TabsTrigger value="decided">Decided</TabsTrigger>
        </ScrollTabs>
      </Tabs>
      {current ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="space-y-0.5">
              <p className="text-sm font-medium">
                Showing {shown} of {total} {view === "decided" ? "decided" : "open"} {total === 1 ? "task" : "tasks"}
              </p>
              <p className="text-xs text-muted-foreground">{VIEW_NOTE[view]}</p>
            </div>
            {view === "low" && counts && counts.low > 0 && (
              <LeaveAllAlone
                count={counts.low}
                onDone={(n) => {
                  setNotice(n ? `Left ${n} low-signal ${n === 1 ? "item" : "items"} alone.` : null);
                  reload();
                  overview.reload();
                }}
              />
            )}
          </div>
          {notice && <p className="text-sm text-success">{notice}</p>}
          {shown ? (
            <>
              {pinned && <TaskCard key={`deep-${pinned.id}`} task={pinned} onDecided={() => onDecided(pinned)} startOpen highlight />}
              {tasks.map((t, i) => (
                <TaskCard key={t.id} task={t} onDecided={() => onDecided(t)} startOpen={!pinned && !deepId && i === 0 && view === "harm"} />
              ))}
              {current.tasks.length < current.total && (
                <div className="flex justify-center">
                  <Button variant="outline" size="sm" onClick={loadMore} disabled={loadingMore}>
                    {loadingMore && <LoaderCircle className="animate-spin" />}
                    Load {Math.min(PAGE_SIZE, current.total - current.tasks.length)} more
                  </Button>
                </div>
              )}
            </>
          ) : (
            <EmptyState icon={Inbox} title={view === "decided" ? "No decisions yet" : view === "harm" ? "No likely harm waiting" : "Nothing low-signal waiting"}>
              {view === "decided"
                ? "Decisions you make appear here with their comments."
                : "Clear-cut items are handled automatically. Anything uncertain waits here."}
            </EmptyState>
          )}
        </div>
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : (
        <LoadingRows rows={4} />
      )}
    </>
  );
}

export default function ReviewPage() {
  return (
    <Suspense fallback={<LoadingRows rows={4} />}>
      <ReviewQueue />
    </Suspense>
  );
}
