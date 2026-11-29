"use client";

import { useState } from "react";
import { ExternalLink, EyeOff, Globe, LoaderCircle, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ApiError, openItemLink } from "@/lib/api";
import { splitUrl } from "@/lib/format";
import { cn } from "@/lib/utils";

/**
 * A found link, shown as text only: the domain and a shortened path. No previews, favicons or images.
 * With `itemId`, "Open link" opens the item's page in a new tab through the signed redirect; the real URL
 * is never shown here. Without it (an image URL, or a minor_stop item) the link is text only. With `hidden`, the path is
 * not shown and opening asks for a second click.
 */
export function SafeLink({
  url, domain, itemId, hidden = false, className, compact = false,
}: { url: string; domain?: string | null; itemId?: string; hidden?: boolean; className?: string; compact?: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { host, path } = splitUrl(url);
  const shownHost = domain || host;
  const canOpen = !!itemId && !compact;

  function open() {
    if (!itemId) return;
    setBusy(true);
    setError(null);
    setConfirming(false);
    openItemLink(itemId)
      .catch((e: unknown) =>
        setError(e instanceof ApiError
            ? e.status === 404 ? "This item no longer exists."
            : e.code === "minor_stop" ? "This link is never opened (possible minor)."
            : e.message
            : "Couldn't open the link."),
      )
      .finally(() => setBusy(false));
  }

  return (
    <div className={cn("min-w-0", className)} onClick={(e) => canOpen && e.stopPropagation()}>
      <div className="flex min-w-0 items-center gap-1.5">
        <Globe className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="truncate font-medium">{shownHost}</span>
        {!hidden && path && <span className="truncate font-mono text-xs text-muted-foreground">{path}</span>}
        {canOpen && (
          <Button
            variant="ghost"
            size="xs"
            className="ml-auto shrink-0 text-muted-foreground"
            disabled={busy}
            onClick={() => (hidden ? setConfirming((c) => !c) : open())}
          >
            {busy ? <LoaderCircle className="animate-spin" /> : <ExternalLink />} Open link
          </Button>
        )}
      </div>
      {hidden && (
        <p className="mt-0.5 flex items-center gap-1 text-xs text-muted-foreground">
          <EyeOff className="size-3" aria-hidden /> Text hidden (adult content)
        </p>
      )}
      {confirming && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-md border bg-muted/40 p-2 text-xs">
          <TriangleAlert className="size-3.5 text-warning" aria-hidden />
          This link may lead to adult content.
          <Button size="xs" variant="outline" onClick={open}>
            Open in a new tab
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setConfirming(false)}>
            Cancel
          </Button>
        </div>
      )}
      {error && <p className="mt-1 text-xs text-destructive">{error}</p>}
    </div>
  );
}
