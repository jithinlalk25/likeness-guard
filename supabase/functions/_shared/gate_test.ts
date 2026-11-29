import { assert, assertEquals, assertFalse } from "jsr:@std/assert@1.0.13";
import { describeGate, faceBand, gate, type GateInput, type LlmVerdict, parseVerdict, RULE_HELP, RULE_LABELS } from "./gate.ts";
import { routesFor } from "./routes.ts";

const cfg = { gate_version: "g1" };
const bands = { certain: 0.6, confident: 0.5, uncertain: 0.4, weak: 0.3 };

const verdict = (o: Partial<LlmVerdict> = {}): LlmVerdict => ({
  category: "impersonation",
  is_news: false,
  is_parody_or_fan: false,
  is_commentary: false,
  minor_risk: false,
  first_person_bio: true,
  claims_official: true,
  recommendation: "approve",
  confidence: "high",
  reasons: ["Profile claims to be the official account."],
  ...o,
});

const input = (o: Partial<GateInput> = {}): GateInput => ({
  allowlisted: false,
  face_band: "certain",
  pdq_match: false,
  pdq_confirmed_match: false,
  name_match: true,
  domain_class: "social",
  platform: "instagram",
  nsfw_label: "safe",
  other_faces: 0,
  llm: verdict(),
  has_route: true,
  ...o,
});

Deno.test("faceBand thresholds", () => {
  assertEquals(faceBand(0.61, bands), "certain");
  assertEquals(faceBand(0.60, bands), "certain");
  assertEquals(faceBand(0.55, bands), "confident");
  assertEquals(faceBand(0.45, bands), "uncertain");
  assertEquals(faceBand(0.30, bands), "weak");
  assertEquals(faceBand(0.29, bands), "none");
  assertEquals(faceBand(null, bands), "none");
});

Deno.test("R1 possible minor beats everything, including the allowlist", () => {
  const r = gate(input({ allowlisted: true, llm: verdict({ minor_risk: true }) }), cfg);
  assertEquals(r.route, "minor_stop");
  assertEquals(r.rules_fired, ["R1"]);
  assertEquals(r.gate_version, "g1");
  // also beats a known re-upload and a no-signal item
  assertEquals(gate(input({ pdq_confirmed_match: true, pdq_match: true, llm: verdict({ minor_risk: true }) }), cfg).route, "minor_stop");
  assertEquals(gate(input({ face_band: "none", name_match: false, llm: verdict({ minor_risk: true }) }), cfg).route, "minor_stop");
});

Deno.test("R0 allowlisted -> ignore, before identity checks and auto rules", () => {
  const r = gate(input({ allowlisted: true, pdq_confirmed_match: true, pdq_match: true }), cfg);
  assertEquals(r.route, "ignore");
  assertEquals(r.rules_fired, ["R0"]);
});

Deno.test("R2 no identity signal -> ignore (also with no AI verdict)", () => {
  const r = gate(input({ face_band: "none", pdq_match: false, name_match: false, llm: null }), cfg);
  assertEquals(r.route, "ignore");
  assertEquals(r.rules_fired, ["R2"]);
  // any one signal is enough to escape R2
  assert(gate(input({ face_band: "weak", name_match: false }), cfg).route !== "ignore");
  assert(gate(input({ face_band: "none", name_match: true }), cfg).route !== "ignore");
  assert(gate(input({ face_band: "none", name_match: false, pdq_match: true }), cfg).route !== "ignore");
});

Deno.test("R2b unrelated with weak or no face -> ignore; with a stronger face it is not ignored", () => {
  for (const face_band of ["weak", "none"] as const) {
    const r = gate(input({ face_band, llm: verdict({ category: "unrelated" }) }), cfg);
    assertEquals(r.route, "ignore");
    assertEquals(r.rules_fired, ["R2b"]);
  }
  const r = gate(input({ face_band: "uncertain", llm: verdict({ category: "unrelated" }) }), cfg);
  assertEquals(r.route, "review");
  // g6: an uncertain face is ignored too when the AI rejects it as unrelated; a confident face never is
  const rej = verdict({ category: "unrelated", recommendation: "reject", confidence: "medium" });
  assertEquals(gate(input({ face_band: "uncertain", llm: rej }), cfg).rules_fired, ["R2b"]);
  assertEquals(gate(input({ face_band: "confident", llm: rej }), cfg).route, "review");
});

Deno.test("g6: R2d weak or no face with no sign of harm -> ignore", () => {
  const unsure = verdict({ category: "unknown", recommendation: "escalate", confidence: "low", first_person_bio: false, claims_official: false });
  const base = { face_band: "weak" as const, nsfw_label: "safe" as const, domain_class: "unknown" as const, llm: unsure };
  assertEquals(gate(input(base), cfg).rules_fired, ["R2d"]);
  for (const category of ["news", "fan_or_parody"] as const) {
    assertEquals(gate(input({ ...base, face_band: "none", llm: { ...unsure, category } }), cfg).rules_fired, ["R2d"]);
  }
  assertEquals(gate(input({ ...base, nsfw_label: "suggestive" }), cfg).rules_fired, ["R2d"]);
  assertEquals(gate(input({ ...base, nsfw_label: null }), cfg).rules_fired, ["R2d"]);
  // each failing condition: R2d must not fire and the item must not be ignored
  const fails: [string, Partial<GateInput>][] = [
    ["uncertain face", { face_band: "uncertain" }],
    ["confident face", { face_band: "confident" }],
    ["PDQ match", { pdq_match: true }],
    ["sexual image", { nsfw_label: "sexual" }],
    ["scam domain", { domain_class: "scam" }],
    ["adult domain", { domain_class: "adult", name_in_listing: false }],
    ["AI approves", { llm: { ...unsure, recommendation: "approve", confidence: "high" } }],
    ["intimate category", { llm: { ...unsure, category: "synthetic_ncii" } }],
    ["morph category", { llm: { ...unsure, category: "morph" } }],
    ["scam category", { llm: { ...unsure, category: "scam_ad" } }],
    ["impersonation category", { llm: { ...unsure, category: "impersonation" } }],
    ["AI model tag", { tags: ["voice_model"] }],
    ["no verdict", { llm: null }],
  ];
  for (const [why, o] of fails) {
    const g = gate(input({ ...base, ...o }), cfg);
    assert(!g.rules_fired.includes("R2d"), why);
    assert(g.route !== "ignore", why);
  }
  assertEquals(gate(input({ ...base, llm: { ...unsure, minor_risk: true } }), cfg).route, "minor_stop");
});

Deno.test("R2c likely legitimate news or fan content -> ignore", () => {
  const news = verdict({ category: "news", is_news: true, recommendation: "reject", confidence: "high", first_person_bio: false, claims_official: false });
  const base = { llm: news, domain_class: "news" as const, nsfw_label: "safe" as const, face_band: "certain" as const };
  const g3 = { gate_version: "g3" };
  const r = gate(input(base), g3);
  assertEquals(r.route, "ignore");
  assertEquals(r.rules_fired, ["R2c"]);
  assertEquals(r.gate_version, "g3");
  assertEquals(gate(input({ ...base, nsfw_label: null }), g3).rules_fired, ["R2c"]);
  // g6: NudeNet's "suggestive" no longer blocks R2c (it labels ordinary red-carpet photos so)
  assertEquals(gate(input({ ...base, nsfw_label: "suggestive" }), g3).rules_fired, ["R2c"]);
  assertEquals(gate(input({ ...base, llm: { ...news, category: "fan_or_parody", confidence: "medium" } }), g3).rules_fired, ["R2c"]);
  // each failing condition: R2c must not fire
  const fails: [string, Partial<GateInput>][] = [
    ["adult domain", { domain_class: "adult" }],
    ["sexual image", { nsfw_label: "sexual" }],
    ["low confidence", { llm: { ...news, confidence: "low" } }],
    ["escalate", { llm: { ...news, recommendation: "escalate" } }],
    ["approve", { llm: { ...news, recommendation: "approve" } }],
    ["PDQ match", { pdq_match: true }],
    ["scam category", { llm: { ...news, category: "scam_ad" } }],
    ["impersonation category", { llm: { ...news, category: "impersonation" } }],
    ["no verdict", { llm: null }],
  ];
  for (const [why, o] of fails) {
    const g = gate(input({ ...base, ...o }), g3);
    assert(!g.rules_fired.includes("R2c"), why);
    assert(g.route !== "ignore", why);
  }
  // minor risk: R1 wins, never R2c
  assertEquals(gate(input({ ...base, llm: { ...news, minor_risk: true } }), g3).route, "minor_stop");
  // allowlist still first
  assertEquals(gate(input({ ...base, allowlisted: true }), g3).rules_fired, ["R0"]);
});

Deno.test("g4: A5 adult site + full name in listing -> auto, without face or image checks", () => {
  const g4 = { gate_version: "g4" };
  const base = {
    domain_class: "adult" as const, platform: null, face_band: "none" as const, nsfw_label: null, name_in_listing: true,
    llm: verdict({ category: "unknown", recommendation: "escalate", confidence: "low", first_person_bio: false, claims_official: false }),
  };
  const r = gate(input(base), g4);
  assertEquals(r.route, "auto");
  assertEquals(r.rules_fired, ["A5"]); // R5, R6, R7 would have fired; A5 comes first
  // minor risk beats A5
  assertEquals(gate(input({ ...base, llm: { ...base.llm, minor_risk: true } }), g4).route, "minor_stop");
  // allowlist beats A5
  assertEquals(gate(input({ ...base, allowlisted: true }), g4).rules_fired, ["R0"]);
  // no full name in title/URL/snippet -> review with R8, never ignored by R2
  const noName = gate(input({ ...base, name_in_listing: false, name_match: false }), g4);
  assertEquals(noName.route, "review");
  assert(noName.rules_fired.includes("R8"));
  // unrelated verdict on an adult site is not ignored either
  assertEquals(gate(input({ ...base, name_in_listing: false, llm: verdict({ category: "unrelated", recommendation: "reject" }) }), g4).route, "review");
  // no Analyst verdict -> review (minor risk unknown)
  assertEquals(gate(input({ ...base, llm: null }), g4).route, "review");
  // g6: A5 needs an intimate (or unknown) reading; the other categories go to a person
  for (const category of ["ncii", "synthetic_ncii", "morph"] as const) {
    assertEquals(gate(input({ ...base, llm: { ...base.llm, category } }), g4).rules_fired, ["A5"]);
  }
  for (const category of ["unrelated", "news", "fan_or_parody", "scam_ad", "impersonation"] as const) {
    const g = gate(input({ ...base, llm: { ...base.llm, category, recommendation: "reject" } }), g4);
    assertEquals(g.route, "review", category);
  }
});

Deno.test("g4: non-adult domains are unchanged by A5/R8", () => {
  const g4 = { gate_version: "g4" };
  for (const domain_class of ["news", "social", "unknown", null] as const) {
    const a = gate(input({ domain_class, name_in_listing: true }), g4);
    const b = gate(input({ domain_class }), g4);
    assertEquals(a.route, b.route);
    assertEquals(a.rules_fired, b.rules_fired);
    assertFalse(a.rules_fired.includes("A5") || a.rules_fired.includes("R8"));
  }
  assertEquals(gate(input({ domain_class: "unknown", face_band: "none", name_match: false, name_in_listing: true }), g4).rules_fired, ["R2"]);
});

Deno.test("g5: AI likeness/voice models (no image) reach review via R9, never ignored by R2/R2b/R2c", () => {
  const g5 = { gate_version: "g5" };
  const base = { tags: ["likeness_model"], face_band: "none" as const, nsfw_label: null, name_match: false, domain_class: "unknown" as const, platform: null };
  for (const llm of [
    null,
    verdict({ category: "unrelated", recommendation: "reject", confidence: "high" }),
    verdict({ category: "fan_or_parody", recommendation: "reject", confidence: "high", first_person_bio: false, claims_official: false }),
    verdict({ category: "impersonation", recommendation: "approve", confidence: "high" }),
  ]) {
    const r = gate(input({ ...base, llm }), g5);
    assertEquals(r.route, "review", JSON.stringify(llm?.category));
    assert(r.rules_fired.includes("R9"));
  }
  assertEquals(gate(input({ ...base, tags: ["voice_model"], llm: null }), g5).route, "review");
  assertEquals(gate(input({ ...base, llm: verdict({ minor_risk: true }) }), g5).route, "minor_stop");
  assertEquals(gate(input({ ...base, allowlisted: true }), g5).rules_fired, ["R0"]);
  // other tags change nothing: R2 still ignores an item with no signal
  assertEquals(gate(input({ ...base, tags: ["news_lead"], llm: null }), g5).rules_fired, ["R2"]);
});

Deno.test("R3 news by domain class or by the AI", () => {
  assertEquals(gate(input({ domain_class: "news" }), cfg).rules_fired, ["R3"]);
  assertEquals(gate(input({ llm: verdict({ is_news: true }) }), cfg).rules_fired, ["R3"]);
});

Deno.test("R4 parody, fan or commentary", () => {
  assertEquals(gate(input({ llm: verdict({ is_parody_or_fan: true }) }), cfg).rules_fired, ["R4"]);
  assertEquals(gate(input({ llm: verdict({ is_commentary: true }) }), cfg).rules_fired, ["R4"]);
});

Deno.test("R5 weak face without PDQ match; a PDQ match lifts it", () => {
  for (const face_band of ["uncertain", "weak", "none"] as const) {
    assert(gate(input({ face_band }), cfg).rules_fired.includes("R5"), face_band);
  }
  assert(!gate(input({ face_band: "uncertain", pdq_match: true }), cfg).rules_fired.includes("R5"));
  assert(!gate(input({ face_band: "confident" }), cfg).rules_fired.includes("R5"));
});

Deno.test("R6 AI unsure, and a missing verdict counts as unsure", () => {
  assertEquals(gate(input({ llm: verdict({ recommendation: "escalate" }) }), cfg).rules_fired, ["R6"]);
  assertEquals(gate(input({ llm: verdict({ confidence: "medium" }) }), cfg).rules_fired, ["R6"]);
  const r = gate(input({ llm: null }), cfg);
  assertEquals(r.route, "review");
  assert(r.rules_fired.includes("R6"));
});

Deno.test("R7 no route", () => {
  assertEquals(gate(input({ has_route: false }), cfg).rules_fired, ["R7"]);
});

Deno.test("review flags accumulate in rule order", () => {
  const r = gate(input({
    domain_class: "news",
    face_band: "weak",
    has_route: false,
    llm: verdict({ is_commentary: true, recommendation: "reject", confidence: "low" }),
  }), cfg);
  assertEquals(r.route, "review");
  assertEquals(r.rules_fired, ["R3", "R4", "R5", "R6", "R7"]);
});

Deno.test("review flags beat auto rules (a known re-upload on a news site is reviewed)", () => {
  const r = gate(input({ domain_class: "news", pdq_match: true, pdq_confirmed_match: true }), cfg);
  assertEquals(r.route, "review");
  assertEquals(r.rules_fired, ["R3"]);
});

Deno.test("A1 known re-upload", () => {
  const r = gate(input({ pdq_match: true, pdq_confirmed_match: true, llm: verdict({ category: "morph" }) }), cfg);
  assertEquals(r.route, "auto");
  assertEquals(r.rules_fired, ["A1"]);
});

Deno.test("A2 impersonation needs all five conditions", () => {
  assertEquals(gate(input({ face_band: "confident" }), cfg).rules_fired, ["A2"]);
  assertEquals(gate(input({ name_match: false }), cfg).rules_fired, ["R99"]);
  assertEquals(gate(input({ llm: verdict({ first_person_bio: false }) }), cfg).rules_fired, ["R99"]);
  assertEquals(gate(input({ llm: verdict({ claims_official: false }) }), cfg).rules_fired, ["R99"]);
});

Deno.test("A3 scam ad needs a certain face", () => {
  const sc = verdict({ category: "scam_ad", first_person_bio: false, claims_official: false });
  assertEquals(gate(input({ llm: sc }), cfg).rules_fired, ["A3"]);
  assertEquals(gate(input({ llm: sc, face_band: "confident" }), cfg).rules_fired, ["R99"]);
});

Deno.test("A4 intimate clear-cut: certain face, no other faces, NSFW sexual, unknown domain", () => {
  const nc = verdict({ category: "ncii", first_person_bio: false, claims_official: false });
  const base = { llm: nc, nsfw_label: "sexual" as const, domain_class: "unknown" as const, platform: null };
  assertEquals(gate(input(base), cfg).rules_fired, ["A4"]);
  // g4: adult sites go through A5 (name in listing) or R8 review; their images are never checked
  assertEquals(gate(input({ ...base, domain_class: "adult", name_in_listing: true }), cfg).rules_fired, ["A5"]);
  assertEquals(gate(input({ ...base, domain_class: "adult" }), cfg).rules_fired, ["R8"]);
  assertEquals(gate(input({ ...base, domain_class: "unknown" }), cfg).rules_fired, ["A4"]);
  assertEquals(gate(input({ ...base, domain_class: null }), cfg).rules_fired, ["A4"]);
  assertEquals(gate(input({ ...base, other_faces: 1 }), cfg).rules_fired, ["R99"]);
  assertEquals(gate(input({ ...base, nsfw_label: "safe" }), cfg).rules_fired, ["R99"]);
  assertEquals(gate(input({ ...base, nsfw_label: "suggestive" }), cfg).rules_fired, ["R99"]); // g2
  assertEquals(gate(input({ ...base, nsfw_label: null }), cfg).rules_fired, ["R99"]);
  assertEquals(gate(input({ ...base, domain_class: "social" }), cfg).rules_fired, ["R99"]);
  assertEquals(gate(input({ ...base, face_band: "confident" }), cfg).rules_fired, ["R99"]);
});

Deno.test("g2: morph + certain face + suggestive -> review; sexual -> auto", () => {
  const morph = verdict({ category: "morph", first_person_bio: false, claims_official: false });
  const base = { llm: morph, face_band: "certain" as const, domain_class: "unknown" as const, platform: null };
  const sug = gate(input({ ...base, nsfw_label: "suggestive" }), { gate_version: "g2" });
  assertEquals(sug.route, "review");
  assertEquals(sug.rules_fired, ["R99"]);
  assertEquals(sug.gate_version, "g2");
  const sex = gate(input({ ...base, nsfw_label: "sexual" }), { gate_version: "g2" });
  assertEquals(sex.route, "auto");
  assertEquals(sex.rules_fired, ["A4"]);
});

Deno.test("R99 default review", () => {
  const r = gate(input({ llm: verdict({ category: "unknown" }) }), cfg);
  assertEquals(r.route, "review");
  assertEquals(r.rules_fired, ["R99"]);
});

Deno.test("llm_code_disagreement when the AI said approve/high but code chose review or ignore", () => {
  assert(gate(input({ domain_class: "news" }), cfg).llm_code_disagreement);
  assert(gate(input({ allowlisted: true }), cfg).llm_code_disagreement);
  assert(!gate(input(), cfg).llm_code_disagreement); // auto
  assert(!gate(input({ llm: verdict({ confidence: "low" }) }), cfg).llm_code_disagreement);
  assert(!gate(input({ llm: null }), cfg).llm_code_disagreement);
});

Deno.test("gate wired to the route registry: news and fan categories have no route", () => {
  assertEquals(routesFor("news", "instagram").length, 0);
  assertEquals(routesFor("fan_or_parody", null).length, 0);
  assert(routesFor("impersonation", "instagram").some((r) => r.variant === "instagram_impersonation"));
  assert(routesFor("ncii", null).some((r) => r.route === "it_rules" && r.due_hours === 2));
});

Deno.test("parseVerdict accepts a valid verdict and rejects bad shapes", () => {
  assertEquals(parseVerdict(verdict())?.category, "impersonation");
  assertEquals(parseVerdict({ ...verdict(), category: "other" }), null);
  assertEquals(parseVerdict({ ...verdict(), minor_risk: "no" }), null);
  assertEquals(parseVerdict(null), null);
  assertEquals(parseVerdict({ ...verdict(), prompt_version: "v2" })?.category, "impersonation"); // extra field ignored
  assertEquals(parseVerdict({ ...verdict(), reasons: ["a", "b", "c", "d"] })?.reasons.length, 3);
});

Deno.test("describeGate uses rule labels only", () => {
  assertEquals(describeGate(gate(input({ domain_class: "news", face_band: "weak" }), cfg)),
    "Held for review: news, weak face match");
});

Deno.test("every rule code has a short label and one help sentence", () => {
  const codes = ["R0", "R1", "R2", "R2b", "R2c", "R2d", "R3", "R4", "R5", "R6", "R7", "R8", "R9", "A1", "A2", "A3", "A4", "A5", "R99"];
  assertEquals(Object.keys(RULE_LABELS).sort(), [...codes].sort());
  assertEquals(Object.keys(RULE_HELP).sort(), [...codes].sort());
  for (const c of codes) {
    assert(RULE_LABELS[c].length <= 40, `label too long: ${c}`);
    assert(/^[A-Z].*\.$/.test(RULE_HELP[c]), `help must be one sentence: ${c}`);
  }
});
