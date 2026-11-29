import { Siren, UserRound } from "lucide-react";
import { AgentIcon, KindTag } from "@/components/agent";
import { CategoryBadge, FaceBadge, LiveBadge, NsfwBadge, PdqBadge, Pill, RouteBadge, TagBadges } from "@/components/badges";
import type { AnalystVerdict, ItemDetail, ItemSummary } from "@/lib/types";
import { gateVersionLabel, recommendationLabel } from "@/lib/format";
import { cn } from "@/lib/utils";

/** The numeric signals for one item, as badges. */
export function ItemScores({ item, className }: { item: ItemSummary; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-center gap-1", className)}>
      <FaceBadge band={item.face_band} sim={item.face_sim} />
      <PdqBadge dist={item.pdq_match_dist} />
      <NsfwBadge label={item.nsfw_label} />
      {item.other_faces !== null && item.other_faces > 0 && (
        <Pill tone="warn" title="Other people's faces in the image">
          <UserRound /> +{item.other_faces} other {item.other_faces === 1 ? "face" : "faces"}
        </Pill>
      )}
      {item.name_match && <Pill tone="info" title="The page text mentions Subject A by name">Name match</Pill>}
      <LiveBadge state={item.live_state} />
      <TagBadges tags={item.live_state === "down" ? item.tags?.filter((t) => t !== "taken_down") : item.tags} />
    </div>
  );
}

const FLAGS: [keyof AnalystVerdict, string][] = [
  ["claims_official", "Claims to be official"],
  ["first_person_bio", "Writes as Subject A"],
  ["is_news", "News"],
  ["is_parody_or_fan", "Parody or fan"],
  ["is_commentary", "Commentary"],
  ["minor_risk", "Possible minor"],
];

/** A small labelled block attributed to one agent. */
export function AgentBlock({ agent, title, children, className }: { agent: string; title: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("rounded-lg border p-3", className)}>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <AgentIcon agent={agent} className="size-6 [&_svg]:size-3.5" />
        <span className="text-sm font-medium">{title}</span>
        <KindTag agent={agent} />
      </div>
      {children}
    </div>
  );
}

export function AnalystVerdictView({ verdict }: { verdict: AnalystVerdict | null }) {
  return (
    <AgentBlock agent="analyst" title="Analyst's verdict">
      {!verdict ? (
        <p className="text-sm text-muted-foreground">Not analysed yet.</p>
      ) : (
        <div className="space-y-2 text-sm">
          <div className="flex flex-wrap items-center gap-1">
            <CategoryBadge category={verdict.category} />
            <Pill tone={verdict.recommendation === "approve" ? "good" : verdict.recommendation === "escalate" ? "warn" : "neutral"}>
              Recommends: {recommendationLabel(verdict.recommendation)}
            </Pill>
            <Pill>{verdict.confidence} confidence</Pill>
            {FLAGS.filter(([k]) => verdict[k] === true)
              .filter(([k]) => !(k === "is_news" && verdict.category === "news") && !(k === "is_parody_or_fan" && verdict.category === "fan_or_parody"))
              .map(([k, label]) => (
              <Pill key={k} tone={k === "minor_risk" ? "bad" : "info"}>
                {label}
              </Pill>
            ))}
          </div>
          {verdict.reasons.length > 0 && (
            <ul className="list-disc space-y-0.5 pl-5">
              {verdict.reasons.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">Read the page text and the scores only. It never sees the image.</p>
        </div>
      )}
    </AgentBlock>
  );
}

export function RulesView({ item }: { item: ItemDetail }) {
  return (
    <AgentBlock agent="gatekeeper" title="Gatekeeper's decision">
      <div className="space-y-2 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <RouteBadge route={item.route} />
          {item.gate_version && <span className="text-xs text-muted-foreground">{gateVersionLabel(item.gate_version)}</span>}
        </div>
        {item.rules_fired.length > 0 ? (
          <ul className="space-y-1">
            {item.rules_fired.map((code, i) => (
              <li key={code + i} className="flex gap-2">
                <span className="w-9 shrink-0 font-mono text-xs leading-5 text-muted-foreground">{code}</span>
                <span>{item.rules_text[i] ?? code}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-muted-foreground">No rules have run yet.</p>
        )}
        <p className="text-xs text-muted-foreground">Plain code decides. Only code can make an item automatic.</p>
      </div>
    </AgentBlock>
  );
}

export function MinorStopNotice() {
  return (
    <div role="alert" className="flex gap-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-sm">
      <Siren className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden />
      <div>
        <p className="font-medium text-destructive">Possible minor: processing stopped</p>
        <p>
          Only the link is kept. Report it to the NCMEC CyberTipline (report.cybertip.org) or India&apos;s National Cyber Crime
          Reporting Portal (cybercrime.gov.in).
        </p>
      </div>
    </div>
  );
}
