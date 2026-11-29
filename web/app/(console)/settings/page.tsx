"use client";

import { useState } from "react";
import { LoaderCircle, Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsTrigger } from "@/components/ui/tabs";
import { ScrollTabs } from "@/components/scroll-tabs";
import { Pill } from "@/components/badges";
import { Confirm } from "@/components/confirm";
import { PageHeader } from "@/components/page-header";
import { SourcesTable } from "@/components/sources-table";
import { Loadable } from "@/components/states";
import { api, ApiError } from "@/lib/api";
import { SOURCE_LABEL, fmtAgo, fmtDateTime, humanize } from "@/lib/format";
import { useApi, useNow } from "@/lib/hooks";
import type { FaceBands, SettingsResponse, Source } from "@/lib/types";

const BANDS: (keyof FaceBands)[] = ["certain", "confident", "uncertain", "weak"];
const RELATIONSHIPS = ["official", "agency", "production", "family", "press", "other"];

function useAction() {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function run(fn: () => Promise<unknown>, okText: string) {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMsg({ ok: true, text: okText });
      return true;
    } catch (e) {
      setMsg({ ok: false, text: e instanceof ApiError ? e.message : String(e) });
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, msg, run };
}

function EngineForm({ s, onSaved, saved }: { s: SettingsResponse["settings"]; onSaved: (fresh: SettingsResponse) => void; saved: boolean }) {
  const [paused, setPaused] = useState(s.engine_paused);
  const [cap, setCap] = useState(String(s.claude_daily_cap_usd));
  const [runs, setRuns] = useState(String(s.investigator_daily_runs));
  const [bands, setBands] = useState<Record<keyof FaceBands, string>>({
    certain: String(s.face_bands.certain), confident: String(s.face_bands.confident),
    uncertain: String(s.face_bands.uncertain), weak: String(s.face_bands.weak),
  });
  const { busy, msg, run } = useAction();

  // Send only what the person changed, so a stale form can never flip a setting someone else just changed.
  const newBands = Object.fromEntries(BANDS.map((b) => [b, Number(bands[b])])) as unknown as FaceBands;
  const changes: Record<string, unknown> = {};
  if (paused !== s.engine_paused) changes.engine_paused = paused;
  if (Number(cap) !== s.claude_daily_cap_usd) changes.claude_daily_cap_usd = Number(cap);
  if (Number(runs) !== s.investigator_daily_runs) changes.investigator_daily_runs = Number(runs);
  if (BANDS.some((b) => newBands[b] !== s.face_bands[b])) changes.face_bands = newBands;
  const dirty = Object.keys(changes).length > 0;

  function save() {
    let fresh: SettingsResponse | undefined;
    run(async () => {
      fresh = await api<SettingsResponse>("/settings", changes);
    }, "Saved.").then((ok) => ok && fresh && onSaved(fresh));
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <CardTitle>Engine and AI budget</CardTitle>
          <CardDescription>The engine starts paused. AI steps wait when today&apos;s cap is reached.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-2">
            <Switch id="s-engine" checked={!paused} onCheckedChange={(on) => setPaused(!on)} />
            <Label htmlFor="s-engine">{paused ? "Engine paused" : "Engine running"}</Label>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="s-cap">Claude daily cap (USD, 0–20)</Label>
              <Input id="s-cap" type="number" min={0} max={20} step={0.5} value={cap} onChange={(e) => setCap(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="s-runs">Investigator runs per day</Label>
              <Input id="s-runs" type="number" min={0} max={50} value={runs} onChange={(e) => setRuns(e.target.value)} />
            </div>
          </div>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Face-match thresholds</CardTitle>
          <CardDescription>Cosine similarity to Subject A&apos;s reference photos. Must go down from Certain to Weak.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {BANDS.map((b) => (
              <div key={b} className="space-y-1.5">
                <Label htmlFor={`band-${b}`}>{humanize(b)} ≥</Label>
                <Input
                  id={`band-${b}`}
                  type="number"
                  min={0}
                  max={1}
                  step={0.01}
                  value={bands[b]}
                  onChange={(e) => setBands({ ...bands, [b]: e.target.value })}
                  className="font-mono"
                />
              </div>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            Image fingerprint (PDQ): same image at distance ≤ {s.pdq.match}, re-upload ≤ {s.pdq.near}, hashes below quality{" "}
            {s.pdq.min_quality} ignored. Rules version <span className="font-mono">{s.gate_version}</span>. Scan now cooldown{" "}
            {s.scan_now_cooldown_min} min.
          </p>
        </CardContent>
      </Card>
      <div className="flex items-center gap-3 lg:col-span-2">
        <Button onClick={save} disabled={busy || !dirty}>
          {busy && <LoaderCircle className="animate-spin" />} Save settings
        </Button>
        {saved && !dirty && !msg && <span className="text-sm text-success">Saved.</span>}
        {dirty && !busy && <span className="text-sm text-muted-foreground">Unsaved: {Object.keys(changes).map((k) => humanize(k)).join(", ")}</span>}
        {msg && <span className={msg.ok ? "text-sm text-success" : "text-sm text-destructive"}>{msg.text}</span>}
      </div>
    </div>
  );
}

function Allowlist({ data, onChange }: { data: SettingsResponse; onChange: () => void }) {
  const add = useAction();
  const del = useAction();
  const [form, setForm] = useState({ platform: "", handle: "", domain: "", relationship: "official", note: "" });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Allowlist</CardTitle>
        <CardDescription>Subject A&apos;s own accounts, agency and production houses. The Sifter drops anything from these.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <form
          className="grid gap-2 sm:grid-cols-[1fr_1fr_1fr_9rem_auto]"
          onSubmit={(e) => {
            e.preventDefault();
            const body = Object.fromEntries(Object.entries(form).filter(([, v]) => v.trim()));
            add.run(() => api("/allowlist", body), "Added.").then((ok) => {
              if (ok) {
                setForm({ platform: "", handle: "", domain: "", relationship: form.relationship, note: "" });
                onChange();
              }
            });
          }}
        >
          <Input placeholder="Platform (e.g. instagram)" value={form.platform} onChange={(e) => setForm({ ...form, platform: e.target.value })} aria-label="Platform" />
          <Input placeholder="Handle" value={form.handle} onChange={(e) => setForm({ ...form, handle: e.target.value })} aria-label="Handle" />
          <Input placeholder="or domain" value={form.domain} onChange={(e) => setForm({ ...form, domain: e.target.value })} aria-label="Domain" />
          <Select value={form.relationship} onValueChange={(v) => setForm({ ...form, relationship: v })}>
            <SelectTrigger aria-label="Relationship" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {RELATIONSHIPS.map((r) => (
                <SelectItem key={r} value={r}>
                  {humanize(r)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button type="submit" disabled={add.busy || !(form.handle.trim() || form.domain.trim())}>
            <Plus /> Add
          </Button>
        </form>
        {(add.msg || del.msg) && (
          <p className={(add.msg ?? del.msg)!.ok ? "text-sm text-success" : "text-sm text-destructive"}>{(add.msg ?? del.msg)!.text}</p>
        )}
        {data.allowlist.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Account or site</TableHead>
                <TableHead>Relationship</TableHead>
                <TableHead>Note</TableHead>
                <TableHead>Added</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.allowlist.map((a) => (
                <TableRow key={a.id}>
                  <TableCell>
                    {a.handle_norm ? (
                      <>
                        <span className="text-muted-foreground">{a.platform}</span> @{a.handle_norm}
                      </>
                    ) : (
                      a.domain
                    )}
                  </TableCell>
                  <TableCell>{humanize(a.relationship)}</TableCell>
                  <TableCell className="max-w-56 truncate text-muted-foreground">{a.note ?? ""}</TableCell>
                  <TableCell className="text-xs text-muted-foreground">
                    {a.added_by === "human" ? "by a person" : "at setup"} · {fmtDateTime(a.created_at)}
                  </TableCell>
                  <TableCell className="text-right">
                    <Confirm
                      title="Remove from the allowlist?"
                      description={
                        <>
                          {a.handle_norm ? `${a.platform ?? ""} @${a.handle_norm}` : a.domain} will no longer be skipped. New results from it go
                          through the normal checks and may be flagged.
                        </>
                      }
                      confirmLabel="Remove"
                      destructive
                      onConfirm={() => del.run(() => api("/allowlist/delete", { id: a.id }), "Removed.").then((ok) => ok && onChange())}
                    >
                      <Button variant="ghost" size="icon-sm" aria-label="Remove from allowlist" disabled={del.busy}>
                        <Trash2 />
                      </Button>
                    </Confirm>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground">The allowlist is empty.</p>
        )}
      </CardContent>
    </Card>
  );
}

function Queries({ data, onChange }: { data: SettingsResponse; onChange: () => void }) {
  const now = useNow(30_000);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card>
      <CardHeader>
        <CardTitle>Search queries</CardTitle>
        <CardDescription>
          The Scout rotates through these. Her name is written as {"{name}"} and filled in on the server; it is never stored here.
          Google Lens queries use one of {data.reference_faces} public reference photos.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {error && <p className="mb-2 text-sm text-destructive">{error}</p>}
        {data.queries.length ? (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">On</TableHead>
                <TableHead>Source</TableHead>
                <TableHead>Query</TableHead>
                <TableHead className="text-right">Runs</TableHead>
                <TableHead className="text-right">New items</TableHead>
                <TableHead>Last run</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.queries.map((q) => (
                <TableRow key={q.id}>
                  <TableCell>
                    <Switch
                      size="sm"
                      checked={q.enabled}
                      aria-label="Query enabled"
                      onCheckedChange={(on) =>
                        api("/queries/toggle", { id: q.id, enabled: on }).then(onChange, (e: ApiError) => setError(e.message))
                      }
                    />
                  </TableCell>
                  <TableCell className="text-muted-foreground">{SOURCE_LABEL[q.source as Source] ?? q.source}</TableCell>
                  <TableCell className="max-w-96 truncate font-mono text-xs">{q.template}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{q.runs}</TableCell>
                  <TableCell className="text-right font-mono tabular-nums">{q.new_items}</TableCell>
                  <TableCell className="text-muted-foreground">{fmtAgo(q.last_run_at, now)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        ) : (
          <p className="text-sm text-muted-foreground">No queries yet. The setup script loads them.</p>
        )}
      </CardContent>
    </Card>
  );
}

function DomainClasses({ data }: { data: SettingsResponse }) {
  const [filter, setFilter] = useState("");
  const rows = data.domain_classes.filter((d) => !filter || d.domain.includes(filter.toLowerCase()) || d.class === filter.toLowerCase());
  return (
    <Card>
      <CardHeader>
        <CardTitle>Site types</CardTitle>
        <CardDescription>Known domains by type. The rules use these (for example, news sites always go to review).</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <Input placeholder="Filter by domain or type" value={filter} onChange={(e) => setFilter(e.target.value)} className="max-w-xs" />
        <div className="grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {rows.map((d) => (
            <div key={d.domain} className="flex items-center justify-between gap-2 border-b py-1">
              <span className="truncate">{d.domain}</span>
              <Pill tone={d.class === "adult" || d.class === "scam" ? "bad" : d.class === "news" ? "warn" : "neutral"}>{d.class}</Pill>
            </div>
          ))}
        </div>
        {rows.length === 0 && <p className="text-sm text-muted-foreground">No site types match.</p>}
      </CardContent>
    </Card>
  );
}

export default function SettingsPage() {
  const state = useApi<SettingsResponse>("/settings");
  const [saved, setSaved] = useState(false);
  return (
    <>
      <PageHeader title="Settings" description="Engine switch, budgets, thresholds and the lists the agents work from. Changes are logged in Live activity." />
      <Loadable state={state} rows={6}>
        {(data) => (
          <Tabs defaultValue="engine">
            <div className="mb-4">
            <ScrollTabs>
              <TabsTrigger value="engine">Engine</TabsTrigger>
              <TabsTrigger value="allowlist">Allowlist</TabsTrigger>
              <TabsTrigger value="queries">Queries</TabsTrigger>
              <TabsTrigger value="sources">Sources</TabsTrigger>
              <TabsTrigger value="domains">Site types</TabsTrigger>
            </ScrollTabs>
            </div>
            <TabsContent value="engine">
              <EngineForm
                key={JSON.stringify(data.settings)}
                s={data.settings}
                saved={saved}
                onSaved={(fresh) => {
                  state.replace(fresh);
                  setSaved(true);
                }}
              />
            </TabsContent>
            <TabsContent value="allowlist">
              <Allowlist data={data} onChange={state.reload} />
            </TabsContent>
            <TabsContent value="queries">
              <Queries data={data} onChange={state.reload} />
            </TabsContent>
            <TabsContent value="sources">
              <Card>
                <CardHeader>
                  <CardTitle>Sources and budgets</CardTitle>
                  <CardDescription>Free search quotas. Each source runs on its own cadence and stops at its cap. Switch a source off to stop the Scout using it.</CardDescription>
                </CardHeader>
                <CardContent>
                  <SourcesTable sources={data.sources} onChanged={state.reload} />
                </CardContent>
              </Card>
            </TabsContent>
            <TabsContent value="domains">
              <DomainClasses data={data} />
            </TabsContent>
          </Tabs>
        )}
      </Loadable>
    </>
  );
}
