// Row types for the tables in supabase/migrations/*_schema.sql.
// Timestamps arrive from postgres.js as Date; bigint and numeric as number (see db.ts).

export type Agent =
  | "setup" | "scout" | "sifter" | "verifier" | "analyst" | "gatekeeper" | "clusterer"
  | "investigator" | "clerk" | "counsel" | "checker" | "watcher" | "human" | "system";
export type Source =
  | "serper_web" | "serper_images" | "serper_videos" | "lens" | "youtube"
  | "serper_news" | "youtube_handles" | "brightdata_lens" | "brightdata_shorts" | "brightdata_bing" | "exa" | "bing_images"
  | "google_short_videos" | "bing_videos" | "bing_reverse_image" | "google_play" | "ads_transparency"
  | "dailymotion" | "gdelt" | "rss" | "huggingface" | "wordpress"
  | "urlscan" | "fishaudio" | "vision"
  | "manual";
export type QuerySource = Exclude<Source, "manual">;
export type Category =
  | "impersonation" | "scam_ad" | "morph" | "ncii" | "synthetic_ncii"
  | "news" | "fan_or_parody" | "unrelated" | "unknown";
export type ItemStage = "new" | "verify" | "analyze" | "gate" | "cluster" | "done" | "dropped" | "error";
export type Route = "auto" | "review" | "ignore" | "minor_stop";
export type CaseStage = "evidence" | "draft" | "check" | "staged" | "review" | "removed" | "closed";
export type FaceBand = "certain" | "confident" | "uncertain" | "weak" | "none";
export type NsfwLabel = "safe" | "suggestive" | "sexual";
export type LiveState = "live" | "down" | "unknown";
export type DomainClass = "adult" | "scam" | "news" | "official" | "social" | "video" | "unknown";
export type LegalRoute = "it_rules" | "take_it_down" | "platform_form";
export type Decision = "confirm" | "false_positive" | "whitelist" | "leave_alone";
export type EvidenceKind = "headers" | "page_text" | "rdap" | "hashes" | "manifest";

type Ts = Date;

export interface SettingRow { key: string; value: unknown; updated_at: Ts }

export interface ReferenceFaceRow { id: string; source_url: string | null; embedding: string; det_score: number | null; added_at: Ts }

export interface AllowlistRow {
  id: string; platform: string | null; handle_norm: string | null; domain: string | null;
  relationship: "official" | "agency" | "production" | "family" | "press" | "other";
  note: string | null; added_by: "setup" | "human"; created_at: Ts;
}

export interface DomainClassRow { domain: string; class: DomainClass; note: string | null }

export interface QueryRow {
  id: string; source: QuerySource; template: string; enabled: boolean; opts: Record<string, unknown>; last_run_at: Ts | null;
  runs: number; new_items: number; created_at: Ts;
}

export interface SourceBudgetRow {
  source: QuerySource; enabled: boolean; every_minutes: number; daily_cap: number; used_today: number; day: Ts | null;
  total_cap: number | null; used_total: number; reserve: number; last_run_at: Ts | null; last_error: string | null;
}

export interface ScanRunRow {
  id: string; source: string; trigger: "cron" | "scan_now"; queries: number; results: number; new_items: number;
  error: string | null; started_at: Ts; ended_at: Ts | null;
}

export interface ItemRow {
  id: string; url: string; url_norm: string; page_url: string | null; image_url: string | null;
  domain: string | null; platform: string | null; handle_norm: string | null; source: Source; query_id: string | null;
  title: string | null; snippet: string | null; text_excerpt: string | null; name_match: boolean | null;
  stage: ItemStage; drop_reason: string | null; attempts: number; lease_until: Ts | null;
  sha256: string | null; pdq: string | null /* 256 chars of 0/1 */; pdq_quality: number | null;
  width: number | null; height: number | null; nsfw_label: NsfwLabel | null; nsfw_score: number | null;
  face_count: number | null; face_sim: number | null; face_band: FaceBand | null; other_faces: number | null;
  pdq_match_item_id: string | null; pdq_match_dist: number | null; pdq_match_case_id: string | null;
  pdq_match_confirmed: boolean | null;
  domain_class: DomainClass | null; llm_verdict: Record<string, unknown> | null; route: Route | null;
  rules_fired: string[] | null; gate_version: string | null; gated_at: Ts | null;
  tags?: string[]; // from scan: news_lead, likeness_model, voice_model, partial_match, full_match, taken_down, redirected
  linked_hosts?: { operator: string; kind: string; host: string }[] | null; // hosts the page links to (domains only); optional for older fixtures
  case_id: string | null; live_state: LiveState; down_since: Ts | null; live_checks: number; last_checked_at: Ts | null;
  first_seen_at: Ts; updated_at: Ts; error: string | null;
}

export interface CaseRow {
  id: string; category: Category | null; stage: CaseStage; confirmed: boolean; item_count: number; platforms: string[];
  reopen_count: number; attempts: number; lease_until: Ts | null; first_detected_at: Ts | null; staged_at: Ts | null;
  removed_at: Ts | null; closed_at: Ts | null; manifest_sha256: string | null; error: string | null;
  created_at: Ts; updated_at: Ts;
}

export interface EvidenceRow {
  id: string; case_id: string; item_id: string | null; kind: EvidenceKind; data: unknown; sha256: string | null; captured_at: Ts;
}

export type DraftPreview =
  | { kind: "email"; to: string; subject: string; body: string }
  | { kind: "form"; form_url: string; fields: { label: string; value: string }[] };

export interface DraftRow {
  id: string; case_id: string; route: LegalRoute; variant: string | null; platform: string | null;
  fields: Record<string, unknown>; rendered_text: string | null; preview: DraftPreview | null;
  check_report: { ok: boolean; failures: string[] } | null; due_hours: number | null; staged_at: Ts | null;
  previewed_at: Ts | null; superseded: boolean; transmitted: false; created_at: Ts;
}

export interface ReviewTaskRow {
  id: string; kind: "item" | "case"; item_id: string | null; case_id: string | null; reasons: string[];
  investigator_report: Record<string, unknown> | null; investigated_at: Ts | null; decision: Decision | null;
  comment: string | null; decided_at: Ts | null; created_at: Ts;
}

export interface EventRow {
  id: number; at: Ts; agent: Agent; action: string; item_id: string | null; case_id: string | null;
  message: string | null; data: Record<string, unknown> | null;
}

export interface LlmCallRow {
  id: number; at: Ts; agent: string | null; model: string | null; input_tokens: number | null; output_tokens: number | null;
  cache_read_tokens: number | null; cache_write_tokens: number | null; cost_usd: number; stop_reason: string | null;
  ok: boolean | null; error: string | null; item_id: string | null; case_id: string | null;
}

export interface EvalResultRow {
  id: number; suite: string; metric: string; value: number | null; n: number | null; notes: string | null; computed_at: Ts;
}
