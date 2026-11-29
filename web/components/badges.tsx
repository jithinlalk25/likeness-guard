import { Badge } from "@/components/ui/badge";
import {
  CASE_STAGE_LABEL, CATEGORY_LABEL, FACE_BAND_LABEL, ITEM_STAGE_LABEL, ROUTE_LABEL, fmtNum,
} from "@/lib/format";
import type { CaseStage, Category, FaceBand, ItemStage, LiveState, NsfwLabel, Route } from "@/lib/types";
import { cn } from "@/lib/utils";

// Tone classes: one quiet palette shared by every status badge.
const TONE = {
  neutral: "border-border bg-muted/60 text-muted-foreground",
  info: "border-primary/25 bg-primary/10 text-primary",
  good: "border-success/30 bg-success/10 text-success",
  warn: "border-warning/30 bg-warning/10 text-warning",
  bad: "border-destructive/30 bg-destructive/10 text-destructive",
  ai: "border-ai/30 bg-ai/10 text-ai",
} as const;
type Tone = keyof typeof TONE;

export function Pill({ tone = "neutral", className, children, title }: { tone?: Tone; className?: string; children: React.ReactNode; title?: string }) {
  return (
    <Badge variant="outline" title={title} className={cn(TONE[tone], className)}>
      {children}
    </Badge>
  );
}

const ROUTE_TONE: Record<Route, Tone> = { auto: "good", review: "warn", ignore: "neutral", minor_stop: "bad" };
export function RouteBadge({ route }: { route: Route | null }) {
  if (!route) return <Pill>Not gated</Pill>;
  return <Pill tone={ROUTE_TONE[route]}>{ROUTE_LABEL[route]}</Pill>;
}

const ITEM_STAGE_TONE: Record<ItemStage, Tone> = {
  new: "info", verify: "info", analyze: "info", gate: "info", cluster: "info", done: "neutral", dropped: "neutral", error: "bad",
};
export function ItemStageBadge({ stage }: { stage: ItemStage }) {
  return <Pill tone={ITEM_STAGE_TONE[stage]}>{ITEM_STAGE_LABEL[stage] ?? stage}</Pill>;
}

const CASE_STAGE_TONE: Record<CaseStage, Tone> = {
  evidence: "info", draft: "info", check: "info", staged: "good", review: "warn", removed: "neutral", closed: "neutral",
};
export function CaseStageBadge({ stage }: { stage: CaseStage }) {
  return <Pill tone={CASE_STAGE_TONE[stage]}>{CASE_STAGE_LABEL[stage] ?? stage}</Pill>;
}

const SEVERE: Category[] = ["morph", "ncii", "synthetic_ncii", "scam_ad", "impersonation"];
export function CategoryBadge({ category }: { category: Category | null }) {
  if (!category) return <Pill>Not analysed</Pill>;
  return <Pill tone={SEVERE.includes(category) ? "bad" : "neutral"}>{CATEGORY_LABEL[category] ?? category}</Pill>;
}

const BAND_TONE: Record<FaceBand, Tone> = { certain: "good", confident: "good", uncertain: "warn", weak: "warn", none: "neutral" };
export function FaceBadge({ band, sim }: { band: FaceBand | null; sim?: number | null }) {
  if (!band) return <Pill title="No face check yet">Face —</Pill>;
  return (
    <Pill tone={BAND_TONE[band]} title="Face match against Subject A's reference photos (cosine similarity)">
      Face {FACE_BAND_LABEL[band].toLowerCase()}
      {sim !== null && sim !== undefined && <span className="font-mono">{fmtNum(sim)}</span>}
    </Pill>
  );
}

export function PdqBadge({ dist }: { dist: number | null }) {
  if (dist === null) return null;
  const tone: Tone = dist <= 10 ? "good" : dist <= 31 ? "info" : "neutral";
  const label = dist <= 10 ? "Re-upload" : dist <= 31 ? "Image match" : "No image match";
  return (
    <Pill tone={tone} title="PDQ image fingerprint distance to a known copy (0 = identical, ≤ 31 = same image)">
      {label} <span className="font-mono">{dist}</span>
    </Pill>
  );
}

export function NsfwBadge({ label }: { label: NsfwLabel | null }) {
  if (!label) return null;
  const tone: Tone = label === "safe" ? "neutral" : label === "suggestive" ? "warn" : "bad";
  const text = label === "safe" ? "Not explicit" : label === "suggestive" ? "Suggestive" : "Explicit";
  return <Pill tone={tone} title="Image classifier label (computed in memory, image not stored)">{text}</Pill>;
}

const TAGS: Record<string, { label: string; tone: Tone; title: string }> = {
  likeness_model: { label: "Likeness model", tone: "bad", title: "A model trained to reproduce Subject A's likeness" },
  voice_model: { label: "Voice clone", tone: "bad", title: "A model that imitates Subject A's voice" },
  partial_match: { label: "Partial image match", tone: "info", title: "A reverse-image search found part of a reference photo here" },
  full_match: { label: "Exact image match", tone: "info", title: "A reverse-image search found a reference photo here" },
  news_lead: { label: "News lead", tone: "neutral", title: "Found through news coverage; may point to the original" },
  taken_down: { label: "Taken down", tone: "good", title: "The page no longer shows the content" },
  redirected: { label: "Redirects", tone: "neutral", title: "The link redirects elsewhere" },
};

/** Small badges for an item's finder tags. Unknown tags are shown as plain words. */
export function TagBadges({ tags }: { tags?: string[] }) {
  if (!tags?.length) return null;
  return (
    <>
      {tags.map((t) => {
        const k = TAGS[t];
        return (
          <Pill key={t} tone={k?.tone ?? "neutral"} title={k?.title}>
            {k?.label ?? t.replace(/_/g, " ")}
          </Pill>
        );
      })}
    </>
  );
}

export function LiveBadge({ state }: { state: LiveState }) {
  if (state === "live") return <Pill tone="bad">Still online</Pill>;
  if (state === "down") return <Pill tone="good">Taken down</Pill>;
  return <Pill>Not checked</Pill>;
}
