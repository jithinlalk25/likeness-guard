// IT Rules 2026 complaint to the platform's (or host's) grievance officer in India.
// Two variants: "ncii" (nudity, sexual content, morphed images: IT Rules 2026 two-hour window) and
// "grievance" (impersonation, scam ads: resolution within 7 days). Shown without a sub-rule number
// because sources disagree on it.
import {
  baseFields, CATEGORY_LABEL, COMPLAINANT, type DraftInput, evidenceBlock, itemsBlock, P, previewFor,
  type RenderedDraft, representativeBlock,
} from "./common.ts";

const RULES = "the Information Technology (Intermediary Guidelines and Digital Media Ethics Code) Rules, 2021, as amended in 2026 (the IT Rules)";

export const LEGAL_BASIS: Record<string, string> = {
  ncii: `This complaint is made under ${RULES} by a person on behalf of the individual concerned. ` +
    "The content listed above exposes, or falsely appears to expose, the private area of the complainant, " +
    "shows the complainant in full or partial nudity or in a sexual act or conduct, or is an impersonation " +
    "in electronic form, including artificially morphed images. The IT Rules require an intermediary to remove " +
    "or disable access to such content within the IT Rules 2026 two-hour window after receiving a complaint.",
  grievance: `This grievance is made under ${RULES}. The content listed above impersonates the complainant ` +
    "or uses the complainant's name and likeness without permission to deceive users. The IT Rules require the " +
    "grievance officer to acknowledge this grievance and resolve it within the grievance resolution window " +
    "(7 days under the 2026 amendment), and the content breaches the intermediary's own rules against " +
    "impersonation and deceptive content.",
};

export const DECLARATION =
  "I declare in good faith that the information in this complaint is accurate to the best of my knowledge, " +
  "that the complainant has not consented to this content, and that I am authorised to act on the complainant's behalf.";

export function renderItRules(input: DraftInput): RenderedDraft {
  const variant = input.route.variant; // ncii | grievance
  const what = CATEGORY_LABEL[input.category] ?? "misuse of a person's likeness";
  const subject = variant === "ncii"
    ? `Urgent complaint under the IT Rules 2026 (two-hour window): ${what}`
    : `Grievance under the IT Rules 2026: ${what}`;
  const body = [
    `To: Grievance Officer, ${input.recipient}`,
    `Subject: ${subject}`,
    "",
    "1. Complainant",
    representativeBlock(),
    "",
    "2. Content complained of",
    itemsBlock(input.items, input.facts.item_notes),
    "",
    "3. Description",
    input.facts.description,
    input.facts.harm,
    "",
    "4. Legal basis",
    LEGAL_BASIS[variant],
    "",
    "5. Request",
    variant === "ncii"
      ? "Please remove or disable access to every item listed above within the IT Rules 2026 two-hour window, preserve the related records, and confirm the action taken."
      : "Please remove the impersonating content or account listed above, preserve the related records, and confirm the action taken within the grievance resolution window.",
    "",
    "6. Evidence",
    evidenceBlock(input),
    "",
    "7. Declaration",
    DECLARATION,
    `Signature: ${P.signature}`,
    `Date: ${P.date}`,
  ].join("\n");

  const formFields = [
    { label: "Complainant", value: COMPLAINANT },
    { label: "Name of the authorised representative", value: P.rep_name },
    { label: "Email", value: P.rep_email },
    { label: "Phone", value: P.rep_phone },
    { label: "Nature of the complaint", value: what },
    { label: "URLs of the content", value: input.items.map((i) => i.url).join("\n") },
    { label: "Description", value: `${input.facts.description} ${input.facts.harm}` },
    { label: "Legal basis", value: LEGAL_BASIS[variant] },
    { label: "Evidence (manifest SHA-256)", value: input.manifest.sha256 },
    { label: "Proof of authority", value: P.authority },
    { label: "Declaration", value: DECLARATION },
  ];
  return {
    route: "it_rules",
    variant,
    platform: input.platform,
    fields: { ...baseFields(input), legal_basis: LEGAL_BASIS[variant], subject },
    rendered_text: body,
    preview: previewFor(input.contact, subject, body, formFields),
    due_hours: input.route.due_hours,
  };
}
