"use client";

import { useState } from "react";
import { Copy, Mail, Send, ShieldCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { SafeLink } from "@/components/safe-link";
import { ErrorState, LoadingRows } from "@/components/states";
import { api, ApiError } from "@/lib/api";
import { fmtDateTime, legalRouteLabel, platformLabel, variantLabel } from "@/lib/format";
import type { Draft, ItemDetail, PreviewResponse } from "@/lib/types";

const NEVER_SENDS = "Likeness Guard never sends. Filing is switched off until there is a signed mandate.";

/** "Send" button that only ever opens a preview of the notice. There is no real send anywhere. */
export function SendPreviewButton({
  draft, items, onPreviewed,
}: { draft: Draft; items?: ItemDetail[]; onPreviewed?: () => void }) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<PreviewResponse | undefined>();
  const [error, setError] = useState<ApiError | undefined>();
  const [copied, setCopied] = useState(false);

  function load() {
    setResult(undefined);
    setError(undefined);
    api<PreviewResponse>("/draft/preview", { draft_id: draft.id }).then(
      (r) => {
        setResult(r);
        onPreviewed?.();
      },
      (e: ApiError) => setError(e),
    );
  }

  function copyText() {
    if (!result) return;
    const p = result.preview;
    const text =
      p.kind === "email"
        ? `To: ${p.to}\nSubject: ${p.subject}\n\n${p.body}`
        : `${p.form_url}\n\n${(p.fields ?? []).map((f) => `${f.label}: ${f.value}`).join("\n")}`;
    navigator.clipboard?.writeText(text).then(() => setCopied(true), () => setCopied(false));
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setCopied(false);
      }}
    >
      <Button
        size="sm"
        onClick={() => {
          setOpen(true);
          load();
        }}
      >
        <Send /> Send…
      </Button>
      <DialogContent className="max-h-[90vh] grid-rows-[auto_auto_minmax(0,1fr)_auto] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Send preview · {legalRouteLabel(draft.route)}</DialogTitle>
          <DialogDescription>
            {variantLabel(draft.variant)}
            {draft.platform ? ` · ${platformLabel(draft.platform)}` : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2.5 text-sm font-medium text-primary">
          <ShieldCheck className="size-5 shrink-0" aria-hidden />
          {result?.banner ?? NEVER_SENDS}
        </div>

        <div className="min-h-0 overflow-y-auto">
          {error && <ErrorState error={error} onRetry={load} />}
          {!error && !result && <LoadingRows rows={5} />}
          {result?.preview.kind === "email" && (
            <div className="space-y-2 text-sm">
              <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1 rounded-md border p-3">
                <dt className="text-muted-foreground">To</dt>
                <dd className="font-mono break-all">
                  {result.preview.to || <span className="font-sans text-warning">No recipient known yet</span>}
                </dd>
                <dt className="text-muted-foreground">Subject</dt>
                <dd className="font-medium">{result.preview.subject}</dd>
              </dl>
              <pre className="rounded-md border bg-muted/40 p-3 font-mono text-xs leading-relaxed [overflow-wrap:anywhere] whitespace-pre-wrap">
                {result.preview.body}
              </pre>
            </div>
          )}
          {result?.preview.kind === "form" && (
            <div className="space-y-2 text-sm">
              <p className="text-muted-foreground">
                Form:{" "}
                {result.preview.form_url ? (
                  <span className="font-mono break-all text-foreground">{result.preview.form_url}</span>
                ) : (
                  <span className="text-warning">Not known yet: the platform&apos;s form is not on file</span>
                )}
              </p>
              <dl className="divide-y rounded-md border">
                {(result.preview.fields ?? []).map((f, i) => (
                  <div key={i} className="grid gap-1 p-2.5 sm:grid-cols-[12rem_1fr] sm:gap-3">
                    <dt className="text-muted-foreground">{f.label}</dt>
                    <dd className="[overflow-wrap:anywhere] whitespace-pre-wrap">{f.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          )}
          {result && items && items.length > 0 && (
            <div className="mt-4 space-y-2 border-t pt-3">
              <p className="text-sm font-medium">Pages in this case</p>
              <p className="text-xs text-muted-foreground">
                Links that contain the protected person&apos;s name are shown redacted; use Open link to reach the original page.
              </p>
              <ul className="space-y-1.5 text-sm">
                {items.map((it, i) => (
                  <li key={it.id} className="flex items-start gap-2">
                    <span className="mt-0.5 font-mono text-xs text-muted-foreground">#{i + 1}</span>
                    <SafeLink
                      url={it.url}
                      domain={it.domain}
                      itemId={it.route === "minor_stop" ? undefined : it.id}
                      hidden={it.content_hidden}
                      className="flex-1"
                    />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <DialogFooter className="items-center sm:justify-between">
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Mail className="size-3.5" aria-hidden />
            {result ? `Preview logged ${fmtDateTime(result.previewed_at)}. Nothing was sent.` : "Nothing is sent from here."}
          </p>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={copyText} disabled={!result}>
              <Copy /> {copied ? "Copied" : "Copy text"}
            </Button>
            <DialogClose asChild>
              <Button size="sm">Close</Button>
            </DialogClose>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
