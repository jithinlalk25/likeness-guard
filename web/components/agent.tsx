import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { KIND_CLASS, agentInfo } from "@/lib/agents";
import { cn } from "@/lib/utils";

/** Round icon for an agent, coloured by kind (AI, ML, code, person). */
export function AgentIcon({ agent, className }: { agent: string; className?: string }) {
  const info = agentInfo(agent);
  const Icon = info.icon;
  return (
    <span className={cn("inline-flex size-8 shrink-0 items-center justify-center rounded-full", KIND_CLASS[info.kind], className)}>
      <Icon className="size-4" aria-hidden />
    </span>
  );
}

/** "Code", "AI · Haiku", … */
export function KindTag({ agent, className }: { agent: string; className?: string }) {
  const info = agentInfo(agent);
  if (!info.tag) return null;
  return (
    <span className={cn("rounded px-1.5 py-px text-[0.7rem] font-medium whitespace-nowrap", KIND_CLASS[info.kind], className)}>
      {info.tag}
    </span>
  );
}

/** Agent name with its role in a tooltip. */
export function AgentName({ agent, className }: { agent: string; className?: string }) {
  const info = agentInfo(agent);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("cursor-help font-medium underline decoration-dotted decoration-muted-foreground/40 underline-offset-4", className)}>
          {info.name}
        </span>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">{info.role}</TooltipContent>
    </Tooltip>
  );
}
