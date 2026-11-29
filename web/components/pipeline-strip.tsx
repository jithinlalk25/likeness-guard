"use client";

import { ChevronRight } from "lucide-react";
import { AGENTS, KIND_CLASS, PIPELINE } from "@/lib/agents";
import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

/** The agent pipeline in order. Clicking an agent filters by it (when `onSelect` is given). */
export function PipelineStrip({ selected, onSelect }: { selected?: Agent | null; onSelect?: (a: Agent | null) => void }) {
  return (
    <ol className="flex flex-wrap items-center gap-y-2" aria-label="Agent pipeline">
      {PIPELINE.map((a, i) => {
        const info = AGENTS[a];
        const Icon = info.icon;
        const active = selected === a;
        return (
          <li key={a} className="flex items-center">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  disabled={!onSelect}
                  onClick={() => onSelect?.(active ? null : a)}
                  aria-pressed={onSelect ? active : undefined}
                  className={cn(
                    "flex items-center gap-1.5 rounded-full border px-2 py-1 text-xs font-medium transition-colors enabled:hover:bg-muted",
                    active && "border-primary bg-primary/10 text-primary",
                  )}
                >
                  <span className={cn("inline-flex size-5 items-center justify-center rounded-full", KIND_CLASS[info.kind])}>
                    <Icon className="size-3" aria-hidden />
                  </span>
                  {info.name}
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-xs">
                <span className="font-medium">{info.tag}.</span> {info.role}
              </TooltipContent>
            </Tooltip>
            {i < PIPELINE.length - 1 && <ChevronRight className="mx-0.5 size-3.5 text-muted-foreground/60" aria-hidden />}
          </li>
        );
      })}
    </ol>
  );
}

/** Legend for the colours used on agent icons. */
export function KindLegend() {
  const kinds = [
    ["code", "Plain code"],
    ["ml", "Code + image model (in memory)"],
    ["ai", "Claude (AI)"],
    ["person", "Exception queue"],
  ] as const;
  return (
    <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
      {kinds.map(([k, label]) => (
        <span key={k} className="flex items-center gap-1.5">
          <span className={cn("inline-block size-2.5 rounded-full", KIND_CLASS[k])} style={{ outline: "1px solid currentColor", outlineOffset: -1 }} />
          {label}
        </span>
      ))}
    </div>
  );
}
