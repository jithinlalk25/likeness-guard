// Legal route registry: which notice routes fit an item's category and platform, with clocks.
// Clocks run from cases.staged_at ("if sent now, due by ..."). Likeness Guard never sends anything.
// `last_verified` is the date a person last checked the contact or form by hand (null = not yet).

import { type Category, INTIMATE } from "./gate.ts";

export type RouteKind = "it_rules" | "take_it_down" | "platform_form";

export interface Contact {
  kind: "email" | "form";
  /** Form URL or published contact page. For it_rules this is the platform's India grievance channel. */
  url: string | null;
  /** Fallback when the platform is unknown: find the host's abuse contact from RDAP evidence. */
  use_rdap_abuse?: boolean;
}

export interface RouteDef {
  route: RouteKind;
  variant: string;
  label: string;
  categories: Category[];
  platforms: string[] | "any";
  due_hours: number | null;
  /** Contact per platform; "*" is the default. */
  contacts: Record<string, Contact>;
  last_verified: string | null;
  note: string;
}

const IMPERSONATION_LIKE: Category[] = ["impersonation", "scam_ad"];
// Large platforms that serve US users (TAKE IT DOWN Act notice-and-removal).
const US_SERVING = ["instagram", "facebook", "x", "youtube", "reddit", "tiktok"];

// India grievance channels as listed by the Grievance Appellate Committee (gac.gov.in) and the platforms.
const META_GRIEVANCE: Contact = { kind: "form", url: "https://help.meta.com/requests/1371776380779082/" };
const GOOGLE_GRIEVANCE: Contact = { kind: "form", url: "https://google.co.in/intl/en/contact/grievance-officer.html" };
const GRIEVANCE: Record<string, Contact> = {
  instagram: META_GRIEVANCE,
  facebook: META_GRIEVANCE,
  x: { kind: "form", url: "https://help.x.com/en/rules-and-policies/x-india" }, // links the grievance officer form
  youtube: GOOGLE_GRIEVANCE,
  google: GOOGLE_GRIEVANCE,
  "*": { kind: "email", url: null, use_rdap_abuse: true },
};

export const ROUTES: RouteDef[] = [
  {
    route: "it_rules",
    variant: "ncii",
    label: "IT Rules 2026: NCII and morphed images (two-hour window)",
    categories: INTIMATE,
    platforms: "any",
    due_hours: 2,
    contacts: GRIEVANCE,
    last_verified: null,
    note: "Platform's India grievance officer. Shown without a sub-rule number (sources disagree).",
  },
  {
    route: "it_rules",
    variant: "grievance",
    label: "IT Rules 2026: grievance (impersonation, scam ads)",
    categories: IMPERSONATION_LIKE,
    platforms: "any",
    due_hours: 168,
    contacts: GRIEVANCE,
    last_verified: null,
    note: "Platform's India grievance officer; resolution window of 7 days.",
  },
  {
    route: "take_it_down",
    variant: "take_it_down",
    label: "TAKE IT DOWN Act notice (48 hours)",
    categories: INTIMATE,
    platforms: US_SERVING,
    due_hours: 48,
    // Each covered platform publishes its own notice process; fill in after the hand-check.
    contacts: { "*": { kind: "form", url: null } },
    last_verified: null,
    note: "Four statutory elements: signature, identification, non-consent statement, contact details.",
  },
  {
    route: "platform_form",
    variant: "instagram_impersonation",
    label: "Instagram impersonation report",
    categories: IMPERSONATION_LIKE,
    platforms: ["instagram"],
    due_hours: null,
    contacts: { "*": { kind: "form", url: "https://help.instagram.com/contact/636276399721841" } },
    last_verified: null,
    note: "Report by the person or an authorised representative.",
  },
  {
    route: "platform_form",
    variant: "facebook_impersonation",
    label: "Facebook impersonation report",
    categories: IMPERSONATION_LIKE,
    platforms: ["facebook"],
    due_hours: null,
    contacts: { "*": { kind: "form", url: null } }, // "Report an impostor account" form; URL to hand-check
    last_verified: null,
    note: "Also used for scam ads that impersonate a public figure.",
  },
  {
    route: "platform_form",
    variant: "x_impersonation",
    label: "X impersonation report",
    categories: IMPERSONATION_LIKE,
    platforms: ["x"],
    due_hours: null,
    contacts: { "*": { kind: "form", url: "https://help.x.com/forms/impersonation" } },
    last_verified: null,
    note: "",
  },
  {
    route: "platform_form",
    variant: "youtube_privacy",
    label: "YouTube privacy complaint",
    categories: [...IMPERSONATION_LIKE, ...INTIMATE],
    platforms: ["youtube"],
    due_hours: null,
    contacts: { "*": { kind: "form", url: "https://support.google.com/youtube/answer/142443" } },
    last_verified: null,
    note: "Covers uniquely identifiable likeness, including AI-generated content.",
  },
  {
    route: "platform_form",
    variant: "google_ncii",
    label: "Google Search: remove non-consensual explicit or fake explicit images",
    categories: INTIMATE,
    platforms: "any",
    due_hours: null,
    contacts: { "*": { kind: "form", url: "https://support.google.com/websearch/answer/6302812" } },
    last_verified: null,
    note: "Delisting from Google Search results; the host still needs its own notice.",
  },
  {
    route: "platform_form",
    variant: "google_legal",
    label: "Google legal removal request",
    categories: IMPERSONATION_LIKE,
    platforms: ["google", "youtube"],
    due_hours: null,
    contacts: { "*": { kind: "form", url: "https://support.google.com/legal/answer/3110420" } },
    last_verified: null,
    note: "For Google-hosted content and ads.",
  },
];

/** Routes that fit a category on a platform (platform null = unknown website). */
export function routesFor(category: Category | null | undefined, platform: string | null | undefined): RouteDef[] {
  if (!category) return [];
  return ROUTES.filter((r) =>
    r.categories.includes(category) &&
    (r.platforms === "any" || (platform != null && r.platforms.includes(platform)))
  );
}

/** Contact for a route on a platform, falling back to the route's default. */
export function contactFor(r: RouteDef, platform: string | null | undefined): Contact | null {
  return (platform && r.contacts[platform]) || r.contacts["*"] || null;
}
