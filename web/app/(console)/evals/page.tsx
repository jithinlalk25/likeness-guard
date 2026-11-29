"use client";

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Pill } from "@/components/badges";
import { PageHeader } from "@/components/page-header";
import { Loadable } from "@/components/states";
import { SOURCE_LABEL, fmtDateTime, humanize } from "@/lib/format";
import { useApi } from "@/lib/hooks";
import { cn } from "@/lib/utils";
import type { EvalResult, Source } from "@/lib/types";

// Rows are shown exactly as the eval scripts wrote them, in API order. The metrics the design promises
// are matched loosely against "suite/metric"; any that have no row yet are listed after the measured ones as
// targets, so nothing is ever estimated.
type Unit = "ratio" | "seconds" | "usd" | "count";
interface Expected { label: string; method: string; match: RegExp; unit: Unit }

const band = (b: string) => `(^|[^a-z])${b}`; // so "certain" doesn't match "uncertain"
const BANDS = ["certain", "confident", "uncertain", "weak"];

const GROUPS: { suite: string; title: string; description: string; expected: Expected[] }[] = [
  {
    suite: "live",
    title: "Live system",
    description: "Computed from the running system's own records.",
    expected: [
      { label: "Automatic share", method: "Automatic ÷ gated items", match: /^live\/.*(auto|split)/, unit: "ratio" },
      { label: "Detection to staged notice, median", method: "Compared with the 2-hour window", match: /^live\/.*(median|p50)/, unit: "seconds" },
      { label: "Detection to staged notice, p90", method: "Compared with the 2-hour window", match: /^live\/.*p90/, unit: "seconds" },
      { label: "Still online after N days", method: "Share of staged items the Watcher still sees as live", match: /^live\/.*(still|online|live_share|live_after|up_after)/, unit: "ratio" },
      { label: "Claude cost per item", method: "From the call log", match: /cost.*item|item.*cost/, unit: "usd" },
      { label: "Claude cost per case", method: "From the call log", match: /cost.*case|case.*cost/, unit: "usd" },
    ],
  },
  {
    suite: "face",
    title: "Face matching",
    description: "About 50 labelled pairs: Subject A's public photos against look-alikes. Embeddings are deleted after the run.",
    expected: BANDS.flatMap((b) => [
      { label: `Precision, ${b} band`, method: "Share of matches in this band that really are Subject A", match: new RegExp(`^face/.*precision.*${band(b)}|^face/${b}.*precision`), unit: "ratio" as Unit },
      { label: `Recall, ${b} band`, method: "Share of Subject A's photos that reach this band", match: new RegExp(`^face/.*recall.*${band(b)}|^face/${b}.*recall`), unit: "ratio" as Unit },
    ]),
  },
  {
    suite: "pdq",
    title: "Image fingerprint (PDQ)",
    description: "Public, non-sexual photos under crop, resize, re-compress, mirror and text overlay.",
    expected: [{ label: "Match rate at distance ≤ 31", method: "Edited copies still recognised as the same image", match: /^pdq\/.*(match|rate|robust|recall)/, unit: "ratio" }],
  },
  {
    suite: "gate",
    title: "Rules (Gatekeeper)",
    description: "Real items hand-labelled auto, review or ignore, compared with the rules' decision.",
    expected: [{ label: "Agreement with hand labels", method: "Share of items where the rules and the person agree", match: /^gate\/.*(accura|agree)/, unit: "ratio" }],
  },
];

function unitOf(metric: string): Unit {
  const m = metric.toLowerCase();
  if (/_s$|seconds/.test(m)) return "seconds";
  if (/(usd|cost)/.test(m)) return "usd";
  if (/(precision|recall|rate|accura|(^|_)agree|share|pct|split)/.test(m)) return "ratio"; // not "disagreements"
  return "count";
}

/** Seconds as people say them: "45 s", "38 min", "2.4 h", "1.5 d". */
function fmtSeconds(s: number): string {
  if (s <= 120) return `${Math.round(s)} s`;
  if (s < 3600) return `${Math.round(s / 60)} min`;
  if (s < 172_800) return `${(s / 3600).toFixed(1)} h`;
  return `${(s / 86_400).toFixed(1)} d`;
}

function fmtValue(v: number, unit: Unit): string {
  if (unit === "ratio") return v <= 1 ? `${(v * 100).toFixed(1)}%` : `${v.toFixed(1)}%`;
  if (unit === "usd") return v !== 0 && Math.abs(v) < 0.01 ? `$${v.toPrecision(2)}` : `$${v.toFixed(2)}`;
  if (unit === "seconds") return fmtSeconds(v);
  return Number.isInteger(v) ? v.toLocaleString("en-IN") : v.toFixed(3);
}

/** "items_found_serper_web" → "Items found: Google web"; unit suffixes are dropped (the value shows the unit). */
function metricLabel(m: string): string {
  const base = m.replace(/_(s|usd|pct)$/, "").replace(/^llm_/, "ai_");
  // Longest key first, so "brightdata_lens" wins over "lens".
  const src = Object.keys(SOURCE_LABEL).sort((a, b) => b.length - a.length).find((k) => base.endsWith(`_${k}`));
  if (src) return `${humanize(base.slice(0, -src.length - 1))}: ${SOURCE_LABEL[src as Source]}`;
  return humanize(base).replace(/^Ai /, "AI ");
}

/** A null value's note reads "not yet measured: <why>"; show only the why. */
const whyNotMeasured = (notes: string | null) => notes?.replace(/^not yet measured:\s*/i, "") || null;

function NotMeasured({ target = false }: { target?: boolean }) {
  return (
    <Pill tone="neutral" title={target ? "No result yet. Listed as a target, never as a number." : "Not measured yet."}>
      {target ? "Not yet measured · target" : "Not yet measured"}
    </Pill>
  );
}

interface Line { key: string; label: string; note: string | null; row?: EvalResult; unit: Unit; target?: boolean }

function MetricRow({ line }: { line: Line }) {
  const { label, note, row, unit, target } = line;
  const v = row?.value ?? null;
  return (
    <div className="flex break-inside-avoid items-start justify-between gap-4 border-b py-2">
      <div className="min-w-0">
        <p>{label}</p>
        {note && <p className="text-xs text-muted-foreground">{note}</p>}
      </div>
      <div className="flex shrink-0 items-baseline gap-3 text-right">
        {v === null ? <NotMeasured target={target} /> : <span className="font-mono font-medium tabular-nums">{fmtValue(v, unit)}</span>}
        <span className="w-14 font-mono text-xs text-muted-foreground tabular-nums" title="Sample size">
          {v === null ? "—" : `n ${row?.n ?? "—"}`}
        </span>
      </div>
    </div>
  );
}

function SuiteCard({ title, description, lines, computedAt }: { title: string; description: string; lines: Line[]; computedAt?: string }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>
          {description}
          {computedAt ? ` Last run ${fmtDateTime(computedAt)}.` : " Not run yet."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className={cn("gap-10 text-sm", lines.length > 3 && "columns-2")}>
          {lines.map((l) => (
            <MetricRow key={l.key} line={l} />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function linesFor(rows: EvalResult[], expected: Expected[]): Line[] {
  const used = new Set<number>(); // expected entries already matched
  const lines: Line[] = rows.map((r) => {
    const k = `${r.suite}/${r.metric}`.toLowerCase();
    const i = expected.findIndex((e, j) => !used.has(j) && e.match.test(k));
    if (i >= 0) used.add(i);
    const e = i >= 0 ? expected[i] : undefined;
    const note = r.value === null ? whyNotMeasured(r.notes) ?? e?.method ?? null : r.notes || e?.method || null;
    return { key: `r${r.id}`, label: e?.label ?? metricLabel(r.metric), note, row: r, unit: e?.unit ?? unitOf(r.metric) };
  });
  expected.forEach((e, j) => {
    if (!used.has(j)) lines.push({ key: `t${j}`, label: e.label, note: e.method, unit: e.unit, target: true });
  });
  return lines;
}

/** The few numbers worth reading first. A tile is left out when its metric has no value. */
function Headlines({ results }: { results: EvalResult[] }) {
  const v = (suite: string, metric: string) => results.find((r) => r.suite === suite && r.metric === metric && r.value !== null);
  const tiles: { value: string; label: string; note: string }[] = [];
  const p = v("face", "precision_certain"), r = v("face", "recall_certain");
  if (p && r)
    tiles.push({
      value: `${fmtValue(p.value!, "ratio").replace(".0", "")} / ${fmtValue(r.value!, "ratio").replace(".0", "")}`,
      label: "Face match precision / recall",
      note: `at the "certain" band (0.60+): ${r.n} photos of Subject A, ${v("face", "false_positive_rate_certain")?.n ?? "?"} of look-alikes`,
    });
  const lo = v("face", "sim_positive_min"), hi = v("face", "sim_negative_max");
  if (lo && hi)
    tiles.push({ value: `${lo.value!.toFixed(2)} vs ${hi.value!.toFixed(2)}`, label: "Clear gap between her and look-alikes", note: "her lowest score vs the highest look-alike score" });
  const t = v("live", "time_to_staged_median_s");
  if (t) tiles.push({ value: fmtSeconds(t.value!), label: "Detection to staged notice, median", note: `autonomous cases, n ${t.n}` });
  const c = v("live", "cost_per_case_usd");
  if (c) tiles.push({ value: fmtValue(c.value!, "usd"), label: "Claude cost per case", note: `from the call log, n ${c.n}` });
  if (!tiles.length) return null;
  return (
    <div className="grid grid-cols-4 gap-3">
      {tiles.map((t) => (
        <Card key={t.label} size="sm">
          <CardContent className="space-y-1">
            <p className="font-mono text-2xl font-semibold tabular-nums">{t.value}</p>
            <p className="text-sm font-medium">{t.label}</p>
            <p className="text-xs text-muted-foreground">{t.note}</p>
          </CardContent>
        </Card>
      ))}
    </div>
  );
}

function EvalsBody({ results }: { results: EvalResult[] }) {
  const latest = (rows: EvalResult[]) => rows.map((r) => r.computed_at).sort().at(-1);
  const measured = results.filter((r) => r.value !== null).length;
  const otherSuites = [...new Set(results.map((r) => r.suite))].filter((s) => !GROUPS.some((g) => g.suite === s));

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {measured ? `${measured} measured ${measured === 1 ? "value" : "values"}.` : "Nothing measured yet."} Anything not measured
        says so; no number on this page is estimated.
      </p>
      <Headlines results={results} />
      <div className="space-y-4">
        {GROUPS.map((g) => {
          const rows = results.filter((r) => r.suite === g.suite);
          return <SuiteCard key={g.suite} title={g.title} description={g.description} lines={linesFor(rows, g.expected)} computedAt={latest(rows)} />;
        })}
        {otherSuites.map((s) => {
          const rows = results.filter((r) => r.suite === s);
          return <SuiteCard key={s} title={humanize(s)} description="Additional measurements." lines={linesFor(rows, [])} computedAt={latest(rows)} />;
        })}
      </div>
    </div>
  );
}

export default function EvalsPage() {
  const state = useApi<{ results: EvalResult[] }>("/evals");
  return (
    <>
      <PageHeader
        title="Evals"
        description="How well the system works, measured: face-match precision and recall, image-fingerprint robustness, rule accuracy, speed and cost. Each number shows its sample size."
      />
      <Loadable state={state} rows={6}>
        {({ results }) => <EvalsBody results={results} />}
      </Loadable>
    </>
  );
}
