// Gatekeeper: decides auto / review / ignore / minor_stop for one item.
// Pure function, no I/O. Code decides; the AI verdict is one input and can only add review flags.
// Rule table: docs/gate.md. Order matters and is tested in gate_test.ts.

import type { Category, DomainClass, FaceBand, NsfwLabel, Route } from "./types.ts";
export type { Category, DomainClass, FaceBand, NsfwLabel, Route };

export const CATEGORIES: Category[] = [
  "impersonation", "scam_ad", "morph", "ncii", "synthetic_ncii",
  "news", "fan_or_parody", "unrelated", "unknown",
];
export const INTIMATE: Category[] = ["morph", "ncii", "synthetic_ncii"];
/** Categories with no harm in themselves (R2d). */
export const LOW_HARM: Category[] = ["news", "fan_or_parody", "unrelated", "unknown"];
/** Source tags that mark an AI model of a likeness or voice (no image to match). */
export const AI_MODEL_TAGS = ["likeness_model", "voice_model"];
export const hasAiModelTag = (tags: string[] | null | undefined) => (tags ?? []).some((t) => AI_MODEL_TAGS.includes(t));

/** The Analyst's structured output. */
export interface LlmVerdict {
  category: Category;
  is_news: boolean;
  is_parody_or_fan: boolean;
  is_commentary: boolean;
  minor_risk: boolean;
  first_person_bio: boolean;
  claims_official: boolean;
  recommendation: "approve" | "escalate" | "reject";
  confidence: "high" | "medium" | "low";
  reasons: string[];
}

export interface GateInput {
  allowlisted: boolean; // account (platform + handle) or domain is on the allowlist
  face_band: FaceBand; // best face match against the reference set
  pdq_match: boolean; // PDQ distance <= match threshold to any clustered item (quality checked)
  pdq_confirmed_match: boolean; // ... and that item's case is confirmed
  name_match: boolean;
  /** A full name variant in the title, URL or snippet (findsName), not page text or a name part. Used by A5. */
  name_in_listing?: boolean;
  /** Source labels from scan (item.tags), e.g. likeness_model, voice_model. Labels only: rules below decide. */
  tags?: string[];
  domain_class: DomainClass | null; // null = not classified (treated as unknown)
  platform: string | null;
  nsfw_label: NsfwLabel | null; // null = no image checked
  other_faces: number; // faces in the image other than the best match
  llm: LlmVerdict | null; // null = Analyst skipped, refused or failed
  has_route: boolean; // routesFor(category, platform) is non-empty
}

export interface GateConfig {
  gate_version: string;
}

export interface GateResult {
  route: Route;
  rules_fired: string[];
  gate_version: string;
  llm_code_disagreement: boolean;
}

/** Plain-language label per rule code (shown in the UI and in event messages). */
export const RULE_LABELS: Record<string, string> = {
  R0: "allowlisted account or domain",
  R1: "possible minor",
  R2: "no identity signal",
  R2b: "unrelated, weak or no face match",
  R2c: "likely legitimate news or fan content",
  R2d: "no face match and no sign of harm",
  R3: "news",
  R4: "parody, fan or commentary",
  R5: "weak face match",
  R6: "AI unsure",
  R7: "no legal route fits",
  A1: "known re-upload",
  A2: "clear impersonation",
  A3: "scam ad with certain face match",
  A4: "clear-cut intimate image",
  R8: "adult site without her name",
  R9: "AI model of a likeness or voice",
  A5: "adult site naming Subject A",
  R99: "default: exception queue",
};

/** One plain sentence per rule code for the dashboard: why the item was held or routed. */
export const RULE_HELP: Record<string, string> = {
  R0: "The account or domain is on the allowlist (Subject A's own or a trusted partner), so it is ignored.",
  R1: "Something suggests a person under 18 may be involved, so processing stopped; report it to NCMEC CyberTipline or cybercrime.gov.in.",
  R2: "No face match, no image-hash match and no name match, so nothing links this item to Subject A.",
  R2b: "The AI found it unrelated to Subject A and the face match is weak or absent, so it is ignored.",
  R2c: "The AI judged it legitimate news or fan content with no sign of abuse, so it is kept on record without action; it can still be sent to the exception queue.",
  R2d: "The face match is weak or absent, the image is not sexual, and the AI saw no harm, so it is kept on record without action.",
  R3: "News site or news story. Reporting is usually legitimate, so it goes to the exception queue.",
  R4: "Looks like parody, fan content or commentary, which can be lawful, so it goes to the exception queue.",
  R5: "The face match is weak and there is no image-hash match, so identity isn't certain.",
  R6: "The AI wasn't confident enough to approve on its own.",
  R7: "No legal route fits this kind of content on this platform.",
  A1: "A near-identical copy of an image already in a confirmed case.",
  A2: "Clear impersonation: name match, strong face match, speaks as Subject A and claims to be official.",
  A3: "Scam ad using Subject A's likeness, with a certain face match.",
  A4: "Clear-cut intimate image: sexual NSFW label, certain face match, nobody else in the picture.",
  R8: "A known adult site, but her full name is not in the title, URL or snippet, so it goes to the exception queue.",
  R9: "A published AI model of a person's likeness or voice, found by name; there is no image to match, so it goes to the exception queue.",
  A5: "A known adult site presents this page as Subject A by name, which is abusive by default; the image is not checked.",
  R99: "None of the automatic rules fit cleanly, so it goes to the exception queue.",
};

const BAND_RANK: Record<FaceBand, number> = { none: 0, weak: 1, uncertain: 2, confident: 3, certain: 4 };

/** true when band a is at least band b. */
export function bandAtLeast(a: FaceBand, b: FaceBand): boolean {
  return BAND_RANK[a] >= BAND_RANK[b];
}

/** Face band from a cosine similarity and the thresholds in settings.face_bands. */
export function faceBand(
  sim: number | null | undefined,
  t: { certain: number; confident: number; uncertain: number; weak: number },
): FaceBand {
  if (sim == null || Number.isNaN(sim)) return "none";
  if (sim >= t.certain) return "certain";
  if (sim >= t.confident) return "confident";
  if (sim >= t.uncertain) return "uncertain";
  if (sim >= t.weak) return "weak";
  return "none";
}

/**
 * Rule order. R1 (possible minor) comes before R0 (allowlist): a possible minor is a hard
 * stop even on an allowlisted account or domain. Everything else follows the rule table in docs/gate.md.
 */
export function gate(input: GateInput, cfg: GateConfig): GateResult {
  const llm = input.llm;
  const done = (route: Route, rules: string[]): GateResult => ({
    route,
    rules_fired: rules,
    gate_version: cfg.gate_version,
    llm_code_disagreement: !!llm && llm.recommendation === "approve" && llm.confidence === "high" &&
      (route === "review" || route === "ignore"),
  });

  if (llm?.minor_risk) return done("minor_stop", ["R1"]);
  if (input.allowlisted) return done("ignore", ["R0"]);

  // A5 (g4): a known adult site that presents the page as Subject A by full name is abusive by default,
  // with no face check (the Verifier never fetches adult-site images). It needs an Analyst verdict, so
  // R1 above has had its say on minor risk; review flags such as R6 do not block it.
  const adult = input.domain_class === "adult";
  // g5: AI likeness or voice models (e.g. Hugging Face, Fish Audio) have no image to face-match, so
  // the identity rules must not ignore them; R9 sends them to the exception queue.
  const aiModel = hasAiModelTag(input.tags);
  // g6: A5 also needs the Analyst to read the page as intimate (or be unable to tell). An adult page the
  // AI calls unrelated, news or fan content goes to the exception queue instead (R8 or the usual review flags).
  if (adult && input.name_in_listing && llm && (INTIMATE.includes(llm.category) || llm.category === "unknown")) {
    return done("auto", ["A5"]);
  }

  const faceWeakOrNone = !bandAtLeast(input.face_band, "uncertain");
  // Adult-site items are never ignored by the identity rules (their images are not checked): R8 sends them to review.
  const identityRules = !adult && !aiModel;
  if (identityRules && input.face_band === "none" && !input.pdq_match && !input.name_match) return done("ignore", ["R2"]);
  // R2b (g6): also an uncertain face when the AI rejects it as unrelated.
  if (
    identityRules && llm?.category === "unrelated" &&
    (faceWeakOrNone || (input.face_band === "uncertain" && llm.recommendation === "reject"))
  ) return done("ignore", ["R2b"]);
  // R2c (g3): like R2b, a narrow case where the AI's verdict can lead to ignore. Every other signal
  // must agree: no sexual image, not an adult domain, not a copy of an image already in a case.
  // g6: "suggestive" no longer blocks it (NudeNet labels about half of ordinary red-carpet photos so).
  if (
    llm && (llm.category === "news" || llm.category === "fan_or_parody") &&
    llm.recommendation === "reject" && (llm.confidence === "high" || llm.confidence === "medium") &&
    !llm.minor_risk && input.nsfw_label !== "sexual" &&
    input.domain_class !== "adult" && !input.pdq_match && !aiModel
  ) return done("ignore", ["R2c"]);
  // R2d (g6): weak or no face, no image-hash match, no sexual image, not a scam domain, and the AI found
  // no harmful category and did not approve. Nothing ties the item to Subject A beyond her name.
  if (
    identityRules && faceWeakOrNone && !input.pdq_match && llm && LOW_HARM.includes(llm.category) &&
    llm.recommendation !== "approve" && input.nsfw_label !== "sexual" && input.domain_class !== "scam"
  ) return done("ignore", ["R2d"]);

  const flags: string[] = [];
  if (input.domain_class === "news" || llm?.is_news) flags.push("R3");
  if (llm?.is_parody_or_fan || llm?.is_commentary) flags.push("R4");
  if (!input.pdq_match && !bandAtLeast(input.face_band, "confident")) flags.push("R5");
  if (!llm || llm.recommendation !== "approve" || llm.confidence !== "high") flags.push("R6");
  if (!input.has_route) flags.push("R7");
  if (adult && !input.name_in_listing) flags.push("R8");
  if (aiModel) flags.push("R9");
  if (flags.length) return done("review", flags);

  // From here the AI said approve + high (R6 did not fire), so llm is non-null.
  const v = llm!;
  if (input.pdq_confirmed_match) return done("auto", ["A1"]);
  if (
    v.category === "impersonation" && input.name_match && bandAtLeast(input.face_band, "confident") &&
    v.first_person_bio && v.claims_official
  ) return done("auto", ["A2"]);
  if (v.category === "scam_ad" && input.face_band === "certain") return done("auto", ["A3"]);
  if (
    // g2: only "sexual" counts. NudeNet labels about half of ordinary red-carpet photos "suggestive",
    // so a suggestive intimate-category item goes to review (R99) instead.
    INTIMATE.includes(v.category) && input.face_band === "certain" && input.other_faces === 0 &&
    input.nsfw_label === "sexual" &&
    (input.domain_class === "adult" || input.domain_class === "unknown" || input.domain_class == null)
  ) return done("auto", ["A4"]);
  return done("review", ["R99"]);
}

/** Validates an Analyst verdict (from the API or from jsonb). Returns null if the shape is wrong. */
export function parseVerdict(x: unknown): LlmVerdict | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Record<string, unknown>;
  const bools = ["is_news", "is_parody_or_fan", "is_commentary", "minor_risk", "first_person_bio", "claims_official"];
  if (!CATEGORIES.includes(o.category as Category)) return null;
  if (!bools.every((k) => typeof o[k] === "boolean")) return null;
  if (!["approve", "escalate", "reject"].includes(o.recommendation as string)) return null;
  if (!["high", "medium", "low"].includes(o.confidence as string)) return null;
  const reasons = Array.isArray(o.reasons) ? o.reasons.filter((r) => typeof r === "string").slice(0, 3) : [];
  return {
    category: o.category as Category,
    is_news: o.is_news as boolean,
    is_parody_or_fan: o.is_parody_or_fan as boolean,
    is_commentary: o.is_commentary as boolean,
    minor_risk: o.minor_risk as boolean,
    first_person_bio: o.first_person_bio as boolean,
    claims_official: o.claims_official as boolean,
    recommendation: o.recommendation as LlmVerdict["recommendation"],
    confidence: o.confidence as LlmVerdict["confidence"],
    reasons: reasons.map((r) => (r as string).slice(0, 200)),
  };
}

/** One short sentence for the activity feed, built from rule codes only (no page content). */
export function describeGate(r: GateResult): string {
  const labels = r.rules_fired.map((c) => RULE_LABELS[c] ?? c).join(", ");
  switch (r.route) {
    case "auto": return `Auto-confirmed: ${labels}`;
    case "review": return `Held for review: ${labels}`;
    case "ignore": return `Ignored: ${labels}`;
    case "minor_stop": return "Stopped: possible minor. Nothing more is processed; report to NCMEC CyberTipline or cybercrime.gov.in";
  }
}
