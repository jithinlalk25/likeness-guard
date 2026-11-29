// Pure helpers for the api function (no DB, no env): plain-words text,
// content hiding, review-decision checks and settings validation.
import { RULE_HELP, RULE_LABELS } from "../_shared/gate.ts";
import type { Decision, ItemRow } from "../_shared/types.ts";
import type { FaceBands, Settings } from "../_shared/settings.ts";

/** Codes that come from people, not from gate(). */
export const EXTRA_TEXT: Record<string, string> = {
  H1: "This item was sent to the exception queue from the dashboard.",
};

/**
 * Gate rule codes become one plain sentence from gate.ts (RULE_HELP, falling back to the short
 * RULE_LABELS), so the text always matches the live gate. Anything else, such as checker
 * failures, is already plain words.
 */
export function plainWords(codes: string[] | null | undefined): string[] {
  return (codes ?? []).map((c) => {
    const text = RULE_HELP[c] ?? RULE_LABELS[c] ?? EXTRA_TEXT[c];
    return text ? text[0].toUpperCase() + text.slice(1) : c;
  });
}

const INTIMATE_CATEGORIES = ["morph", "ncii", "synthetic_ncii"];

/**
 * Adult text is never returned: adult site, a "sexual" NSFW label, or an intimate category
 * from the Analyst. "suggestive" alone does not hide (it fires on ordinary red-carpet photos).
 */
export function contentHidden(i: Pick<ItemRow, "domain_class" | "nsfw_label" | "llm_verdict">): boolean {
  const category = i.llm_verdict?.category;
  return i.domain_class === "adult" || i.nsfw_label === "sexual" ||
    (typeof category === "string" && INTIMATE_CATEGORIES.includes(category));
}

/** 256 bits as a '0'/'1' string (how postgres returns bit(256)) to 64 hex chars. */
export function bitsToHex(bits: string | null): string | null {
  if (!bits || !/^[01]+$/.test(bits) || bits.length % 4) return null;
  let out = "";
  for (let i = 0; i < bits.length; i += 4) out += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return out;
}

export const DECISIONS: Decision[] = ["confirm", "false_positive", "whitelist", "leave_alone"];

/** Returns an error code, or null when the decision is allowed for this kind of task. */
export function checkDecision(kind: "item" | "case", decision: unknown, comment: unknown): string | null {
  if (!DECISIONS.includes(decision as Decision)) return "bad_decision";
  if (kind === "case" && decision === "whitelist") return "bad_decision";
  if (decision === "false_positive" && (typeof comment !== "string" || !comment.trim())) return "comment_required";
  return null;
}

/** The allowlist row a "whitelist" decision adds: the account if known, else the whole domain. */
export function allowlistEntryFor(
  i: Pick<ItemRow, "platform" | "handle_norm" | "domain">,
): { platform: string | null; handle_norm: string | null; domain: string | null } | null {
  if (i.handle_norm) return { platform: i.platform, handle_norm: i.handle_norm, domain: null };
  if (i.domain) return { platform: null, handle_norm: null, domain: i.domain };
  return null;
}

/** The redirect target for "Open link": only absolute http(s) URLs, else null. */
export function redirectTarget(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.href : null;
  } catch {
    return null;
  }
}

/** Only ignored items can be sent back to review; a possible minor is never reopened. */
export function checkSendToReview(route: string | null): string | null {
  if (route === "minor_stop") return "minor_stop";
  if (route !== "ignore") return "not_ignored";
  return null;
}

/** Lower-case, no leading "@". */
export function normalizeHandle(h: string): string {
  return h.trim().replace(/^@+/, "").toLowerCase();
}

/** Accepts "example.com", "www.example.com" or a full URL; returns the bare host. */
export function normalizeDomain(d: string): string | null {
  const s = d.trim().toLowerCase();
  if (!s) return null;
  let host = s;
  try {
    host = new URL(s.includes("://") ? s : `https://${s}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^(www|m)\./, "");
  return host.includes(".") ? host : null;
}

export type SettingsPatch = Partial<Pick<Settings, "engine_paused" | "claude_daily_cap_usd" | "face_bands" | "investigator_daily_runs">>;

/** Validates the body of POST /settings. */
export function validateSettingsPatch(body: unknown): { patch: SettingsPatch } | { error: string; message: string } {
  if (!body || typeof body !== "object") return { error: "bad_request", message: "Send a JSON object." };
  const b = body as Record<string, unknown>;
  const patch: SettingsPatch = {};
  if ("engine_paused" in b) {
    if (typeof b.engine_paused !== "boolean") return { error: "bad_value", message: "engine_paused must be true or false." };
    patch.engine_paused = b.engine_paused;
  }
  if ("claude_daily_cap_usd" in b) {
    const v = b.claude_daily_cap_usd;
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 20) {
      return { error: "bad_value", message: "The Claude daily cap must be between 0 and 20 US dollars." };
    }
    patch.claude_daily_cap_usd = v;
  }
  if ("face_bands" in b) {
    const f = b.face_bands as Partial<FaceBands> | null;
    const vals = f && typeof f === "object" ? [f.certain, f.confident, f.uncertain, f.weak] : [];
    const ok = vals.length === 4 && vals.every((x) => typeof x === "number" && x >= 0 && x <= 1) &&
      vals.every((x, i) => i === 0 || (vals[i - 1] as number) > (x as number));
    if (!ok) {
      return { error: "bad_value", message: "Face bands must be numbers from 0 to 1, with certain > confident > uncertain > weak." };
    }
    patch.face_bands = { certain: f!.certain!, confident: f!.confident!, uncertain: f!.uncertain!, weak: f!.weak! };
  }
  if ("investigator_daily_runs" in b) {
    const v = b.investigator_daily_runs;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 50) {
      return { error: "bad_value", message: "Investigator runs per day must be a whole number from 0 to 50." };
    }
    patch.investigator_daily_runs = v;
  }
  if (!Object.keys(patch).length) return { error: "bad_request", message: "Nothing to change." };
  return { patch };
}

/**
 * The fields of a settings patch that really change something, and one plain sentence for
 * the event log ("Claude daily cap 4 → 5"). message is null when nothing changes.
 */
export function settingsChanges(current: Settings, patch: SettingsPatch): { changed: SettingsPatch; message: string | null } {
  const changed: SettingsPatch = {};
  const parts: string[] = [];
  if (patch.engine_paused !== undefined && patch.engine_paused !== current.engine_paused) {
    changed.engine_paused = patch.engine_paused;
    parts.push(patch.engine_paused ? "Paused the engine" : "Resumed the engine");
  }
  if (patch.claude_daily_cap_usd !== undefined && patch.claude_daily_cap_usd !== current.claude_daily_cap_usd) {
    changed.claude_daily_cap_usd = patch.claude_daily_cap_usd;
    parts.push(`Claude daily cap ${current.claude_daily_cap_usd} → ${patch.claude_daily_cap_usd}`);
  }
  if (patch.face_bands) {
    const bands = (["certain", "confident", "uncertain", "weak"] as const)
      .filter((k) => patch.face_bands![k] !== current.face_bands[k])
      .map((k) => `${k} ${current.face_bands[k]} → ${patch.face_bands![k]}`);
    if (bands.length) {
      changed.face_bands = patch.face_bands;
      parts.push(`Face bands: ${bands.join(", ")}`);
    }
  }
  if (patch.investigator_daily_runs !== undefined && patch.investigator_daily_runs !== current.investigator_daily_runs) {
    changed.investigator_daily_runs = patch.investigator_daily_runs;
    parts.push(`Investigator runs per day ${current.investigator_daily_runs} → ${patch.investigator_daily_runs}`);
  }
  return { changed, message: parts.length ? parts.join("; ") : null };
}
