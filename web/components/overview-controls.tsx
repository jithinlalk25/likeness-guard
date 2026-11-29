"use client";

import { useState } from "react";
import Link from "next/link";
import { CircleAlert, LoaderCircle, Plus, Radar } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { api, ApiError } from "@/lib/api";
import { fmtAgo, fmtTime } from "@/lib/format";
import { useNow } from "@/lib/hooks";

/** Engine on/off. The engine starts paused; turning it on lets the scheduled agents run. */
export function EngineSwitch({ paused, onChange }: { paused: boolean; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex items-center gap-2">
      <Switch
        id="engine"
        checked={!paused}
        disabled={busy}
        onCheckedChange={(on) => {
          setBusy(true);
          setError(null);
          api("/settings", { engine_paused: !on })
            .then(onChange, (e: ApiError) => setError(e.message))
            .finally(() => setBusy(false));
        }}
      />
      <Label htmlFor="engine" className="text-sm">
        {paused ? "Engine paused" : "Engine running"}
      </Label>
      {error && <span className="text-xs text-destructive">{error}</span>}
    </div>
  );
}

export function ScanNowButton({ availableAt, paused, onDone }: { availableAt: string | null; paused: boolean; onDone: () => void }) {
  const now = useNow(5000);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; activity?: boolean } | null>(null);
  const cooling = !!availableAt && Date.parse(availableAt) > now;

  function run() {
    setBusy(true);
    setMsg(null);
    api<{ ok: true; started_at: string }>("/scan-now", {})
      .then(
        () => setMsg({ ok: true, text: "Scan started.", activity: true }),
        (e: ApiError) => {
          if (e.code === "cooldown") setMsg({ ok: false, text: `Cooling down; available ${fmtAgo(String(e.body.available_at), now)}.` });
          else if (e.code === "engine_paused") setMsg({ ok: false, text: "Turn the engine on first." });
          else setMsg({ ok: false, text: e.message });
        },
      )
      .finally(() => {
        setBusy(false);
        onDone();
      });
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button size="sm" onClick={run} disabled={busy || cooling || paused} title={paused ? "The engine is paused" : undefined}>
        {busy ? <LoaderCircle className="animate-spin" /> : <Radar />}
        {cooling ? `Scan now (after ${fmtTime(availableAt)})` : "Scan now"}
      </Button>
      {msg && (
        <span className={msg.ok ? "text-xs text-success" : "text-xs text-destructive"}>
          {msg.text}
          {msg.activity && (
            <>
              {" "}
              <Link href="/activity/" className="font-medium underline underline-offset-2">
                Watch the agents live
              </Link>
            </>
          )}
        </span>
      )}
    </div>
  );
}

export function AddUrlDialog({ onAdded }: { onAdded?: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; itemId?: string } | null>(null);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const formEl = e.currentTarget;
    const form = new FormData(formEl);
    const url = String(form.get("url") ?? "").trim();
    const note = String(form.get("note") ?? "").trim();
    setBusy(true);
    setResult(null);
    try {
      const r = await api<{ item_id: string }>("/items", { url, ...(note ? { note } : {}) });
      setResult({ ok: true, text: "Added. The Sifter picks it up within a few minutes.", itemId: r.item_id });
      formEl.reset();
      onAdded?.();
    } catch (err) {
      const apiErr = err as ApiError;
      if (apiErr.code === "exists")
        setResult({ ok: false, text: "This link is already being tracked.", itemId: String(apiErr.body.item_id) });
      else if (apiErr.code === "bad_url")
        setResult({ ok: false, text: "Only public web addresses can be added (http or https, standard ports, no local or private hosts)." });
      else setResult({ ok: false, text: apiErr.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (!o) setResult(null);
      }}
    >
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <Plus /> Add URL
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Add a link by hand</DialogTitle>
          <DialogDescription>It goes through the same checks as anything the Scout finds.</DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="add-url">Link</Label>
            <Input id="add-url" name="url" type="url" placeholder="https://…" required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="add-note">Note (optional)</Label>
            <Textarea id="add-note" name="note" rows={2} placeholder="Where you saw it" />
          </div>
          {result && (
            <Alert variant={result.ok ? "default" : "destructive"}>
              {!result.ok && <CircleAlert />}
              <AlertDescription>
                {result.text}{" "}
                {result.itemId && (
                  <Link href={`/items/?id=${result.itemId}`} className="font-medium underline underline-offset-4">
                    View item
                  </Link>
                )}
              </AlertDescription>
            </Alert>
          )}
          <DialogFooter>
            <Button type="submit" size="sm" disabled={busy}>
              {busy && <LoaderCircle className="animate-spin" />} Add link
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
