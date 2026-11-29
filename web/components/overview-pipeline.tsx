"use client";

import { ChevronRight, FileCheck } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { AGENTS, KIND_CLASS } from "@/lib/agents";
import type { Agent, Overview } from "@/lib/types";
import { cn } from "@/lib/utils";

type Step = { agent: Agent | null; count: (o: Overview) => number | undefined; unit: string };

/** Each agent with what waits at its step now: items up to the Clusterer, then cases. */
const STEPS: Step[] = [
  { agent: "scout", count: (o) => o.counts.found_today, unit: "today" },
  { agent: "sifter", count: (o) => o.pipeline && (o.pipeline.items.new ?? 0), unit: "waiting" },
  { agent: "verifier", count: (o) => o.pipeline && (o.pipeline.items.verify ?? 0), unit: "waiting" },
  { agent: "analyst", count: (o) => o.pipeline && (o.pipeline.items.analyze ?? 0), unit: "waiting" },
  { agent: "gatekeeper", count: (o) => o.pipeline && (o.pipeline.items.gate ?? 0), unit: "waiting" },
  { agent: "clusterer", count: (o) => o.pipeline && (o.pipeline.items.cluster ?? 0), unit: "waiting" },
  { agent: "clerk", count: (o) => o.pipeline && (o.pipeline.cases.evidence ?? 0), unit: "cases" },
  { agent: "counsel", count: (o) => o.pipeline && (o.pipeline.cases.draft ?? 0), unit: "cases" },
  { agent: "checker", count: (o) => o.pipeline && (o.pipeline.cases.check ?? 0), unit: "cases" },
  { agent: null, count: (o) => o.counts.staged_cases, unit: "ready" },
];

/** The last step: checked notices ready to file. Filing is switched off until there is a signed mandate. */
const STAGED = { name: "Staged", icon: FileCheck, tag: "Filing off", role: "Checked notices wait here, ready to file. Filing is switched off until there is a signed mandate; the app never sends anything." };

/** The agent pipeline left to right, with live counts. Before an API update without `pipeline`, middle counts show "—". */
export function OverviewPipeline({ o }: { o: Overview }) {
  const workerDown = o.status.worker_ok === false;
  return (
    <ol className="grid grid-cols-2 gap-x-2 gap-y-3 sm:grid-cols-5 lg:flex lg:items-center lg:gap-0" aria-label="Agent pipeline, live counts">
      {STEPS.map((step, i) => {
        const info = step.agent ? AGENTS[step.agent] : STAGED;
        const Icon = info.icon;
        const kind = KIND_CLASS[step.agent ? AGENTS[step.agent].kind : "person"];
        const n = step.count(o);
        const stalled = step.agent === "verifier" && workerDown && !!n;
        return (
          <li key={step.agent ?? "staged"} className="flex min-w-0 items-center lg:flex-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <div
                  tabIndex={0}
                  className="flex min-w-0 flex-1 flex-col items-center gap-1 rounded-md px-1 py-1 text-center outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span className={cn("inline-flex size-6 shrink-0 items-center justify-center rounded-full", kind)}>
                    <Icon className="size-3.5" aria-hidden />
                  </span>
                  <span className="max-w-full truncate text-xs font-medium">{info.name}</span>
                  <span className="max-w-full truncate text-[11px] text-muted-foreground">
                    <span
                      className={cn(
                        "mr-1 font-mono text-base font-semibold tabular-nums",
                        n ? "text-foreground" : "text-muted-foreground/70",
                        stalled && "text-warning",
                      )}
                    >
                      {n === undefined ? "—" : n.toLocaleString("en-US")}
                    </span>
                    {step.unit}
                  </span>
                </div>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">
                <span className="font-medium">{info.tag}.</span> {info.role}
                {stalled && " The image worker is not responding, so image checks are waiting."}
              </TooltipContent>
            </Tooltip>
            {i < STEPS.length - 1 && <ChevronRight className="hidden size-3.5 shrink-0 text-muted-foreground/50 lg:block" aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}
