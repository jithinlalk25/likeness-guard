"use client";

import { useState } from "react";
import Link from "next/link";
import { ChevronRight, Inbox, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { CategoryBadge, ItemStageBadge } from "@/components/badges";
import { EventList } from "@/components/event-feed";
import { AnalystVerdictView, ItemScores, MinorStopNotice, RulesView } from "@/components/item-parts";
import { SafeLink } from "@/components/safe-link";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import { Loadable } from "@/components/states";
import { api, ApiError } from "@/lib/api";
import { useApi } from "@/lib/hooks";
import { SOURCE_LABEL, fmtDateTime, fmtNum, humanize, shortId } from "@/lib/format";
import type { Event, ItemDetail } from "@/lib/types";

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </>
  );
}

/** Text facts about an item (no image, ever). */
export function ItemFacts({ item }: { item: ItemDetail }) {
  return (
    <dl className="grid grid-cols-[8rem_1fr] gap-x-3 gap-y-1 text-sm">
      <Meta label="Found by">{SOURCE_LABEL[item.source] ?? item.source}</Meta>
      <Meta label="First seen">{fmtDateTime(item.first_seen_at)}</Meta>
      {item.platform && <Meta label="Platform">{item.platform}</Meta>}
      {item.handle_norm && <Meta label="Account">@{item.handle_norm}</Meta>}
      {item.domain_class && <Meta label="Site type">{humanize(item.domain_class)}</Meta>}
      {item.face_count !== null && <Meta label="Faces found">{item.face_count}</Meta>}
      {item.nsfw_score !== null && <Meta label="NSFW score">{fmtNum(item.nsfw_score)}</Meta>}
      {item.sha256 && (
        <Meta label="SHA-256">
          <span className="font-mono text-xs break-all">{item.sha256}</span>
        </Meta>
      )}
      {item.pdq && (
        <Meta label="PDQ hash">
          <span className="font-mono text-xs break-all">{item.pdq}</span>
          {item.pdq_quality !== null && <span className="text-muted-foreground"> · quality {item.pdq_quality}</span>}
        </Meta>
      )}
      {item.image_url && (
        <Meta label="Image link">
          <SafeLink url={item.image_url} hidden={item.content_hidden} />
        </Meta>
      )}
      {item.drop_reason && <Meta label="Dropped">{humanize(item.drop_reason)}</Meta>}
      {item.error && (
        <Meta label="Error">
          <span className="text-destructive">{item.error}</span>
        </Meta>
      )}
      {item.last_checked_at && <Meta label="Last checked">{fmtDateTime(item.last_checked_at)}</Meta>}
    </dl>
  );
}

/** Title, snippet and excerpt, or the adult-content notice. */
export function ItemText({ item }: { item: ItemDetail }) {
  if (item.content_hidden) return null;
  if (!item.title && !item.snippet && !item.text_excerpt) return null;
  return (
    <div className="space-y-1 text-sm">
      {item.title && <p className="font-medium">{item.title}</p>}
      {item.snippet && <p className="text-muted-foreground">{item.snippet}</p>}
      {item.text_excerpt && item.text_excerpt !== item.snippet && (
        <details className="text-muted-foreground">
          <summary className="cursor-pointer text-xs">Page text excerpt</summary>
          <p className="mt-1 whitespace-pre-wrap">{item.text_excerpt}</p>
        </details>
      )}
    </div>
  );
}

/** Pull an ignored item back into human review (`POST /api/items/review`). Never offered for minor_stop. */
function SendToReview({ itemId, onSent }: { itemId: string; onSent?: () => void }) {
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function send() {
    setBusy(true);
    setError(null);
    api("/items/review", { item_id: itemId, ...(comment.trim() ? { comment: comment.trim() } : {}) })
      .then(
        () => {
          onSent?.();
        },
        (e: ApiError) =>
          setError(
            e.code === "not_ignored" ? "This item is no longer ignored." :
            e.code === "minor_stop" ? "Possible-minor items are never reopened." :
            e.message,
          ),
      )
      .finally(() => setBusy(false));
  }

  return (
    <div className="space-y-2 rounded-lg border border-dashed p-3">
      <p className="text-sm font-medium">Think this was wrongly ignored?</p>
      <Textarea rows={2} value={comment} onChange={(e) => setComment(e.target.value)} placeholder="Why it needs a look (optional)" aria-label="Comment" />
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={send} disabled={busy}>
          {busy ? <LoaderCircle className="animate-spin" /> : <Inbox />} Send to review
        </Button>
        {error && <span className="text-sm text-destructive">{error}</span>}
      </div>
    </div>
  );
}

export function ItemDetailView({ item, events, onChanged }: { item: ItemDetail; events?: Event[]; onChanged?: () => void }) {
  // Kept here: after a successful send the item reloads as "review" and the form below disappears.
  const [sent, setSent] = useState(false);
  return (
    <div className="space-y-4">
      <SafeLink url={item.url} domain={item.domain} itemId={item.route === "minor_stop" ? undefined : item.id} hidden={item.content_hidden} />
      <div className="flex flex-wrap items-center gap-1">
        <ItemStageBadge stage={item.stage} />
        <CategoryBadge category={item.category} />
        {item.case_id && (
          <Link href={`/case/?id=${item.case_id}`} className="inline-flex items-center text-xs font-medium text-primary hover:underline">
            Case {shortId(item.case_id)} <ChevronRight className="size-3" />
          </Link>
        )}
      </div>
      {item.route === "minor_stop" && <MinorStopNotice />}
      <ItemScores item={item} />
      <ItemText item={item} />
      <AnalystVerdictView verdict={item.llm_verdict} />
      <RulesView item={item} />
      {item.route === "ignore" && (
        <SendToReview
          itemId={item.id}
          onSent={() => {
            setSent(true);
            onChanged?.();
          }}
        />
      )}
      {sent && (
        <p role="status" className="flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 p-3 text-sm">
          <Inbox className="size-4 shrink-0 text-success" aria-hidden />
          Sent to review; it will appear in the exception queue within a couple of minutes.
        </p>
      )}
      <ItemFacts item={item} />
      {events && events.length > 0 && (
        <div>
          <h3 className="mb-1 text-sm font-medium">What the agents did</h3>
          <EventList events={events} showLinks={false} />
        </div>
      )}
    </div>
  );
}

/** Side panel with one item's full detail (`GET /api/item`). */
export function ItemSheet({ id, onClose, onChanged }: { id: string | null; onClose: () => void; onChanged?: () => void }) {
  const state = useApi<{ item: ItemDetail; events: Event[] }>(id ? `/item?id=${encodeURIComponent(id)}` : null);
  return (
    <Sheet open={!!id} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
        <SheetHeader>
          <SheetTitle>Item {id ? shortId(id) : ""}</SheetTitle>
          <SheetDescription>Everything the agents recorded about this link. No images are kept or shown.</SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6">
          <Loadable state={state} rows={6}>
            {(d) => (
              <ItemDetailView
                key={d.item.id}
                item={d.item}
                events={d.events}
                onChanged={() => {
                  state.reload();
                  onChanged?.();
                }}
              />
            )}
          </Loadable>
        </div>
      </SheetContent>
    </Sheet>
  );
}
