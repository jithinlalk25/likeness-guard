import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import { RULE_HELP } from "../_shared/gate.ts";
import { DEFAULT_SETTINGS } from "../_shared/settings.ts";
import {
  allowlistEntryFor, bitsToHex, settingsChanges, checkDecision, checkSendToReview, contentHidden, normalizeDomain, normalizeHandle, plainWords, redirectTarget,
  validateSettingsPatch,
} from "./logic.ts";

Deno.test("plainWords uses gate.ts help sentences and passes checker text through", () => {
  const out = plainWords(["R3", "A4", "Missing grievance officer address"]);
  assertEquals(out[0], RULE_HELP.R3);
  assertEquals(out[1], RULE_HELP.A4);
  assertEquals(out[2], "Missing grievance officer address");
  assertEquals(plainWords(null), []);
  assertEquals(plainWords(["H1"]), ["This item was sent to the exception queue from the dashboard."]);
});

Deno.test("checkSendToReview: only ignored items, never a possible minor", () => {
  assertEquals(checkSendToReview("ignore"), null);
  assertEquals(checkSendToReview("minor_stop"), "minor_stop");
  assertEquals(checkSendToReview("review"), "not_ignored");
  assertEquals(checkSendToReview("auto"), "not_ignored");
  assertEquals(checkSendToReview(null), "not_ignored");
});

Deno.test("contentHidden: adult site, sexual label or intimate category", () => {
  const base = { domain_class: null, nsfw_label: null, llm_verdict: null };
  assert(contentHidden({ ...base, domain_class: "adult" }));
  assert(contentHidden({ ...base, nsfw_label: "sexual" }));
  for (const category of ["morph", "ncii", "synthetic_ncii"]) {
    assert(contentHidden({ ...base, domain_class: "news", nsfw_label: "safe", llm_verdict: { category } }), category);
  }
  // "suggestive" alone does not hide (ordinary red-carpet photos get it).
  assert(!contentHidden({ ...base, domain_class: "news", nsfw_label: "suggestive" }));
  assert(!contentHidden({ ...base, domain_class: "news", nsfw_label: "suggestive", llm_verdict: { category: "news" } }));
  assert(!contentHidden({ ...base, domain_class: "social", nsfw_label: "safe", llm_verdict: { category: "impersonation" } }));
  assert(!contentHidden(base));
});

Deno.test("bitsToHex", () => {
  assertEquals(bitsToHex("0000" + "1111" + "1010"), "0fa");
  assertEquals(bitsToHex("1".repeat(256)), "f".repeat(64));
  assertEquals(bitsToHex(null), null);
  assertEquals(bitsToHex("012"), null);
});

Deno.test("checkDecision", () => {
  assertEquals(checkDecision("item", "confirm", undefined), null);
  assertEquals(checkDecision("item", "false_positive", ""), "comment_required");
  assertEquals(checkDecision("item", "false_positive", "   "), "comment_required");
  assertEquals(checkDecision("item", "false_positive", "her own fan page"), null);
  assertEquals(checkDecision("item", "whitelist", undefined), null);
  assertEquals(checkDecision("case", "whitelist", undefined), "bad_decision");
  assertEquals(checkDecision("case", "leave_alone", undefined), null);
  assertEquals(checkDecision("item", "delete", undefined), "bad_decision");
});

Deno.test("allowlistEntryFor prefers the account, else the domain", () => {
  assertEquals(allowlistEntryFor({ platform: "instagram", handle_norm: "some.fan", domain: "instagram.com" }), {
    platform: "instagram", handle_norm: "some.fan", domain: null,
  });
  assertEquals(allowlistEntryFor({ platform: null, handle_norm: null, domain: "example.org" }), {
    platform: null, handle_norm: null, domain: "example.org",
  });
  assertEquals(allowlistEntryFor({ platform: null, handle_norm: null, domain: null }), null);
});

Deno.test("normalizeHandle and normalizeDomain", () => {
  assertEquals(normalizeHandle("  @@Some.Fan "), "some.fan");
  assertEquals(normalizeDomain("WWW.Example.org"), "example.org");
  assertEquals(normalizeDomain("https://m.example.org/a/b?c=1"), "example.org");
  assertEquals(normalizeDomain("localhost"), null);
  assertEquals(normalizeDomain(""), null);
});

Deno.test("validateSettingsPatch", () => {
  assertEquals(validateSettingsPatch({ engine_paused: false }), { patch: { engine_paused: false } });
  assert("error" in validateSettingsPatch({ claude_daily_cap_usd: 25 }));
  assert("error" in validateSettingsPatch({ claude_daily_cap_usd: "5" }));
  assert("patch" in validateSettingsPatch({ claude_daily_cap_usd: 0 }));
  assert("patch" in validateSettingsPatch({ face_bands: { certain: 0.6, confident: 0.5, uncertain: 0.4, weak: 0.3 } }));
  assert("error" in validateSettingsPatch({ face_bands: { certain: 0.5, confident: 0.5, uncertain: 0.4, weak: 0.3 } }));
  assert("error" in validateSettingsPatch({ face_bands: { certain: 1.2, confident: 0.5, uncertain: 0.4, weak: 0.3 } }));
  assert("error" in validateSettingsPatch({ investigator_daily_runs: 2.5 }));
  assert("error" in validateSettingsPatch({}));
  assert("error" in validateSettingsPatch(null));
});

Deno.test("redirectTarget allows only http(s)", () => {
  assertEquals(redirectTarget("https://example.org/a?b=1"), "https://example.org/a?b=1");
  assertEquals(redirectTarget("http://example.org"), "http://example.org/");
  assertEquals(redirectTarget("javascript:alert(1)"), null);
  assertEquals(redirectTarget("data:text/html,hi"), null);
  assertEquals(redirectTarget("ftp://example.org/x"), null);
  assertEquals(redirectTarget("not a url"), null);
  assertEquals(redirectTarget(null), null);
});

Deno.test("settingsChanges lists only real changes", () => {
  const cur = {
    ...DEFAULT_SETTINGS, engine_paused: false, claude_daily_cap_usd: 4,
    face_bands: { certain: 0.6, confident: 0.5, uncertain: 0.4, weak: 0.3 },
  };
  assertEquals(settingsChanges(cur, { engine_paused: false, claude_daily_cap_usd: 4 }), { changed: {}, message: null });
  assertEquals(settingsChanges(cur, { engine_paused: false, claude_daily_cap_usd: 5 }), {
    changed: { claude_daily_cap_usd: 5 }, message: "Claude daily cap 4 → 5",
  });
  assertEquals(settingsChanges(cur, { engine_paused: true }).message, "Paused the engine");
  assertEquals(settingsChanges({ ...cur, engine_paused: true }, { engine_paused: false }).message, "Resumed the engine");
  assertEquals(
    settingsChanges(cur, { face_bands: { certain: 0.62, confident: 0.5, uncertain: 0.4, weak: 0.25 }, investigator_daily_runs: 12 })
      .message,
    "Face bands: certain 0.6 → 0.62, weak 0.3 → 0.25; Investigator runs per day 10 → 12",
  );
  assertEquals(settingsChanges(cur, { face_bands: { ...cur.face_bands } }), { changed: {}, message: null });
});
