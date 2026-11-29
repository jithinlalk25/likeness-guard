// Shared types and text blocks for the notice templates. Legal wording is fixed text here; the
// only free text comes from Counsel's facts (description, harm, per-item notes), which the Checker
// verifies. The complainant is always "Subject A, via authorised representative": the filer adds
// the legal name and contact details by hand. Likeness Guard never sends a notice.
import type { RouteDef } from "../routes.ts";
import type { Category, DraftPreview, LegalRoute } from "../types.ts";

export interface TemplateItem {
  ref: string; // I1, I2, ...
  url: string;
  image_url: string | null;
  platform: string | null;
  domain: string | null;
  first_seen_at: string; // ISO UTC
  sha256: string | null;
  pdq_hex: string | null;
  http_status: number | null; // only a status that proves the content's state (see isCaptureStatus)
  captured_at: string | null; // when the Clerk fetched the headers
  /** YouTube Data API capture, e.g. { at, state: "public" } or { at, state: "not found (removed or private)" }. */
  youtube?: { at: string; state: string } | null;
  /** Lockers and short links the page points to (domains only; never opened). */
  linked_hosts?: { operator: string; kind: string; host: string }[] | null;
}

export interface TemplateEvidence {
  ref: string; // E1, E2, ...
  kind: string;
  item_ref: string | null;
  sha256: string;
}

export interface Facts {
  description: string;
  harm: string;
  item_notes: Record<string, string>; // by item ref
  evidence_refs: string[];
  source: "ai" | "standard";
}

export interface Contact {
  kind: "email" | "form";
  to: string | null; // email address or form URL; null = not known yet (the Checker warns)
}

export interface DraftInput {
  case_id: string;
  category: Category;
  route: RouteDef;
  platform: string | null; // the platform this notice goes to (null = a website's host)
  recipient: string; // display name of the recipient, e.g. "Instagram" or the website's domain
  contact: Contact;
  items: TemplateItem[];
  evidence: TemplateEvidence[];
  facts: Facts;
  manifest: { sha256: string; db_time: string };
}

export interface RenderedDraft {
  route: LegalRoute;
  variant: string;
  platform: string | null;
  fields: Record<string, unknown>;
  rendered_text: string;
  preview: DraftPreview;
  due_hours: number | null;
}

export const PLATFORM_NAMES: Record<string, string> = {
  instagram: "Instagram", facebook: "Facebook", x: "X (formerly Twitter)", youtube: "YouTube",
  google: "Google", tiktok: "TikTok", reddit: "Reddit", threads: "Threads", telegram: "Telegram",
  pinterest: "Pinterest", linkedin: "LinkedIn", snapchat: "Snapchat", sharechat: "ShareChat",
  moj: "Moj", dailymotion: "Dailymotion",
};

export const platformName = (p: string | null) => (p ? PLATFORM_NAMES[p] ?? p : null);

// Placeholders the filer replaces by hand. Square brackets mark everything that is not filled in.
export const P = {
  rep_name: "[Full name of the authorised representative]",
  rep_email: "[Email address of the authorised representative]",
  rep_phone: "[Phone number of the authorised representative]",
  rep_address: "[Postal address of the authorised representative]",
  authority: "[Letter of authority from Subject A: attach]",
  legal_name: "[Legal name of Subject A: added by the filer]",
  signature: "[Signature of the authorised representative]",
  date: "[Date of filing]",
};

export const COMPLAINANT = "Subject A, via authorised representative";

/** ISO UTC to the second, the format the Checker compares against the evidence. */
export const ts = (iso: string | null) => (iso ? new Date(iso).toISOString().replace(/\.\d{3}Z$/, "Z") : "unknown");

export const CATEGORY_LABEL: Record<string, string> = {
  impersonation: "impersonation of a public figure",
  scam_ad: "a scam advertisement using a public figure's identity",
  morph: "a morphed (digitally altered) image",
  ncii: "intimate imagery shared without consent",
  synthetic_ncii: "synthetic (AI-generated) intimate imagery",
};

/** Numbered list of the content complained of, with what was recorded for each item. */
export function itemsBlock(items: TemplateItem[], notes: Record<string, string>): string {
  return items.map((it, i) => {
    const lines = [`(${i + 1}) ${it.url}`];
    if (it.image_url && it.image_url !== it.url) lines.push(`    Image: ${it.image_url}`);
    lines.push(`    First detected: ${ts(it.first_seen_at)}`);
    if (it.youtube) lines.push(`    YouTube Data API at ${ts(it.youtube.at)}: video ${it.youtube.state}`);
    else if (it.http_status != null) lines.push(`    HTTP status ${it.http_status} when captured at ${ts(it.captured_at)}`);
    if (it.sha256) lines.push(`    SHA-256 of the image: ${it.sha256}`);
    if (it.pdq_hex) lines.push(`    PDQ perceptual hash: ${it.pdq_hex}`);
    if (it.linked_hosts?.length) {
      const list = it.linked_hosts.map((h) => `${h.operator} (${h.host}, ${h.kind.replace("_", " ")})`).join("; ");
      lines.push(`    Links out to (not opened): ${list}`);
    }
    if (notes[it.ref]) lines.push(`    Note: ${notes[it.ref]}`);
    return lines.join("\n");
  }).join("\n");
}

/** Evidence pack summary: manifest hash, sealing time and each record's hash. */
export function evidenceBlock(input: DraftInput): string {
  // Every record for this notice's items, plus the manifest. Records Counsel cited are starred.
  const mine = new Set(input.items.map((i) => i.ref));
  const cited = new Set(input.facts.evidence_refs);
  const rows = input.evidence
    .filter((e) => e.item_ref == null || mine.has(e.item_ref))
    .map((e) => `  ${e.ref}${cited.has(e.ref) ? "*" : ""} ${e.kind}${e.item_ref ? ` (${e.item_ref})` : ""}: ${e.sha256}`);
  return [
    `Evidence pack manifest SHA-256: ${input.manifest.sha256}`,
    `Sealed at (database time): ${ts(input.manifest.db_time)}`,
    "Records (SHA-256 of each record's canonical JSON; * = cited in the description):",
    ...rows,
    "The evidence pack holds response headers, page text, domain registration data and image hashes. It holds no images.",
  ].join("\n");
}

export function representativeBlock(): string {
  return [
    `Complainant: ${COMPLAINANT}`,
    `Legal name: ${P.legal_name}`,
    `Representative: ${P.rep_name}`,
    `Email: ${P.rep_email}`,
    `Phone: ${P.rep_phone}`,
    `Address: ${P.rep_address}`,
    `Authority: ${P.authority}`,
  ].join("\n");
}

export function previewFor(contact: Contact, subject: string, body: string, fields: { label: string; value: string }[]): DraftPreview {
  return contact.kind === "email"
    ? { kind: "email", to: contact.to ?? "", subject, body }
    : { kind: "form", form_url: contact.to ?? "", fields };
}

/** Fields stored on every draft (the Checker and the UI read these). */
export function baseFields(input: DraftInput): Record<string, unknown> {
  return {
    complainant: COMPLAINANT,
    category: input.category,
    recipient: input.recipient,
    recipient_platform: input.platform,
    contact_kind: input.contact.kind,
    contact: input.contact.to,
    item_refs: input.items.map((i) => i.ref),
    urls: input.items.map((i) => i.url),
    description: input.facts.description,
    harm: input.facts.harm,
    item_notes: input.facts.item_notes,
    evidence_refs: input.facts.evidence_refs,
    facts_source: input.facts.source,
    manifest_sha256: input.manifest.sha256,
    route_label: input.route.label,
  };
}
