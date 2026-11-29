// Keeps Subject A anonymous. Mirrors tools/redact.py:
// - every name variant (SUBJECT_NAME_VARIANTS), its joined forms (handles, hashtags, URL slugs)
//   and each name part on its own (3+ letters) -> "Subject A"
// - close relatives' names (SUBJECT_REDACT_EXTRA) and their joined forms -> "[related person]"
// Matching is case-insensitive on NFC text. Multi-word forms, joined forms and words of 6+
// characters match anywhere, and so does any term with non-ASCII characters (Indic scripts attach
// suffixes directly to names); short ASCII words only as whole words (not next to a letter). One pass over both lists, longest
// term first, so a relative who shares her surname is replaced as a whole ("[related person]")
// instead of leaving their given name behind.
// Text with %-escapes is also read the way a URL reaches the screen ("+" as a space, up to 3 layers
// of escapes decoded; the dashboard decodes URL paths). If a term shows only there, redact() returns
// the decoded text, redacted, so no encoded name survives.
// findsName() is narrower on purpose: only full variants count as a name match.
// hasAnyNameTerm() is the broad check (anything redact() would replace), e.g. for the Checker.

export const REPLACEMENT = "Subject A";
export const RELATED = "[related person]";

export interface Redactor {
  redact(s: string | null): string | null;
  findsName(s: string | null): boolean;
  hasAnyNameTerm(s: string | null): boolean;
}

const SEPARATORS = ["", ".", "_", "-", "+", "%20"];
const NOT_LETTER_BEFORE = "(?<![\\p{L}\\p{M}])";
const NOT_LETTER_AFTER = "(?![\\p{L}\\p{M}])";

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const length = (s: string) => [...s].length; // code points, not UTF-16 units
const key = (t: string) => t.toLowerCase().split(/\s+/).join(" ");
const clean = (list: string[]) => list.map((v) => v.normalize("NFC").trim()).filter(Boolean);

/** The name itself plus, for multi-word names, its forms joined by "", ".", "_", "-", "+", "%20". */
function joinedForms(name: string): string[] {
  const parts = name.split(/\s+/);
  return parts.length > 1 ? [name, ...SEPARATORS.map((sep) => parts.join(sep))] : [name];
}

function termPattern(terms: Iterable<string>): RegExp | null {
  const alts = [...new Set(terms)]
    .sort((a, b) => length(b) - length(a))
    .map((t) => {
      const body = t.split(/\s+/).map(escape).join("\\s+");
      // Indic scripts attach case suffixes directly to names, so non-ASCII terms match anywhere.
      const anywhere = /\s/.test(t) || length(t) >= 6 || /[._\-+%]/.test(t) || /[^\x00-\x7F]/.test(t);
      return anywhere ? body : NOT_LETTER_BEFORE + body + NOT_LETTER_AFTER;
    });
  return alts.length ? new RegExp(alts.join("|"), "giu") : null;
}

const ESCAPES = /(?:%[0-9a-f]{2})+/gi;
const utf8 = new TextDecoder(); // not fatal: a malformed byte sequence becomes U+FFFD instead of throwing
const decodeRun = (run: string) => utf8.decode(Uint8Array.from(run.slice(1).split("%"), (h) => parseInt(h, 16)));

/**
 * The text as a URL can show it: "+" read as a space, then each layer of %XX escapes decoded
 * (%2520 -> %20 -> " "), at most 3. Mixed-case hex, stray "%" and broken UTF-8 never throw.
 */
function urlForms(s: string): string[] {
  const forms = [s.replace(/\+/g, " ")];
  for (let i = 0; i < 3; i++) {
    const next = forms[i].replace(ESCAPES, decodeRun);
    if (next === forms[i]) break;
    forms.push(next);
  }
  return forms.map((f) => f.normalize("NFC"));
}

/** Builds a redactor from explicit lists (tests pass made-up names). */
export function makeRedactor(variants: string[], related: string[] = []): Redactor {
  const names = clean(variants);
  const subject = new Set<string>();
  for (const v of names) {
    for (const f of joinedForms(v)) subject.add(f);
    for (const p of v.split(/\s+/)) if (length(p) >= 3) subject.add(p);
  }
  const seen = new Set([...subject].map(key));
  const others = clean(related).flatMap(joinedForms).filter((t) => !seen.has(key(t)));

  const relatedKeys = new Set(others.map(key));
  const allRe = termPattern([...subject, ...others]);
  // name_match: full variants only (joined and separated forms), never a lone first name.
  const fullRe = names.length
    ? new RegExp(
      names.sort((a, b) => length(b) - length(a))
        .map((v) => v.split(/\s+/).map(escape).join("(?:[\\s._+-]|%20)*")).join("|"),
      "iu",
    )
    : null;

  const has = (t: string) => {
    if (!allRe) return false;
    allRe.lastIndex = 0; // a global regex keeps state between test() calls
    return allRe.test(t);
  };
  const hasEncoded = (t: string) => t.includes("%") && urlForms(t).some(has);
  const replace = (t: string) =>
    allRe ? t.replace(allRe, (m) => (relatedKeys.has(key(m)) ? RELATED : REPLACEMENT)) : t;

  return {
    redact: (s) => {
      if (s == null || !allRe) return s;
      const out = replace(s.normalize("NFC"));
      // A term still hidden in escapes: return the fully decoded text, redacted, so nothing encoded survives.
      return hasEncoded(out) ? replace(urlForms(s).at(-1)!) : out;
    },
    findsName: (s) => s != null && !!fullRe && fullRe.test(s.normalize("NFC")),
    hasAnyNameTerm: (s) => {
      if (s == null) return false;
      const t = s.normalize("NFC");
      return has(t) || hasEncoded(t);
    },
  };
}

/** Parses a secret holding a JSON list, possibly wrapped in one pair of single quotes (raw .env line). */
export function parseList(raw: string | undefined, name = "SUBJECT_NAME_VARIANTS"): string[] {
  let text = (raw ?? "").trim();
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) text = text.slice(1, -1);
  if (!text) return [];
  let list: unknown;
  try {
    list = JSON.parse(text);
  } catch {
    throw new Error(`${name} is not valid JSON`);
  }
  return Array.isArray(list) ? list.filter((v): v is string => typeof v === "string" && !!v.trim()) : [];
}

export const parseVariants = (raw: string | undefined) => parseList(raw);

let cachedVariants: string[] | undefined;
let cached: Redactor | undefined;

export function getNameVariants(): string[] {
  return (cachedVariants ??= parseList(Deno.env.get("SUBJECT_NAME_VARIANTS")));
}

function redactor(): Redactor {
  return (cached ??= makeRedactor(
    getNameVariants(),
    parseList(Deno.env.get("SUBJECT_REDACT_EXTRA"), "SUBJECT_REDACT_EXTRA"),
  ));
}

export function redact(s: string | null): string | null {
  return redactor().redact(s);
}

export function findsName(s: string | null): boolean {
  return redactor().findsName(s);
}

/** True when anything redact() would replace appears: a Subject A term or a related person's name. */
export function hasAnyNameTerm(s: string | null): boolean {
  return redactor().hasAnyNameTerm(s);
}

/** Redacts every string inside a JSON-like value (objects, arrays, nested). */
export function redactDeep<T>(v: T, r: Redactor = redactor()): T {
  if (typeof v === "string") return r.redact(v) as T;
  if (Array.isArray(v)) return v.map((x) => redactDeep(x, r)) as T;
  if (v && typeof v === "object" && !(v instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) out[k] = redactDeep(x, r);
    return out as T;
  }
  return v;
}
