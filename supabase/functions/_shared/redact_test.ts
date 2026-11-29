// Uses made-up names only.
import { assert, assertEquals, assertThrows } from "jsr:@std/assert@1.0.13";
import { makeRedactor, parseList, parseVariants, redactDeep } from "./redact.ts";

const r = makeRedactor(["Meera Kaplan", "Kaplan", "मीरा कपलान"]);

Deno.test("replaces a variant case-insensitively", () => {
  assertEquals(r.redact("New photos of MEERA kaplan at the launch"), "New photos of Subject A at the launch");
});

Deno.test("catches joined, dotted, dashed, underscored and encoded forms", () => {
  assertEquals(r.redact("instagram.com/meerakaplan_official"), "instagram.com/Subject A_official");
  assertEquals(r.redact("meera.kaplan meera-kaplan meera_kaplan"), "Subject A Subject A Subject A");
  assertEquals(r.redact("q=meera%20kaplan&x=meera+kaplan"), "q=Subject A&x=Subject A");
});

Deno.test("prefers the longest variant and handles non-Latin scripts", () => {
  assertEquals(r.redact("Kaplan, or Meera Kaplan"), "Subject A, or Subject A");
  assertEquals(r.redact("मीरा कपलान की तस्वीर"), "Subject A की तस्वीर");
});

Deno.test("leaves other text and null alone", () => {
  assertEquals(r.redact("nothing to see"), "nothing to see");
  assertEquals(r.redact(null), null);
  assertEquals(makeRedactor([]).redact("Meera Kaplan"), "Meera Kaplan");
});

Deno.test("findsName is stable across repeated calls", () => {
  assert(r.findsName("meera kaplan"));
  assert(r.findsName("MeeraKaplan"));
  assert(!r.findsName("someone else"));
  assert(r.findsName("kaplan"));
});

Deno.test("redactDeep walks nested objects and arrays", () => {
  const d = new Date(0);
  const out = redactDeep({ a: "Meera Kaplan", b: [{ c: "kaplan" }, 3, null], d, e: true }, r);
  assertEquals(out, { a: "Subject A", b: [{ c: "Subject A" }, 3, null], d, e: true });
});

Deno.test("matches names in several Indian scripts (made-up names)", () => {
  const m = makeRedactor(["Anu Varghese", "অনু ভার্গিস", "அனு வர்கீஸ்", "అను వర్గీస్", "ਅਨੁ ਵਰਗੀਸ"]);
  assertEquals(m.redact("নতুন ছবি অনু ভার্গিস এর"), "নতুন ছবি Subject A এর");
  assertEquals(m.redact("அனு வர்கீஸ் புகைப்படம்"), "Subject A புகைப்படம்");
  assertEquals(m.redact("#అనువర్గీస్ ఫోటోలు"), "#Subject A ఫోటోలు");
  assertEquals(m.redact("ਅਨੁ_ਵਰਗੀਸ"), "Subject A");
  assert(m.findsName("x ANU VARGHESE x"));
});

Deno.test("matches regardless of Unicode normalization form", () => {
  const m = makeRedactor(["Zoë Quill"]);
  assertEquals(m.redact("Zoë Quill"), "Subject A"); // decomposed ë
});

Deno.test("parseVariants accepts plain or single-quoted JSON", () => {
  assertEquals(parseVariants(`["A B","C"]`), ["A B", "C"]);
  assertEquals(parseVariants(`'["A B","C"]'`), ["A B", "C"]);
  assertEquals(parseVariants(undefined), []);
  assertEquals(parseVariants(`["", 3, "D"]`), ["D"]);
  assertThrows(() => parseVariants("'not json'"));
});

// ---- name parts and relatives (mirrors tools/redact.py); made-up names only
const p = makeRedactor(["Meera Kaplan", "मीरा कपलान", "Jo Brandt"], ["Rohan Dsouza", "Ila Kaplan", "Meera Kaplan"]);

Deno.test("given name alone and surname alone become Subject A", () => {
  assertEquals(p.redact("Meera at the premiere"), "Subject A at the premiere");
  assertEquals(p.redact("KAPLAN's new film"), "Subject A's new film");
  assertEquals(p.redact("meera, again: meera."), "Subject A, again: Subject A.");
});

Deno.test("a short name inside a longer word is left alone; long parts match anywhere", () => {
  assertEquals(p.redact("Meerabai temple"), "Meerabai temple"); // 5 letters: whole words only
  assertEquals(p.redact("kaplanfilms official"), "Subject Afilms official"); // 6+ letters: anywhere
  assertEquals(p.redact("Jo went home"), "Jo went home"); // parts under 3 letters are not terms
  assertEquals(p.redact("Brandt"), "Subject A");
});

Deno.test("hashtags and handles", () => {
  assertEquals(p.redact("#Meera2026 #MeeraKaplan"), "#Subject A2026 #Subject A");
  assertEquals(p.redact("@meera_official @meera.kaplan"), "@Subject A_official @Subject A");
});

Deno.test("Indic-script name parts match with or without attached suffixes", () => {
  assertEquals(p.redact("मीरा की फिल्म"), "Subject A की फिल्म");
  assertEquals(p.redact("कपलान परिवार"), "Subject A परिवार");
  assertEquals(p.redact("मीराबाई मंदिर"), "Subject Aबाई मंदिर"); // non-ASCII terms match anywhere
});

Deno.test("relatives become [related person]; a full variant listed as a relative stays Subject A", () => {
  assertEquals(p.redact("with Rohan Dsouza tonight"), "with [related person] tonight");
  assertEquals(p.redact("rohandsouza and rohan_dsouza"), "[related person] and [related person]");
  assertEquals(p.redact("Rohan alone"), "Rohan alone"); // relatives: full names and joined forms only
  assertEquals(p.redact("Meera Kaplan"), "Subject A"); // also listed as a relative, but Subject A terms are excluded there
  // A relative sharing her surname is replaced whole (longest term first), not as "Ila Subject A".
  assertEquals(p.redact("Ila Kaplan and Kaplan"), "[related person] and Subject A");
  assertEquals(p.redact("#IlaKaplan"), "#[related person]");
});

Deno.test("longest first: a full variant is replaced once", () => {
  assertEquals(p.redact("Meera Kaplan"), "Subject A");
  assertEquals(p.redact("meera  kaplan"), "Subject A");
});

Deno.test("findsName stays on full variants", () => {
  assert(p.findsName("Meera Kaplan news"));
  assert(p.findsName("meerakaplan"));
  assert(!p.findsName("Meera at the premiere"));
  assert(!p.findsName("Kaplan"));
  assert(!p.findsName("Rohan Dsouza"));
});

Deno.test("parseList names the secret in its error", () => {
  assertEquals(parseList(`'["A B"]'`, "SUBJECT_REDACT_EXTRA"), ["A B"]);
  assertThrows(() => parseList("nope", "SUBJECT_REDACT_EXTRA"), Error, "SUBJECT_REDACT_EXTRA");
});

Deno.test("hasAnyNameTerm: any Subject A term or relative, same boundary rules", () => {
  for (const s of ["Meera Kaplan", "Meera at the premiere", "kaplan", "#Meera2026", "@meera_official", "kaplanfilms",
    "मीरा की फिल्म", "with Rohan Dsouza", "rohan_dsouza"]) {
    assert(p.hasAnyNameTerm(s), s);
    assert(p.hasAnyNameTerm(s), `${s} (second call)`); // no global-regex state between calls
  }
  for (const s of ["Meerabai temple", "Jo went home", "Rohan alone", "Subject A and [related person]", "", null]) {
    assert(!p.hasAnyNameTerm(s), String(s));
  }
  assert(!makeRedactor([]).hasAnyNameTerm("Meera Kaplan"));
  // Whatever redact() leaves behind has no name term.
  assert(!p.hasAnyNameTerm(p.redact("Meera, Kaplan, #MeeraKaplan, rohandsouza, मीरा")));
});

Deno.test("shared surname: a relative's full name wins over her surname alone", () => {
  const s = makeRedactor(["Mira Kapoorx"], ["Ravi Kapoorx"]);
  assertEquals(s.redact("with Ravi Kapoorx"), "with [related person]");
  assertEquals(s.redact("RAVI KAPOORX, Mira Kapoorx and Kapoorx"), "[related person], Subject A and Subject A");
  assertEquals(s.redact("@ravi_kapoorx #RaviKapoorx"), "@[related person] #[related person]");
  assert(!/ravi/i.test(s.redact("Ravi Kapoorx")!));
  assert(s.hasAnyNameTerm("Ravi Kapoorx") && s.hasAnyNameTerm("Kapoorx") && !s.hasAnyNameTerm("Ravi"));
});

Deno.test("non-ASCII terms match with attached case suffixes; short ASCII terms keep boundaries", () => {
  // Made-up names: Telugu "Lata Varma" with a suffix glued on, Tamil and Bengali short parts.
  const t = makeRedactor(["Lata Varma", "లలిత వర్మ", "லதா வர்மா", "লতা বর্মা"], ["రవి వర్మ", "Ravi Varma"]);
  assertEquals(t.redact("లలితకు అవార్డు"), "Subject Aకు అవార్డు"); // dative suffix attached
  assertEquals(t.redact("వర్మగారి సినిమా"), "Subject Aగారి సినిమా");
  assertEquals(t.redact("லதாவின் படம்"), "Subject Aவின் படம்"); // Tamil genitive suffix
  assertEquals(t.redact("লতার ছবি"), "Subject Aর ছবি"); // Bengali genitive suffix
  assertEquals(t.redact("రవి వర్మతో"), "[related person]తో"); // relative, longest first, suffix attached
  assertEquals(t.redact("Latacrest hotel"), "Latacrest hotel"); // short ASCII part keeps its boundary
  assertEquals(t.redact("Lata's award"), "Subject A's award");
  assertEquals(t.redact("లత"), "లత"); // under 3 code points: not a name part on its own
  assert(t.hasAnyNameTerm("లలితకు"));
  assert(!t.findsName("లలితకు అవార్డు")); // name_match still needs a full variant
});


// ---- percent-encoded names: the dashboard decodes URL paths before showing them (made-up names only)
Deno.test("a name hidden in %-escapes is redacted in its decoded form", () => {
  assertEquals(r.redact("https://x.test/tag/%4Deera%5fkaplan/p"), "https://x.test/tag/Subject A/p"); // mixed-case hex
  assertEquals(r.redact("https://x.test/u/%6d%65%65%72%61?ref=1"), "https://x.test/u/Subject A?ref=1");
  const hindi = encodeURIComponent("मीरा कपलान");
  assertEquals(r.redact(`https://x.test/wiki/${hindi}`), "https://x.test/wiki/Subject A");
  assertEquals(r.redact(`https://x.test/wiki/${hindi.toLowerCase()}`), "https://x.test/wiki/Subject A");
  assertEquals(r.redact(`q=${encodeURIComponent("मीरा की फिल्म")}`), "q=Subject A की फिल्म");
  assertEquals(p.redact("https://x.test/%52ohan_dsouza"), "https://x.test/[related person]");
});

Deno.test("double encoding, '+' as a space, and malformed or partial escapes", () => {
  assertEquals(r.redact(`/s/${encodeURIComponent(encodeURIComponent("मीरा"))}`), "/s/Subject A"); // %25E0%25A4...
  const m = makeRedactor(["Jo Li"]); // both parts under 3 letters: only the full name is a term
  assertEquals(m.redact("?q=%4Ao++Li"), "?q=Subject A");
  // A truncated UTF-8 sequence and stray "%" do not stop the rest from being decoded.
  assertEquals(
    r.redact(`/a/${encodeURIComponent("मीरा")}%E0%A4/100%/%zz`),
    "/a/Subject A�/100%/%zz",
  );
});

Deno.test("text with escapes but no hidden name is left exactly as it was", () => {
  assertEquals(r.redact("https://x.test/caf%C3%A9?q=a+b&p=100%"), "https://x.test/caf%C3%A9?q=a+b&p=100%");
  assertEquals(r.redact("Meera Kaplan, 100% C++"), "Subject A, 100% C++");
  assertEquals(r.redact("meera%20kaplan+x"), "Subject A+x");
});

Deno.test("nothing a decoder can reveal survives redact(); hasAnyNameTerm sees encoded names", () => {
  for (const s of ["/%4Deera", `/${encodeURIComponent("मीरा कपलान")}`, "/%254Deera%2520Kaplan", "/%52ohan%5FDsouza"]) {
    assert(p.hasAnyNameTerm(s), s);
    const out = p.redact(s)!;
    assert(!p.hasAnyNameTerm(out), s);
    assert(!p.hasAnyNameTerm(decodeURIComponent(out)), s); // what the dashboard would show
  }
  assert(!p.hasAnyNameTerm("caf%C3%A9 100% %zz"));
});
