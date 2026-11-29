// Platform report forms, as field maps that follow each form's questions. A person fills the real
// form by copying these values; nothing is submitted. No legal clock (the Watcher re-checks instead).
import {
  baseFields, CATEGORY_LABEL, COMPLAINANT, type DraftInput, evidenceBlock, P, previewFor, type RenderedDraft,
} from "./common.ts";

type Field = { label: string; value: string };
type FieldMap = (input: DraftInput, urls: string, description: string) => Field[];

const rep: Field[] = [
  { label: "Who is filing", value: "An authorised representative of the person concerned" },
  { label: "Representative's full name", value: P.rep_name },
  { label: "Representative's email", value: P.rep_email },
];

const impersonation: FieldMap = (input, urls, description) => [
  ...rep,
  { label: "Name of the person being impersonated", value: P.legal_name },
  { label: `Link(s) to the impersonating ${input.recipient} account or content`, value: urls },
  { label: "Describe the issue", value: description },
  { label: "Proof of identity and authority", value: `${P.authority}; [Government ID of Subject A: attach]` },
];

export const FIELD_MAPS: Record<string, FieldMap> = {
  instagram_impersonation: impersonation,
  facebook_impersonation: impersonation,
  x_impersonation: impersonation,
  youtube_privacy: (input, urls, description) => [
    ...rep,
    { label: "Your relationship to the person in the video", value: "Authorised representative" },
    { label: "Video URL(s)", value: urls },
    { label: "How is the person uniquely identifiable?", value: "Face, name and likeness of the complainant" },
    {
      label: "Is the content altered or synthetic (made with AI)?",
      value: ["synthetic_ncii", "morph"].includes(input.category) ? "Yes" : "[Yes or no: the filer confirms]",
    },
    { label: "Describe the privacy violation", value: description },
  ],
  google_ncii: (_input, urls, description) => [
    ...rep,
    { label: "Country", value: "India" },
    { label: "Removal type", value: "Non-consensual explicit or intimate imagery, including fake or synthetic imagery" },
    { label: "URLs of the pages or images to remove from Google Search", value: urls },
    { label: "Search queries that show the content", value: "[Search queries: added by the filer]" },
    { label: "Describe the content", value: description },
    { label: "Confirm the content was published without consent", value: "Yes" },
  ],
  google_legal: (_input, urls, description) => [
    ...rep,
    { label: "Country", value: "India" },
    { label: "Legal issue", value: "Impersonation and misuse of a person's name and likeness" },
    { label: "URLs of the content", value: urls },
    { label: "Explain why the content is unlawful", value: description },
    { label: "Signature", value: P.signature },
  ],
};

export function renderPlatformForm(input: DraftInput): RenderedDraft {
  const map = FIELD_MAPS[input.route.variant];
  if (!map) throw new Error(`no field map for ${input.route.variant}`);
  const urls = input.items.map((i) => i.url).join("\n");
  const description = `${input.facts.description} ${input.facts.harm}`;
  const fields = map(input, urls, description);
  const subject = `${input.route.label}: ${CATEGORY_LABEL[input.category] ?? input.category}`;
  const text = [
    subject,
    `Filed for: ${COMPLAINANT}`,
    "",
    ...fields.map((f) => `${f.label}:\n${f.value}`),
    "",
    "Evidence",
    evidenceBlock(input),
  ].join("\n");
  return {
    route: "platform_form",
    variant: input.route.variant,
    platform: input.platform,
    fields: { ...baseFields(input), form_fields: fields },
    rendered_text: text,
    preview: previewFor({ kind: "form", to: input.contact.to }, subject, text, fields),
    due_hours: null,
  };
}
