import { assertEquals } from "jsr:@std/assert@1.0.13";
import { type CheckReport, NO_RECIPIENT } from "../_shared/checker.ts";
import type { ItemRow } from "../_shared/types.ts";
import { caseOutcome } from "./checker.ts";
import { itemEvidence } from "./clerk.ts";
import { fakeProbe, fakeRdap, fakeYoutube, sampleItem } from "../_shared/templates/sample.ts";

const ok: CheckReport = { ok: true, failures: [], warnings: [] };
const noContact: CheckReport = { ok: false, failures: [`TAKE IT DOWN: ${NO_RECIPIENT}`], warnings: [], needs_contact: true };
const badFact: CheckReport = { ok: false, failures: ["IT Rules: a link on example.net is not in the evidence pack"], warnings: [] };
const lost: CheckReport = { ok: false, failures: ["Evidence could not be captured for example.org"], warnings: [] };

Deno.test("caseOutcome: a missing recipient only holds back its own draft", () => {
  assertEquals(caseOutcome(["d1", "d2"], [ok, noContact]), { stage: "staged", ready: ["d1"] });
  assertEquals(caseOutcome(["d1", "d2"], [ok, ok]), { stage: "staged", ready: ["d1", "d2"] });
});

Deno.test("caseOutcome: no draft ready -> review with the recipient reasons", () => {
  assertEquals(caseOutcome(["d1"], [noContact]), { stage: "review", reasons: noContact.failures });
  assertEquals(caseOutcome([], []), { stage: "review", reasons: ["There are no drafts to check"] });
});

Deno.test("caseOutcome: any other failure stops the whole case, even with ready drafts", () => {
  assertEquals(caseOutcome(["d1", "d2"], [ok, badFact]), { stage: "review", reasons: badFact.failures });
  // Evidence failures repeat on every draft; the task lists them once. Recipient issues are left out.
  assertEquals(caseOutcome(["d1", "d2", "d3"], [lost, lost, { ...noContact, failures: [...noContact.failures, ...lost.failures] }]), {
    stage: "review", reasons: lost.failures,
  });
});

Deno.test("Clerk: YouTube items are captured through the API, not by reading the watch page", async () => {
  const item = sampleItem({
    url: "https://www.youtube.com/watch?v=abcDEF12345", page_url: "https://www.youtube.com/watch?v=abcDEF12345",
    domain: "youtube.com", platform: "youtube",
  });
  const bodies: string[] = [];
  const deps = {
    probe: (u: string, body: "html" | "none") => (bodies.push(body), fakeProbe(u)),
    rdap: fakeRdap,
    youtube: fakeYoutube,
  };
  const yt = {
    ok: true as const, fetched_at: "2026-11-23T10:12:00.000Z",
    videos: new Map([["abcDEF12345", {
      id: "abcDEF12345", found: true, title: "T", channel_title: "C", channel_id: "UC1",
      published_at: "2026-11-01T00:00:00Z", privacy_status: "public", upload_status: "processed",
    }]]),
  };
  const recs = await itemEvidence(item, "I1", deps, yt);
  assertEquals(bodies, ["none"]); // headers only; no page body
  const page = recs.find((r) => r.kind === "page_text")!.data;
  assertEquals(page.source, "youtube_api");
  assertEquals((page.youtube as { privacy_status: string }).privacy_status, "public");
  assertEquals((page.youtube as { fetched_at: string }).fetched_at, "2026-11-23T10:12:00.000Z");
  const failed = await itemEvidence(item, "I1", deps, { ok: false, error: "http_403" });
  const p2 = failed.find((r) => r.kind === "page_text")!.data;
  assertEquals([p2.youtube, p2.api_error], [null, "http_403"]);
});

Deno.test("Clerk: a locker or link-host URL is never opened; linked hosts are recorded as domains", async () => {
  let probed = 0;
  const deps = { probe: (u: string) => (probed++, fakeProbe(u)), rdap: fakeRdap, youtube: fakeYoutube };
  const locker = sampleItem({ url: "https://i.imgur.com/abc.jpg", domain: "i.imgur.com", platform: null });
  const recs = await itemEvidence(locker, "I1", deps);
  assertEquals(probed, 0);
  assertEquals(recs.find((r) => r.kind === "headers")!.data.error, "link_host_not_opened");
  assertEquals(recs.find((r) => r.kind === "page_text")!.data.fresh_skipped, "link_host");

  const linked = [{ operator: "TeraBox", kind: "locker", host: "terabox.com" }];
  const page = sampleItem({ linked_hosts: linked } as Partial<ItemRow>);
  const recs2 = await itemEvidence(page, "I1", deps);
  assertEquals(probed, 1);
  assertEquals(recs2.find((r) => r.kind === "page_text")!.data.linked_hosts, linked);
});
