"use client";

import { useState } from "react";
import { Activity, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { AgentIcon } from "@/components/agent";
import { EventList, useEventFeed } from "@/components/event-feed";
import { PageHeader } from "@/components/page-header";
import { KindLegend, PipelineStrip } from "@/components/pipeline-strip";
import { EmptyState, ErrorState, LoadingRows } from "@/components/states";
import { AGENTS } from "@/lib/agents";
import type { Agent } from "@/lib/types";
import { cn } from "@/lib/utils";

const OTHERS: Agent[] = ["investigator", "human", "system", "setup"];

export default function ActivityPage() {
  const [agent, setAgent] = useState<Agent | null>(null);
  const [detail, setDetail] = useState(false);
  const feed = useEventFeed({ agent: agent ?? undefined, limit: 50, detail });

  return (
    <>
      <PageHeader
        title="Live activity"
        description="Every step every agent takes, with its reason, newest first. Updates every 15 seconds while this tab is open."
      />
      <Card size="sm" className="mb-4">
        <CardContent className="space-y-3">
          <PipelineStrip selected={agent} onSelect={setAgent} />
          <div className="flex flex-wrap items-center gap-2">
            {OTHERS.map((a) => (
              <button
                key={a}
                type="button"
                onClick={() => setAgent(agent === a ? null : a)}
                aria-pressed={agent === a}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border py-0.5 pr-2 pl-0.5 text-xs font-medium hover:bg-muted",
                  agent === a && "border-primary bg-primary/10 text-primary",
                )}
              >
                <AgentIcon agent={a} className="size-5 [&_svg]:size-3" />
                {AGENTS[a].name}
              </button>
            ))}
            {agent && (
              <Button variant="ghost" size="xs" onClick={() => setAgent(null)}>
                Show all agents
              </Button>
            )}
            <KindLegend />
            <div className="ml-auto flex items-center gap-2">
              <Switch id="detail" size="sm" checked={detail} onCheckedChange={setDetail} />
              <Label htmlFor="detail" className="text-xs font-normal text-muted-foreground">
                Show per-item steps
              </Label>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent>
          {feed.events ? (
            feed.events.length ? (
              <>
                <EventList events={feed.events} />
                {feed.hasMore && (
                  <div className="flex justify-center pt-3">
                    <Button variant="outline" size="sm" onClick={feed.loadOlder} disabled={feed.loadingOlder}>
                      {feed.loadingOlder && <LoaderCircle className="animate-spin" />} Load older
                    </Button>
                  </div>
                )}
              </>
            ) : (
              <EmptyState icon={Activity} title={agent ? `No activity from ${AGENTS[agent].name} yet` : "No activity yet"}>
                Events appear here as soon as the engine runs: searches, checks, verdicts, cases and drafts, each with a short reason.
              </EmptyState>
            )
          ) : feed.error ? (
            <ErrorState error={feed.error} onRetry={feed.retry} />
          ) : (
            <LoadingRows rows={8} />
          )}
        </CardContent>
      </Card>
    </>
  );
}
