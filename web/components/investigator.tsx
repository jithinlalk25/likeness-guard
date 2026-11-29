"use client";

import { useEffect, useState } from "react";
import { LoaderCircle, Telescope } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AgentBlock } from "@/components/item-parts";
import { Pill } from "@/components/badges";
import { api, ApiError } from "@/lib/api";
import { DECISION_LABEL, fmtDateTime, fmtUsd, humanize, modelLabel } from "@/lib/format";
import type { InvestigatorReport } from "@/lib/types";

function errorText(e: ApiError): string {
  switch (e.code) {
    case "investigator_limit":
      return "Today's Investigator runs are used up. It resets at midnight IST.";
    case "ai_paused":
      return "AI budget paused for today, so the Investigator can't run.";
    case "not_built":
      return "The Investigator isn't deployed yet.";
    default:
      return e.message;
  }
}

type Step = InvestigatorReport["steps"][number];

/** A step's tool input as fields. The stored input is JSON cut to 160 characters, so it may not parse. */
function stepInput(raw: string | null | undefined): Record<string, string> {
  if (!raw) return {};
  try {
    const o: unknown = JSON.parse(raw);
    if (o && typeof o === "object" && !Array.isArray(o)) {
      return Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]));
    }
  } catch {
    // cut short: read the string fields that are there
  }
  const out: Record<string, string> = {};
  for (const m of raw.matchAll(/"(\w+)"\s*:\s*"((?:[^"\\]|\\.)*)/g)) out[m[1]] = m[2];
  return out;
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

/** One research step in plain words, e.g. "Looked up who registered example.in". */
function describeStep(step: Step): string {
  const input = stepInput(step.input);
  switch (step.tool) {
    case "get_case":
      return "Opened the case facts";
    case "search_web": {
      const q = input.query?.replace(/\{name\}/gi, "Subject A").trim();
      return q ? `Searched the web for “${q}”` : "Searched the web";
    }
    case "fetch_page_text": {
      const t = input.target?.trim() ?? "";
      if (t === "item") return "Read the page text of this item";
      if (/^r\d+$/i.test(t)) return `Read the page text of search result ${t.slice(1)}`;
      const host = hostOf(t);
      return host ? `Read the page text on ${host}` : "Read the page text";
    }
    case "rdap_lookup":
      return input.domain ? `Looked up who registered ${input.domain}` : "Looked up who registered the domain";
    default:
      return humanize(step.tool);
  }
}

export function InvestigatorReportView({ report }: { report: InvestigatorReport }) {
  const reasons = report.reasons ?? [];
  const steps = report.steps ?? [];
  return (
    <div className="space-y-2 text-sm">
      <div className="flex flex-wrap items-center gap-1">
        <Pill tone="ai">Recommends: {DECISION_LABEL[report.recommendation] ?? humanize(report.recommendation)}</Pill>
        {report.confidence && <Pill>{report.confidence} confidence</Pill>}
      </div>
      {report.summary && <p>{report.summary}</p>}
      {reasons.length > 0 && (
        <ul className="list-disc space-y-0.5 pl-5">
          {reasons.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
      )}
      {steps.length > 0 && (
        <details open>
          <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
            Research steps ({steps.length} tool {steps.length === 1 ? "call" : "calls"})
          </summary>
          <ol className="mt-1.5 space-y-2 border-l pl-3">
            {steps.map((s, i) => (
              <li key={i}>
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-medium [overflow-wrap:anywhere]">{describeStep(s)}</span>
                  <span className="font-mono text-[0.7rem] text-muted-foreground">{s.tool}</span>
                </p>
                {s.result_summary && s.tool !== "get_case" && <p className="text-xs text-muted-foreground">{s.result_summary}</p>}
              </li>
            ))}
          </ol>
        </details>
      )}
      <p className="text-xs text-muted-foreground">
        {modelLabel(report.model)} · {fmtUsd(report.cost_usd, 3)} · {fmtDateTime(report.ran_at)} · read-only tools.
      </p>
    </div>
  );
}

/** "Ask Investigator": a synchronous call that can take up to ~90 s. */
export function InvestigatorPanel({
  taskId, report, onReport,
}: { taskId: string; report: InvestigatorReport | null; onReport: (r: InvestigatorReport) => void }) {
  const [busySince, setBusySince] = useState<number | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (busySince === null) return;
    const id = window.setInterval(() => setElapsed(Math.round((Date.now() - busySince) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [busySince]);

  function run() {
    setBusySince(Date.now());
    setElapsed(0);
    setError(null);
    api<{ report: InvestigatorReport }>("/review/investigate", { task_id: taskId })
      .then(
        (r) => onReport(r.report),
        (e: ApiError) => setError(errorText(e)),
      )
      .finally(() => setBusySince(null));
  }

  return (
    <AgentBlock agent="investigator" title="Investigator">
      {report ? (
        <InvestigatorReportView report={report} />
      ) : busySince !== null ? (
        <div className="flex items-start gap-2 text-sm">
          <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin text-ai" aria-hidden />
          <div>
            <p className="font-medium">Researching… {elapsed}s</p>
            <p className="text-xs text-muted-foreground">
              Searching the web, reading the page and checking domain records with read-only tools (up to 4 rounds, about a minute).
            </p>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-sm text-muted-foreground">
            An AI agent with read-only tools researches this item and recommends a decision with reasons. You still decide.
          </p>
          <Button size="sm" variant="outline" onClick={run}>
            <Telescope /> Ask Investigator
          </Button>
          {error && <p className="text-sm text-destructive">{error}</p>}
        </div>
      )}
    </AgentBlock>
  );
}
