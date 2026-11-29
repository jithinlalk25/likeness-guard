"use client";

import { Suspense, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { List, LoaderCircle, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsTrigger } from "@/components/ui/tabs";
import { ScrollTabs } from "@/components/scroll-tabs";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { CategoryBadge, FaceBadge, ItemStageBadge, LiveBadge, RouteBadge, TagBadges } from "@/components/badges";
import { FilterSelect } from "@/components/filter-select";
import { ItemSheet } from "@/components/item-detail";
import { PageHeader } from "@/components/page-header";
import { SafeLink } from "@/components/safe-link";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { api, ApiError, qs } from "@/lib/api";
import { ITEM_STAGE_LABEL, ROUTE_LABEL, SOURCE_LABEL, fmtAgo, fmtDateTime, humanize } from "@/lib/format";
import { useApi, useNow } from "@/lib/hooks";
import type { ItemStage, ItemSummary, Route, Source } from "@/lib/types";

const PAGE = 50;

/** One-click views over the route and stage filters. */
const VIEWS: { key: string; label: string; route: Route | ""; stage: ItemStage | "" }[] = [
  { key: "all", label: "Everything", route: "", stage: "" },
  { key: "auto", label: "Automatic", route: "auto", stage: "" },
  { key: "review", label: "Held for review", route: "review", stage: "" },
  { key: "ignore", label: "Ignored", route: "ignore", stage: "" },
  { key: "dropped", label: "Dropped", route: "", stage: "dropped" },
];

function ItemsTable({ items, onOpen }: { items: ItemSummary[]; onOpen: (id: string) => void }) {
  const now = useNow(30_000);
  return (
    <Table className="table-fixed">
      <TableHeader>
        <TableRow>
          <TableHead className="w-[34%]">Link</TableHead>
          <TableHead className="w-[12%]">Found by</TableHead>
          <TableHead className="w-[11%]">Stage</TableHead>
          <TableHead className="w-[11%]">Decision</TableHead>
          <TableHead className="w-[14%]">Category</TableHead>
          <TableHead className="w-[13%]">Signals</TableHead>
          <TableHead className="w-[9%] text-right">Seen</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((it) => (
          <TableRow
            key={it.id}
            className="cursor-pointer"
            tabIndex={0}
            onClick={() => onOpen(it.id)}
            onKeyDown={(e) => e.key === "Enter" && onOpen(it.id)}
          >
            <TableCell className="whitespace-normal">
              <SafeLink url={it.url} domain={it.domain} hidden={it.content_hidden} compact />
              {!it.content_hidden && it.title && <p className="mt-0.5 truncate text-xs text-muted-foreground">{it.title}</p>}
              {it.route && it.route !== "auto" && it.rules_text.length > 0 && (
                <p className="mt-0.5 truncate text-xs" title={it.rules_text.join(" · ")}>
                  <span className="text-muted-foreground">Why: </span>
                  {it.rules_text.join(" · ")}
                </p>
              )}
              {it.stage === "dropped" && it.drop_reason && (
                <p className="mt-0.5 truncate text-xs">
                  <span className="text-muted-foreground">Dropped: </span>
                  {humanize(it.drop_reason)}
                </p>
              )}
            </TableCell>
            <TableCell className="truncate text-muted-foreground">{SOURCE_LABEL[it.source] ?? it.source}</TableCell>
            <TableCell>
              <ItemStageBadge stage={it.stage} />
            </TableCell>
            <TableCell>
              <RouteBadge route={it.route} />
            </TableCell>
            <TableCell className="truncate">
              <CategoryBadge category={it.category} />
            </TableCell>
            <TableCell>
              <div className="flex flex-wrap gap-1">
                {it.face_band ? <FaceBadge band={it.face_band} /> : <span className="text-xs text-muted-foreground">—</span>}
                {it.live_state !== "unknown" && <LiveBadge state={it.live_state} />}
                <TagBadges tags={it.live_state === "down" ? it.tags?.filter((t) => t !== "taken_down") : it.tags} />
              </div>
            </TableCell>
            <TableCell className="text-right text-xs text-muted-foreground" title={fmtDateTime(it.first_seen_at)}>
              {fmtAgo(it.first_seen_at, now)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ItemsView() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const openId = params.get("id");

  // Route and stage live in the URL (`?route=ignore`), so views can be linked and the back button works.
  const stage = (params.get("stage") ?? "") as ItemStage | "";
  const route = (params.get("route") ?? "") as Route | "";
  function setParams(updates: Record<string, string | null>, push = true) {
    const sp = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(updates)) {
      if (v) sp.set(k, v);
      else sp.delete(k);
    }
    const s = sp.toString();
    const url = s ? `${pathname}?${s}` : pathname;
    if (push) router.push(url, { scroll: false });
    else router.replace(url, { scroll: false });
  }
  const setStage = (v: ItemStage | "") => setParams({ stage: v || null });
  const setRoute = (v: Route | "") => setParams({ route: v || null });
  const [source, setSource] = useState<Source | "">("");
  const [q, setQ] = useState("");
  const [qInput, setQInput] = useState("");

  const path = `/items${qs({ stage, route, source, q, limit: PAGE })}`;
  const first = useApi<{ items: ItemSummary[] }>(path);
  const [older, setOlder] = useState<{ path: string; items: ItemSummary[]; done: boolean }>({ path: "", items: [], done: false });
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<ApiError | null>(null);

  const extra = older.path === path ? older : { path, items: [], done: false };
  const items = first.data ? [...first.data.items, ...extra.items] : undefined;
  const hasMore = !!first.data && first.data.items.length >= PAGE && !extra.done;

  function loadMore() {
    if (!items?.length) return;
    setLoadingMore(true);
    setMoreError(null);
    const before = items[items.length - 1].first_seen_at;
    api<{ items: ItemSummary[] }>(`/items${qs({ stage, route, source, q, limit: PAGE, before })}`)
      .then(
        (r) => setOlder({ path, items: [...extra.items, ...r.items], done: r.items.length < PAGE }),
        (e: ApiError) => setMoreError(e),
      )
      .finally(() => setLoadingMore(false));
  }

  function setOpen(id: string | null) {
    setParams({ id }, false);
  }

  const filtered = !!(stage || route || source || q);

  return (
    <>
      <PageHeader
        title="Items"
        description="Every link the agents found, including dropped and ignored ones. Links are shown as text only; nothing is previewed."
      />
      <Tabs
        value={VIEWS.find((v) => v.route === route && v.stage === stage)?.key ?? "custom"}
        onValueChange={(k) => {
          const v = VIEWS.find((x) => x.key === k);
          if (v) setParams({ route: v.route || null, stage: v.stage || null });
        }}
        className="mb-3"
      >
        <ScrollTabs>
          {VIEWS.map((v) => (
            <TabsTrigger key={v.key} value={v.key}>
              {v.label}
            </TabsTrigger>
          ))}
        </ScrollTabs>
      </Tabs>
      {route === "ignore" && (
        <p className="mb-3 text-sm text-muted-foreground">
          Items the rules ignored, with the reason. Open one to read the details and send it to review if it was missed.
        </p>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <form
          className="relative"
          onSubmit={(e) => {
            e.preventDefault();
            setQ(qInput.trim());
          }}
        >
          <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={qInput}
            onChange={(e) => setQInput(e.target.value)}
            onBlur={() => setQ(qInput.trim())}
            placeholder="Domain or title"
            title="Matches the domain, or the title (adult items: domain only)"
            className="h-7 w-56 pl-7"
            aria-label="Search by domain or title"
          />
        </form>
        <FilterSelect label="Stage" value={stage} onChange={setStage} options={ITEM_STAGE_LABEL} />
        <FilterSelect label="Decision" value={route} onChange={setRoute} options={ROUTE_LABEL} />
        <FilterSelect label="Source" value={source} onChange={setSource} options={SOURCE_LABEL} />
        {filtered && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setParams({ stage: null, route: null });
              setSource("");
              setQ("");
              setQInput("");
            }}
          >
            Clear filters
          </Button>
        )}
      </div>
      <Card>
        <CardContent className="overflow-x-auto">
          {items ? (
            items.length ? (
              <div className="min-w-[56rem]">
                <ItemsTable items={items} onOpen={setOpen} />
                {moreError && <ErrorState error={moreError} onRetry={loadMore} className="mt-3" />}
                {hasMore && (
                  <div className="flex justify-center pt-3">
                    <Button variant="outline" size="sm" onClick={loadMore} disabled={loadingMore}>
                      {loadingMore && <LoaderCircle className="animate-spin" />} Load more
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <EmptyState icon={List} title={filtered ? "No items match these filters" : "No items yet"}>
                {filtered
                  ? "Try clearing a filter."
                  : "The Scout adds results here after each scheduled search. You can also add a link by hand on the Overview."}
              </EmptyState>
            )
          ) : first.error ? (
            <ErrorState error={first.error} onRetry={first.reload} />
          ) : (
            <LoadingRows rows={8} />
          )}
        </CardContent>
      </Card>
      <ItemSheet id={openId} onClose={() => setOpen(null)} onChanged={first.reload} />
    </>
  );
}

export default function ItemsPage() {
  return (
    <Suspense fallback={<LoadingRows rows={8} />}>
      <ItemsView />
    </Suspense>
  );
}
