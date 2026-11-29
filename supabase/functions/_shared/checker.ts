// Checker: a pure function that verifies a draft notice against the case's evidence pack before it
// is staged. Every URL, email address, domain, date, hash and platform name in the notice text and
// the Send preview must appear in the evidence (the recipient's own form URL is the one exception).
// It also asserts the draft can never be sent (transmitted = false) and that no part of Subject A's
// name (or a relative's name) appears in the free text. Failures are plain sentences for the review queue (no URLs in them).
import { isCaptureStatus } from "./evidence.ts";
import { hasAnyNameTerm } from "./redact.ts";
import { ROUTES } from "./routes.ts";
import { ELEMENT_HEADINGS } from "./templates/take_it_down.ts";
import { PLATFORM_NAMES } from "./templates/common.ts";

export interface CheckDraft {
  route: string;
  variant: string | null;
  platform: string | null;
  rendered_text: string | null;
  preview: unknown;
  fields: Record<string, unknown>;
  transmitted: boolean;
  due_hours: number | null;
}

export interface CheckEvidence {
  kind: string;
  data: unknown;
  sha256: string | null;
  captured_at: string | Date;
}

export interface CheckReport {
  ok: boolean;
  failures: string[];
  warnings: string[];
  /** The only thing missing is where to send it: this draft is not staged, the rest of the case can be. */
  needs_contact?: true;
}

export const NO_RECIPIENT = "No recipient known: the platform's contact or form is not on file yet";

/** Failures that stop the whole case (everything except a missing recipient). */
export const blockingFailures = (r: CheckReport) => r.failures.filter((f) => !f.endsWith(NO_RECIPIENT));

/** A run of characters that can start a URL; `urlAt` decides where the URL in it ends. */
const URL_RE = /https?:\/\/[^\s<>"'\\]+/gi;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/gi;
const DOMAIN_RE = /\b(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}\b/gi;
const HASH_RE = /\b[0-9a-f]{64}\b/gi;
const DATE_RE = /\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g;
const ISO_RE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const HTTP_DATE_RE = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/** Display names that count as a platform mention (X is matched through "Twitter" only). */
const MENTIONS: [RegExp, string][] = Object.entries(PLATFORM_NAMES)
  .filter(([key]) => key !== "x")
  .map(([key, name]) => [new RegExp(`\\b${name}\\b`), key] as [RegExp, string])
  .concat([[/\bTwitter\b/, "x"]]);

/**
 * Where the URL at the start of a run ends, decided the way linkifiers do: a ")" or "]" belongs to the
 * URL only when it closes a "(" or "[" opened inside it (Wikipedia's "Foo_(film)"), and trailing
 * sentence punctuation (.,;:!?) is dropped. A longer reading that is a known URL wins, so a link copied
 * verbatim from the evidence always matches, whatever it ends with.
 */
function urlAt(run: string, known: (u: string) => boolean): string {
  for (let s = run; ; s = s.slice(0, -1)) {
    if (known(s)) return s;
    if (!/[.,;:!?)\]]$/.test(s)) break;
  }
  let end = run.length;
  for (let i = 0, parens = 0, brackets = 0; i < run.length; i++) {
    const c = run[i];
    if (c === "(") parens++;
    else if (c === "[") brackets++;
    else if ((c === ")" && --parens < 0) || (c === "]" && --brackets < 0)) {
      end = i;
      break;
    }
  }
  return run.slice(0, end).replace(/[.,;:!?]+$/, "");
}

/** The URLs in a text, and the text with each of them replaced by a space. */
export function extractUrls(text: string, known: (u: string) => boolean = () => false): { urls: string[]; rest: string } {
  const urls: string[] = [];
  const re = new RegExp(URL_RE);
  let rest = "";
  let from = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const url = urlAt(m[0], known);
    urls.push(url);
    rest += text.slice(from, m.index) + " ";
    from = re.lastIndex = m.index + url.length; // a link may follow an unmatched ")" or "]"
  }
  return { urls, rest: rest + text.slice(from) };
}

function strings(v: unknown, out: string[] = []): string[] {
  if (typeof v === "string") out.push(v);
  else if (v instanceof Date) out.push(v.toISOString());
  else if (Array.isArray(v)) v.forEach((x) => strings(x, out));
  else if (v && typeof v === "object") Object.values(v).forEach((x) => strings(x, out));
  return out;
}

/** Second precision, UTC: "2026-11-23T10:15:00Z". */
function toSecond(s: string): string | null {
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
}

interface Facts {
  text: string; // all evidence strings, lower-cased
  urls: Set<string>;
  times: Set<string>; // second precision
  days: Set<string>; // YYYY-MM-DD
  platforms: Set<string>;
  operators: Set<string>; // linked locker / short-link operators (page_text.linked_hosts)
}

export function evidenceFacts(evidence: CheckEvidence[]): Facts {
  const all: string[] = [];
  for (const e of evidence) {
    strings(e.data, all);
    if (e.sha256) all.push(e.sha256);
    all.push(e.captured_at instanceof Date ? e.captured_at.toISOString() : e.captured_at);
  }
  const f: Facts = {
    text: all.join("\n").toLowerCase(), urls: new Set(), times: new Set(), days: new Set(), platforms: new Set(),
    operators: new Set(),
  };
  for (const s of all) {
    if (/^https?:\/\//i.test(s)) f.urls.add(s);
    const iso = ISO_RE.test(s) ? s : HTTP_DATE_RE.test(s) ? new Date(Date.parse(s)).toISOString() : null;
    if (iso) {
      const sec = toSecond(iso);
      if (sec) f.times.add(sec);
      f.days.add(iso.slice(0, 10));
      if (sec) f.days.add(sec.slice(0, 10));
    }
  }
  for (const e of evidence) {
    const d = e.data as { platform?: unknown; linked_hosts?: unknown } | null;
    if (typeof d?.platform === "string") f.platforms.add(d.platform);
    for (const h of Array.isArray(d?.linked_hosts) ? d.linked_hosts : []) {
      if (typeof h?.operator === "string") f.operators.add(h.operator);
    }
  }
  return f;
}

/**
 * Every item a notice cites needs its `hashes` record and at least one successful capture: an HTTP
 * status that proves the content's state (2xx/3xx, or 404/410/451; never 401/403/429/5xx), freshly
 * captured page text, or a YouTube Data API answer for the video. Without them the pack proves nothing.
 */
export function captureCheck(urls: string[], evidence: CheckEvidence[]): { failures: string[]; warnings: string[] } {
  const failures: string[] = [];
  const warnings: string[] = [];
  const rec = (kind: string, item: unknown) =>
    evidence.find((e) => e.kind === kind && (e.data as { item?: unknown } | null)?.item === item)?.data as
      | Record<string, unknown>
      | undefined;
  for (const url of new Set(urls)) {
    const hashes = evidence.find((e) => e.kind === "hashes" && (e.data as { url?: unknown } | null)?.url === url);
    const data = hashes?.data as Record<string, unknown> | undefined;
    const domain = typeof data?.domain === "string" ? data.domain : hostOf(url);
    const status = Number(rec("headers", data?.item)?.status ?? 0);
    const page = rec("page_text", data?.item);
    const video = page?.youtube as { found?: boolean; privacy_status?: string } | null | undefined;
    const captured = isCaptureStatus(status) || page?.fresh != null || video != null;
    if (hashes && !captured && rec("headers", data?.item)?.error === "link_host_not_opened") {
      failures.push(`${domain} is a file locker or link service and is never opened, so the case goes to the exception queue`);
    } else if (!hashes || !captured) {
      failures.push(`Evidence could not be captured for ${domain}`);
    } else if (video && (!video.found || video.privacy_status === "private")) {
      warnings.push(`The video on ${domain} was already removed or private when captured`);
    } else if (!video && status >= 400) {
      warnings.push(`The content at ${domain} already answered HTTP ${status} when captured`);
    }
  }
  return { failures, warnings };
}

function routeDef(route: string, variant: string | null) {
  return ROUTES.find((r) => r.route === route && r.variant === variant);
}

function hostOf(u: string): string {
  try {
    return new URL(u).hostname.toLowerCase();
  } catch {
    return "unknown host";
  }
}

export function checkDraft(
  d: CheckDraft,
  evidence: CheckEvidence[],
  /** True when any name term appears: a variant, a joined form, a lone name part or a relative's name. */
  hasName: (s: string | null) => boolean = hasAnyNameTerm,
): CheckReport {
  const failures: string[] = [];
  const warnings: string[] = [];
  const def = routeDef(d.route, d.variant);
  const label = def?.label ?? `${d.route} ${d.variant ?? ""}`.trim();
  const fail = (s: string) => failures.push(`${label}: ${s}`);

  // Hard rules first.
  if (d.transmitted !== false) fail("the draft is marked as transmitted; Likeness Guard never sends");
  if (!def) fail("the route is not in the route registry");
  if (!d.rendered_text?.trim()) fail("the notice text is empty");

  const preview = d.preview as Record<string, unknown> | null;
  if (!preview || (preview.kind !== "email" && preview.kind !== "form")) fail("the Send preview is missing");
  else if (!(preview.kind === "email" ? preview.to : preview.form_url)) {
    // A staged notice must be ready to file: no address or form means a person has to find one first.
    fail(NO_RECIPIENT);
  }

  const expectedDue = def?.due_hours ?? null;
  if (def && d.due_hours !== expectedDue) fail(`the clock should be ${expectedDue ?? "none"} hours, not ${d.due_hours ?? "none"}`);

  const facts = evidenceFacts(evidence);
  const allowedUrls = new Set(Object.values(def?.contacts ?? {}).map((c) => c.url).filter((u): u is string => !!u));
  const allowedHosts = new Set([...allowedUrls].map(hostOf));
  const recipient = d.variant?.split("_")[0] ?? "";
  const allowedPlatforms = new Set([...facts.platforms, ...(d.platform ? [d.platform] : []), recipient]);

  if (d.platform && !facts.platforms.has(d.platform) && d.platform !== recipient) {
    fail(`the notice is addressed to ${d.platform}, but no item in the evidence is on ${d.platform}`);
  }
  const urlsCited = Array.isArray(d.fields?.urls) ? (d.fields.urls as string[]) : [];
  if (!urlsCited.length) fail("the notice does not list any content");
  const captured = captureCheck(urlsCited, evidence);
  failures.push(...captured.failures); // case-level wording (no route label), so repeats collapse
  warnings.push(...captured.warnings);

  const text = [d.rendered_text ?? "", ...strings(preview)].join("\n");

  // URLs: exact match with a URL recorded in the evidence, or the recipient's own form.
  const known = (u: string) => facts.urls.has(u) || allowedUrls.has(u);
  const found = extractUrls(text, known);
  for (const u of new Set(found.urls)) {
    if (!known(u)) fail(`a link on ${hostOf(u)} is not in the evidence pack`);
  }
  let rest = found.rest;

  const emails = [...rest.matchAll(EMAIL_RE)].map((m) => m[0].toLowerCase());
  for (const e of new Set(emails)) {
    if (!facts.text.includes(e)) fail(`an email address at ${e.split("@")[1]} is not in the evidence pack`);
  }
  rest = rest.replace(EMAIL_RE, " ");

  for (const dom of new Set([...rest.matchAll(DOMAIN_RE)].map((m) => m[0].toLowerCase()))) {
    if (!facts.text.includes(dom) && !allowedHosts.has(dom)) fail(`the domain ${dom} is not in the evidence pack`);
  }

  for (const h of new Set([...rest.matchAll(HASH_RE)].map((m) => m[0].toLowerCase()))) {
    if (!facts.text.includes(h)) fail(`a hash value (${h.slice(0, 12)}...) is not in the evidence pack`);
  }

  for (const raw of new Set([...rest.matchAll(DATE_RE)].map((m) => m[0]))) {
    const ok = raw.length > 10 ? facts.times.has(toSecond(raw) ?? "") : facts.days.has(raw);
    if (!ok) fail(`the date ${raw} is not in the evidence pack`);
  }

  // Operators of linked lockers and short links recorded in the evidence (e.g. "Google Drive") may be named.
  let mentions = rest;
  for (const op of facts.operators) mentions = mentions.split(op).join(" ");
  for (const [re, key] of MENTIONS) {
    if (re.test(mentions) && !allowedPlatforms.has(key)) {
      fail(`the notice names ${PLATFORM_NAMES[key]}, but no item in the evidence is on it`);
    }
  }

  // Names may appear only inside the content's own links (handles, slugs), never in the text. This
  // catches the full name, a given name or surname on its own, and close relatives' names.
  if (hasName(rest)) fail("Subject A's name, part of it, or a relative's name appears in the notice text");
  if (hasName(extractUrls(JSON.stringify({ ...d.fields, urls: [] }), known).rest)) {
    fail("Subject A's name, part of it, or a relative's name appears in the draft fields");
  }

  if (d.route === "take_it_down") {
    for (const h of Object.values(ELEMENT_HEADINGS)) {
      if (!d.rendered_text?.includes(h)) fail(`the statutory element "${h}" is missing`);
    }
  }
  if (d.fields?.facts_source !== "ai") {
    fail("the description is standard wording because the AI did not write it; a person should read it");
  }

  const report: CheckReport = { ok: failures.length === 0, failures, warnings };
  if (failures.some((f) => f.endsWith(NO_RECIPIENT))) report.needs_contact = true;
  return report;
}
