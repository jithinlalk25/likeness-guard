// TAKE IT DOWN Act notice-and-removal request to a covered platform that serves the US.
// A valid request has four elements: (1) a signature of the individual or an authorised person,
// (2) identification and location of the intimate depiction, (3) a brief good-faith statement that
// it is not consensual, (4) contact details. The platform must remove it within 48 hours.
import {
  baseFields, CATEGORY_LABEL, COMPLAINANT, type DraftInput, evidenceBlock, itemsBlock, P, previewFor,
  type RenderedDraft,
} from "./common.ts";

export const ELEMENT_HEADINGS = {
  signature: "Element 1: Signature",
  identification: "Element 2: Identification and location of the content",
  statement: "Element 3: Good-faith statement of non-consent",
  contact: "Element 4: Contact details",
} as const;

export const GOOD_FAITH =
  "The identifiable individual (Subject A) has a good-faith belief that each intimate visual depiction identified " +
  "above is not consensual: Subject A did not consent to its creation or publication.";

export function renderTakeItDown(input: DraftInput): RenderedDraft {
  const what = CATEGORY_LABEL[input.category] ?? "intimate imagery";
  const subject = `TAKE IT DOWN Act removal request: ${what}`;
  const signature = `${P.signature}, authorised person acting on behalf of the identifiable individual (Subject A)`;
  const contact = `${P.rep_name}, ${P.rep_email}, ${P.rep_phone}, ${P.rep_address}`;
  const body = [
    `To: ${input.recipient}, TAKE IT DOWN Act notice and removal process`,
    `Subject: ${subject}`,
    "",
    "This is a removal request under the TAKE IT DOWN Act.",
    `Complainant: ${COMPLAINANT}.`,
    "",
    ELEMENT_HEADINGS.signature,
    signature,
    `Authority: ${P.authority}`,
    "",
    ELEMENT_HEADINGS.identification,
    itemsBlock(input.items, input.facts.item_notes),
    "",
    ELEMENT_HEADINGS.statement,
    GOOD_FAITH,
    input.facts.description,
    input.facts.harm,
    "",
    ELEMENT_HEADINGS.contact,
    contact,
    "",
    "Request",
    "Please remove each depiction listed above, and make reasonable efforts to remove known identical copies, within 48 hours of receiving this request.",
    "",
    "Supporting evidence",
    evidenceBlock(input),
    "",
    `Date: ${P.date}`,
  ].join("\n");

  const formFields = [
    { label: "Signature (physical or electronic)", value: signature },
    { label: "URLs where the content is located", value: input.items.map((i) => i.url).join("\n") },
    { label: "Description of the content", value: `${input.facts.description} ${input.facts.harm}` },
    { label: "Statement of non-consent (good faith)", value: GOOD_FAITH },
    { label: "Contact details", value: contact },
    { label: "Relationship to the person depicted", value: "Authorised representative" },
    { label: "Evidence (manifest SHA-256)", value: input.manifest.sha256 },
  ];
  return {
    route: "take_it_down",
    variant: input.route.variant,
    platform: input.platform,
    fields: {
      ...baseFields(input),
      subject,
      statutory_elements: { signature, identification: input.items.map((i) => i.url), good_faith_statement: GOOD_FAITH, contact },
    },
    rendered_text: body,
    preview: previewFor(input.contact, subject, body, formFields),
    due_hours: input.route.due_hours,
  };
}
