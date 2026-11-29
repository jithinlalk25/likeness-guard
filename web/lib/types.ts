// Shared API types: keep in step with the `api` Edge Function.

export type Agent =
  | "setup" | "scout" | "sifter" | "verifier" | "analyst" | "gatekeeper" | "clusterer"
  | "investigator" | "clerk" | "counsel" | "checker" | "watcher" | "human" | "system";
export type Source =
  | "serper_web" | "serper_images" | "serper_videos" | "serper_news" | "lens" | "brightdata_lens" | "brightdata_shorts"
  | "brightdata_bing" | "youtube"
  | "youtube_handles" | "exa" | "bing_images" | "google_short_videos" | "bing_videos" | "bing_reverse_image"
  | "google_play" | "ads_transparency" | "dailymotion" | "gdelt" | "rss" | "huggingface" | "wordpress" | "urlscan"
  | "fishaudio" | "vision" | "manual";
export type Category =
  | "impersonation" | "scam_ad" | "morph" | "ncii" | "synthetic_ncii" | "news"
  | "fan_or_parody" | "unrelated" | "unknown";
export type ItemStage = "new" | "verify" | "analyze" | "gate" | "cluster" | "done" | "dropped" | "error";
export type Route = "auto" | "review" | "ignore" | "minor_stop";
export type CaseStage = "evidence" | "draft" | "check" | "staged" | "review" | "removed" | "closed";
export type FaceBand = "certain" | "confident" | "uncertain" | "weak" | "none";
export type LegalRoute = "it_rules" | "take_it_down" | "platform_form";
export type Decision = "confirm" | "false_positive" | "whitelist" | "leave_alone";
export type NsfwLabel = "safe" | "suggestive" | "sexual";
export type LiveState = "live" | "down" | "unknown";

export interface Event {
  id: number; at: string; agent: Agent; action: string; item_id: string | null; case_id: string | null;
  message: string; data: Record<string, unknown> | null;
}

export interface ItemSummary {
  id: string; url: string; page_url: string | null; domain: string | null; platform: string | null; source: Source;
  title: string | null; stage: ItemStage; route: Route | null; category: Category | null;
  face_band: FaceBand | null; face_sim: number | null; nsfw_label: NsfwLabel | null; other_faces: number | null;
  pdq_match_dist: number | null; name_match: boolean | null; live_state: LiveState;
  case_id: string | null; first_seen_at: string; last_checked_at: string | null; content_hidden: boolean;
  rules_text: string[]; drop_reason: string | null;
  /** Finder tags such as likeness_model or partial_match; older items have []. */
  tags?: string[];
}

export interface ItemDetail extends ItemSummary {
  image_url: string | null; snippet: string | null; text_excerpt: string | null; handle_norm: string | null;
  domain_class: string | null; sha256: string | null; pdq: string | null; pdq_quality: number | null;
  nsfw_score: number | null; face_count: number | null; llm_verdict: AnalystVerdict | null;
  rules_fired: string[]; rules_text: string[]; gate_version: string | null; drop_reason: string | null; error: string | null;
}

export interface AnalystVerdict {
  category: Category; is_news: boolean; is_parody_or_fan: boolean; is_commentary: boolean; minor_risk: boolean;
  first_person_bio: boolean; claims_official: boolean; recommendation: "approve" | "escalate" | "reject";
  confidence: Confidence; reasons: string[];
}

export type Confidence = "high" | "medium" | "low";

export interface Clock {
  case_id: string; draft_id: string; route: LegalRoute; variant: string | null; category: Category | null;
  staged_at: string; due_hours: number; due_at: string;
  /** Case first_detected_at → staged_at. */
  time_to_staged_s: number | null;
}

export interface CaseRow {
  id: string; category: Category | null; stage: CaseStage; confirmed: boolean; item_count: number;
  domains: string[]; platforms: string[]; first_detected_at: string | null; staged_at: string | null;
  time_to_staged_s: number | null; live_count: number; down_count: number; clock: Clock | null;
  reopen_count: number; created_at: string;
}

export interface Evidence {
  id: string; item_id: string | null; kind: "headers" | "page_text" | "rdap" | "hashes" | "manifest";
  data: unknown; sha256: string | null; captured_at: string;
}

export interface Draft {
  id: string; route: LegalRoute; variant: string | null; platform: string | null; fields: Record<string, unknown>;
  rendered_text: string | null; check_report: CheckReport | null; due_hours: number | null;
  staged_at: string | null; due_at: string | null; previewed_at: string | null; superseded: boolean; transmitted: false;
}

/** `needs_contact`: no recipient is known yet, so the draft has no clock. `warnings` are soft notes. */
export interface CheckReport { ok: boolean; failures: string[]; needs_contact?: boolean; warnings?: string[] }

export interface InvestigatorReport {
  recommendation: Decision; confidence: Confidence; summary: string; reasons: string[];
  steps: { tool: string; input: string; result_summary: string }[]; model: string; cost_usd: number; ran_at: string;
}

export interface ReviewTask {
  id: string; kind: "item" | "case"; created_at: string; reasons: string[]; reasons_text: string[];
  item: ItemDetail | null; case: CaseRow | null; investigator_report: InvestigatorReport | null;
  decision: Decision | null; comment: string | null; decided_at: string | null;
  /** Open tasks only: risk score and queue bucket (null once decided). */
  risk: number | null; bucket: ReviewBucket | null;
}

export type ReviewBucket = "harm" | "low";

export interface ReviewList {
  tasks: ReviewTask[]; total: number; counts: { harm: number; low: number };
}

export interface SourceStatus {
  source: Exclude<Source, "manual">; every_minutes: number; last_run_at: string | null; last_error: string | null;
  used_today: number; daily_cap: number; left_today: number; used_total: number; total_cap: number | null;
  left_total: number | null; reserve: number;
  /** false while a source waits for a key or wiring; treated as true when absent. */
  enabled?: boolean;
}

// ---- Endpoint responses ----

export interface LoginResponse { token: string; expires_at: string }

export interface Overview {
  status: { engine_paused: boolean; ai_paused_today: boolean; last_scan_at: string | null; worker_ok: boolean | null };
  counts: {
    found_today: number; found_week: number; total_items: number; in_pipeline: number; auto: number; review_open: number;
    ignored: number; minor_stop: number; open_cases: number; staged_cases: number; live_items: number; down_items: number;
    /** Open review tasks split as on the Review page ("Likely harm" / "Low signal"). Absent from older API versions. */
    review_harm?: number; review_low?: number;
  };
  auto_pct: number | null;
  median_time_to_staged_s: number | null;
  sources: SourceStatus[];
  claude: { spend_today_usd: number; cap_usd: number; calls_today: number };
  clocks: Clock[];
  scan_now: { available_at: string | null };
  // The fields below are absent from older API versions, so they are optional.
  /** The Gatekeeper's own route for every gated item, all time; a later exception decision doesn't change it. */
  gate_routes?: Record<Route, number>;
  /** Cases staged with no person involved. backlog_cases were detected during an image-worker outage and are counted apart. */
  time_to_staged?: { median_s: number | null; cases: number; backlog_cases: number };
  /** What waits at each step now: items from the Sifter to the Clusterer, cases from the Clerk to staged. */
  pipeline?: { items: Partial<Record<ItemStage, number>>; cases: Partial<Record<CaseStage, number>> };
}

export interface CaseDetail {
  case: CaseRow; items: ItemDetail[]; evidence: Evidence[]; drafts: Draft[]; events: Event[]; review_tasks: ReviewTask[];
}

export type Preview =
  | { kind: "email"; to: string; subject: string; body: string }
  | { kind: "form"; form_url: string; fields: { label: string; value: string }[] };

export interface PreviewResponse { preview: Preview; banner: string; previewed_at: string }

export interface FaceBands { certain: number; confident: number; uncertain: number; weak: number }

export interface AllowlistEntry {
  id: string; platform: string | null; handle_norm: string | null; domain: string | null; relationship: string;
  note: string | null; added_by: string; created_at: string;
}

export interface QueryRow {
  id: string; source: string; template: string; enabled: boolean; last_run_at: string | null; runs: number; new_items: number;
  opts?: Record<string, unknown>;
}

export interface SettingsResponse {
  settings: {
    engine_paused: boolean; claude_daily_cap_usd: number; face_bands: FaceBands;
    pdq: { match: number; near: number; min_quality: number }; gate_version: string;
    investigator_daily_runs: number; scan_now_cooldown_min: number;
  };
  allowlist: AllowlistEntry[];
  domain_classes: { domain: string; class: string; note: string | null }[];
  queries: QueryRow[];
  sources: SourceStatus[];
  reference_faces: number;
}

export interface EvalResult {
  id: number; suite: string; metric: string; value: number | null; n: number | null; notes: string | null; computed_at: string;
}
