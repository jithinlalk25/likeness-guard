import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1.0.13";
import { ROUTES } from "../routes.ts";
import { COMPLAINANT, type DraftInput, renderDraft } from "./index.ts";
import { ELEMENT_HEADINGS } from "./take_it_down.ts";

const route = (r: string, v: string) => ROUTES.find((x) => x.route === r && x.variant === v)!;

const input = (o: Partial<DraftInput> = {}): DraftInput => ({
  case_id: "case-1", category: "synthetic_ncii", route: route("it_rules", "ncii"), platform: "instagram",
  recipient: "Instagram", contact: { kind: "form", to: "https://help.example.com/form" },
  items: [{
    ref: "I1", url: "https://instagram.com/p/abc", image_url: null, platform: "instagram", domain: "instagram.com",
    first_seen_at: "2026-11-23T10:00:00.000Z", sha256: "a".repeat(64), pdq_hex: "b".repeat(64), http_status: 200,
    captured_at: "2026-11-23T10:10:00.500Z",
  }],
  evidence: [
    { ref: "E1", kind: "headers", item_ref: "I1", sha256: "1".repeat(64) },
    { ref: "E2", kind: "manifest", item_ref: null, sha256: "2".repeat(64) },
  ],
  facts: { description: "DESC", harm: "HARM", item_notes: { I1: "NOTE" }, evidence_refs: [], source: "ai" },
  manifest: { sha256: "2".repeat(64), db_time: "2026-11-23T10:20:30.123456Z" },
  ...o,
});

Deno.test("every template names the complainant as Subject A via a representative, with placeholders", () => {
  for (const r of ROUTES) {
    const d = renderDraft(input({ route: r, category: r.categories[0] }));
    assert(d.rendered_text.includes(COMPLAINANT) || d.rendered_text.includes("Subject A"), r.variant);
    assert(d.rendered_text.includes("[Full name of the authorised representative]"), r.variant);
    assert(d.rendered_text.includes("https://instagram.com/p/abc"), r.variant);
    assert(d.rendered_text.includes("2".repeat(64)), `${r.variant}: manifest hash`);
    assertEquals(d.due_hours, r.due_hours, r.variant);
    assertEquals(d.fields.facts_source, "ai");
  }
});

Deno.test("IT Rules NCII: two-hour window wording, no sub-rule number, form preview", () => {
  const d = renderDraft(input());
  assert(d.rendered_text.includes("IT Rules 2026 two-hour window"));
  assertFalse(/\b3\s*\(\s*\d\s*\)/.test(d.rendered_text), "no sub-rule number");
  assert(d.rendered_text.includes("First detected: 2026-11-23T10:00:00Z"));
  assert(d.rendered_text.includes("Sealed at (database time): 2026-11-23T10:20:30Z"));
  assert(d.rendered_text.includes("Note: NOTE"));
  assertEquals(d.preview.kind, "form");
  if (d.preview.kind === "form") {
    assertEquals(d.preview.form_url, "https://help.example.com/form");
    assert(d.preview.fields.some((f) => f.label === "URLs of the content" && f.value === "https://instagram.com/p/abc"));
  }
  assertEquals(d.due_hours, 2);
});

Deno.test("IT Rules grievance: 7-day window, email preview to the host's abuse contact", () => {
  const d = renderDraft(input({
    route: route("it_rules", "grievance"), category: "impersonation", platform: null, recipient: "example.org",
    contact: { kind: "email", to: "abuse@registrar.example.com" },
  }));
  assertEquals(d.due_hours, 168);
  assert(d.rendered_text.includes("To: Grievance Officer, example.org"));
  assert(d.rendered_text.includes("7 days"));
  assertEquals(d.preview.kind, "email");
  if (d.preview.kind === "email") {
    assertEquals(d.preview.to, "abuse@registrar.example.com");
    assert(d.preview.subject.startsWith("Grievance under the IT Rules 2026"));
    assertEquals(d.preview.body, d.rendered_text);
  }
});

Deno.test("TAKE IT DOWN: four statutory elements in order, 48 hours", () => {
  const d = renderDraft(input({ route: route("take_it_down", "take_it_down"), contact: { kind: "form", to: null } }));
  const pos = Object.values(ELEMENT_HEADINGS).map((h) => d.rendered_text.indexOf(h));
  assert(pos.every((p) => p >= 0), "all four headings");
  assertEquals([...pos].sort((a, b) => a - b), pos, "in statutory order");
  assert(d.rendered_text.includes("good-faith belief"));
  assertEquals(d.due_hours, 48);
  const el = d.fields.statutory_elements as Record<string, unknown>;
  assertEquals(Object.keys(el), ["signature", "identification", "good_faith_statement", "contact"]);
  assertEquals(d.preview.kind === "form" && d.preview.form_url, ""); // contact not confirmed yet
});

Deno.test("platform forms: field maps, no clock", () => {
  for (const v of ["instagram_impersonation", "facebook_impersonation", "x_impersonation", "youtube_privacy", "google_ncii", "google_legal"]) {
    const r = route("platform_form", v);
    const d = renderDraft(input({ route: r, category: r.categories[0], contact: { kind: "form", to: r.contacts["*"].url } }));
    assertEquals(d.due_hours, null, v);
    assertEquals(d.preview.kind, "form", v);
    if (d.preview.kind === "form") {
      assert(d.preview.fields.length >= 5, v);
      assert(d.preview.fields.some((f) => f.value.includes("https://instagram.com/p/abc")), v);
      assert(d.preview.fields.every((f) => !f.value.includes("undefined")), v);
    }
  }
});

Deno.test("the evidence list covers the notice's own items and the manifest", () => {
  const d = renderDraft(input({
    evidence: [
      { ref: "E1", kind: "headers", item_ref: "I1", sha256: "1".repeat(64) },
      { ref: "E2", kind: "headers", item_ref: "I2", sha256: "3".repeat(64) },
      { ref: "E3", kind: "manifest", item_ref: null, sha256: "2".repeat(64) },
    ],
  }));
  assert(d.rendered_text.includes("1".repeat(64)));
  assertFalse(d.rendered_text.includes("3".repeat(64)));
});

Deno.test("a YouTube Data API capture replaces the HTTP status line", () => {
  const base = input();
  const d = renderDraft(input({
    items: [{ ...base.items[0], http_status: null, youtube: { at: "2026-11-23T10:12:00.000Z", state: "public" } }],
  }));
  assert(d.rendered_text.includes("YouTube Data API at 2026-11-23T10:12:00Z: video public"));
  assertFalse(d.rendered_text.includes("HTTP status"));
});
