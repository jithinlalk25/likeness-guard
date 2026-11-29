// Formatting helpers and plain-words labels. Times are shown in IST, the subject's time zone.

import type { AnalystVerdict, CaseStage, Category, Decision, FaceBand, ItemStage, LegalRoute, Route, Source } from "./types";

const TZ = "Asia/Kolkata";

const dateTimeFmt = new Intl.DateTimeFormat("en-IN", {
  timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hour12: false,
});
const timeFmt = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return `${dateTimeFmt.format(new Date(iso))} IST`;
}

export function fmtTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return timeFmt.format(new Date(iso));
}

/** "3 min ago", "in 2 h". */
export function fmtAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "never";
  const s = Math.round((now - Date.parse(iso)) / 1000);
  const abs = Math.abs(s);
  const txt =
    abs < 45 ? "just now" :
    abs < 3600 ? `${Math.round(abs / 60)} min` :
    abs < 86400 ? `${Math.round(abs / 3600)} h` :
    `${Math.round(abs / 86400)} d`;
  if (txt === "just now") return txt;
  return s >= 0 ? `${txt} ago` : `in ${txt}`;
}

/** Seconds → "1h 05m", "4m 10s", "2d 3h". */
export function fmtDuration(totalSeconds: number | null | undefined, withSeconds = false): string {
  if (totalSeconds === null || totalSeconds === undefined) return "—";
  const t = Math.max(0, Math.floor(totalSeconds));
  const d = Math.floor(t / 86400);
  const h = Math.floor((t % 86400) / 3600);
  const m = Math.floor((t % 3600) / 60);
  const s = t % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return withSeconds ? `${h}h ${pad(m)}m ${pad(s)}s` : `${h}h ${pad(m)}m`;
  if (m > 0) return withSeconds ? `${m}m ${pad(s)}s` : `${m}m`;
  return `${s}s`;
}

export function fmtUsd(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined) return "—";
  return `$${n.toFixed(digits)}`;
}

export function fmtNum(n: number | null | undefined, digits = 2): string {
  if (n === null || n === undefined) return "—";
  return Number.isInteger(n) ? String(n) : n.toFixed(digits);
}

export function humanize(s: string | null | undefined): string {
  if (!s) return "—";
  const t = s.replace(/_/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/** Split a URL into a domain and a shortened path for display. */
export function splitUrl(url: string | null | undefined): { host: string; path: string } {
  try {
    const u = new URL(url ?? "");
    const host = u.hostname.replace(/^(www|m)\./, "");
    let path = u.pathname + (u.search ? "?…" : "");
    try {
      path = decodeURIComponent(path);
    } catch {
      // keep the encoded form
    }
    if (path === "/") path = "";
    if (path.length > 32) path = `${path.slice(0, 20)}…${path.slice(-10)}`;
    return { host, path };
  } catch {
    return { host: (url ?? "").slice(0, 40), path: "" };
  }
}

export const shortId = (id: string) => id.slice(0, 8);

// ---- Labels ----

export const CATEGORY_LABEL: Record<Category, string> = {
  impersonation: "Impersonation",
  scam_ad: "Scam ad",
  morph: "Morphed image",
  ncii: "Intimate image (leaked)",
  synthetic_ncii: "Intimate image (synthetic)",
  news: "News",
  fan_or_parody: "Fan or parody",
  unrelated: "Unrelated",
  unknown: "Unknown",
};

export const SOURCE_LABEL: Record<Source, string> = {
  serper_web: "Google web",
  serper_images: "Google Images",
  serper_videos: "Google Videos",
  serper_news: "Google News",
  google_short_videos: "Google Short videos",
  lens: "Google Lens",
  brightdata_lens: "Google Lens (Bright Data)",
  brightdata_shorts: "Google Short videos (Bright Data)",
  brightdata_bing: "Bing web (Bright Data)",
  ads_transparency: "Google Ads Transparency",
  google_play: "Google Play",
  rss: "Google Alerts",
  vision: "Cloud Vision",
  youtube: "YouTube",
  youtube_handles: "YouTube handle probes",
  bing_images: "Bing Images",
  bing_videos: "Bing Videos",
  bing_reverse_image: "Bing reverse image",
  dailymotion: "Dailymotion",
  exa: "Exa",
  gdelt: "GDELT news",
  huggingface: "Hugging Face",
  wordpress: "WordPress.com",
  urlscan: "urlscan.io",
  fishaudio: "Fish Audio",
  manual: "Added by hand",
};

export const ITEM_STAGE_LABEL: Record<ItemStage, string> = {
  new: "New",
  verify: "Verifying",
  analyze: "Analysing",
  gate: "Gating",
  cluster: "Grouping",
  done: "Done",
  dropped: "Dropped",
  error: "Error",
};

export const ROUTE_LABEL: Record<Route, string> = {
  auto: "Automatic",
  review: "Review",
  ignore: "Ignored",
  minor_stop: "Minor stop",
};

export const CASE_STAGE_LABEL: Record<CaseStage, string> = {
  evidence: "Collecting evidence",
  draft: "Drafting",
  check: "Checking",
  staged: "Staged",
  review: "Needs review",
  removed: "Removed",
  closed: "Closed",
};

export const LEGAL_ROUTE_LABEL: Record<LegalRoute, string> = {
  it_rules: "IT Rules 2026",
  take_it_down: "TAKE IT DOWN Act",
  platform_form: "Platform form",
};

export const DECISION_LABEL: Record<Decision, string> = {
  confirm: "Confirm",
  false_positive: "False positive",
  whitelist: "Whitelist",
  leave_alone: "Leave alone",
};

export const FACE_BAND_LABEL: Record<FaceBand, string> = {
  certain: "Certain",
  confident: "Confident",
  uncertain: "Uncertain",
  weak: "Weak",
  none: "No match",
};

const VARIANT_LABEL: Record<string, string> = {
  ncii: "Intimate or morphed images (2-hour window)",
  grievance: "Grievance (impersonation or scam)",
  take_it_down: "Removal request",
  instagram_impersonation: "Instagram impersonation form",
  facebook_impersonation: "Facebook impersonation form",
  x_impersonation: "X impersonation form",
  youtube_privacy: "YouTube privacy complaint",
  google_ncii: "Google Search removal of intimate images",
  google_legal: "Google legal removal form",
};
export const variantLabel = (v: string | null) => (v ? VARIANT_LABEL[v] ?? humanize(v) : "—");

/** A legal route, or "route:variant" as stored in event data, in plain words. */
export function legalRouteLabel(v: string): string {
  const [route, variant] = v.split(":", 2);
  const base = LEGAL_ROUTE_LABEL[route as LegalRoute] ?? humanize(route);
  return variant ? `${base} · ${variantLabel(variant)}` : base;
}

const PLATFORM_LABEL: Record<string, string> = {
  youtube: "YouTube",
  instagram: "Instagram",
  facebook: "Facebook",
  x: "X",
  tiktok: "TikTok",
  threads: "Threads",
  telegram: "Telegram",
  reddit: "Reddit",
  pinterest: "Pinterest",
  linkedin: "LinkedIn",
  snapchat: "Snapchat",
  sharechat: "ShareChat",
  moj: "Moj",
  dailymotion: "Dailymotion",
  google: "Google",
};
export const platformLabel = (p: string | null | undefined) => (p ? PLATFORM_LABEL[p] ?? humanize(p) : "—");

const EVIDENCE_KIND_LABEL: Record<string, string> = {
  headers: "Response headers",
  page_text: "Page text",
  rdap: "Domain record (RDAP)",
  hashes: "Hashes and scores",
  manifest: "Manifest",
};
export const evidenceKindLabel = (k: string) => EVIDENCE_KIND_LABEL[k] ?? humanize(k);

/** The Analyst's recommendation in plain words: "approve" means the AI would act on it. */
export const RECOMMENDATION_LABEL: Record<AnalystVerdict["recommendation"], string> = {
  approve: "Act",
  escalate: "Hold for checks",
  reject: "No action",
};
export const recommendationLabel = (r: string) => RECOMMENDATION_LABEL[r as AnalystVerdict["recommendation"]] ?? humanize(r);

/** Gate version as shown to people: "g6" → "Rules v6". */
export function gateVersionLabel(v: string | null | undefined): string {
  if (!v) return "—";
  const m = /^g(\d+)$/i.exec(v);
  return m ? `Rules v${m[1]}` : `Rules ${v}`;
}

/** Model id as shown to people: "claude-sonnet-5-5" → "Claude Sonnet 5.5". */
export function modelLabel(id: string | null | undefined): string {
  if (!id) return "—";
  const m = /^claude-([a-z]+)-(\d+)-(\d+)/i.exec(id);
  return m ? `Claude ${m[1].charAt(0).toUpperCase()}${m[1].slice(1)} ${m[2]}.${m[3]}` : id;
}
