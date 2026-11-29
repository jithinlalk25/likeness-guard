// A made-up case for tests: an impersonation account on Instagram and a website. Uses a made-up
// name ("Meera Kaplan") and reserved example domains only. Builds evidence the way the Clerk does.
import { itemEvidence } from "../../cases/clerk.ts";
import type { CheckEvidence } from "../checker.ts";
import type { ProbeResult, RdapResult, YoutubeLookup } from "../evidence.ts";
import type { ItemRow } from "../types.ts";

export const FAKE_NAME = "Meera Kaplan";
export const DB_TIME = "2026-11-23T10:20:30.123456Z";

export function sampleItem(o: Partial<ItemRow> = {}): ItemRow {
  return {
    id: "00000000-0000-0000-0000-000000000001", url: "https://instagram.com/meerakaplan.official",
    url_norm: "instagram.com/meerakaplan.official", page_url: "https://instagram.com/meerakaplan.official",
    image_url: "https://cdn.example.net/p/1.jpg", domain: "instagram.com", platform: "instagram",
    handle_norm: "meerakaplan.official", source: "serper_web", query_id: null,
    title: "Meera Kaplan (@meerakaplan.official) official", snippet: "I am Meera Kaplan. DM for promotions",
    text_excerpt: "I am Meera Kaplan. Official account. Invest with me", name_match: true,
    stage: "done", drop_reason: null, attempts: 0, lease_until: null,
    sha256: "a".repeat(64), pdq: "1010".repeat(64), pdq_quality: 90, width: 800, height: 800,
    nsfw_label: "safe", nsfw_score: 0.01, face_count: 1, face_sim: 0.71, face_band: "certain", other_faces: 0,
    pdq_match_item_id: null, pdq_match_dist: null, pdq_match_case_id: null, pdq_match_confirmed: null,
    domain_class: "social", llm_verdict: null, route: "auto", rules_fired: ["A2"], gate_version: "g1",
    gated_at: new Date("2026-11-23T10:05:00Z"), case_id: "00000000-0000-0000-0000-0000000000c1",
    live_state: "unknown", down_since: null, live_checks: 0, last_checked_at: null,
    first_seen_at: new Date("2026-11-23T10:00:00.000Z"), updated_at: new Date("2026-11-23T10:05:00Z"), error: null,
    ...o,
  };
}

export const ITEMS: ItemRow[] = [
  sampleItem(),
  sampleItem({
    id: "00000000-0000-0000-0000-000000000002", url: "https://giveaway.example.org/meera-kaplan-crypto",
    url_norm: "giveaway.example.org/meera-kaplan-crypto", page_url: "https://giveaway.example.org/meera-kaplan-crypto",
    image_url: null, domain: "giveaway.example.org", platform: null, handle_norm: null, sha256: null, pdq: null,
    first_seen_at: new Date("2026-11-23T10:01:00.000Z"),
  }),
];

export function fakeProbe(url: string): Promise<ProbeResult> {
  return Promise.resolve({
    requested_url: url, final_url: url, status: 200, method: "GET",
    headers: {
      date: "Mon, 23 Nov 2026 10:10:00 GMT", server: "test", "content-type": "text/html; charset=utf-8",
      "content-length": null, "last-modified": null, etag: null,
    },
    captured_at: "2026-11-23T10:10:00.500Z", error: null,
    page: { title: "Official page", description: null, text: "Official account of Meera Kaplan" },
    body_sha256: "b".repeat(64), truncated: false,
  });
}

export function fakeRdap(host: string): Promise<RdapResult> {
  return Promise.resolve({
    domain: host.split(".").slice(-2).join("."), source: `https://rdap.org/domain/${host.split(".").slice(-2).join(".")}`,
    registrar: "Example Registrar, Inc.", registered: "2026-10-01T00:00:00Z", expires: "2027-10-01T00:00:00Z",
    last_changed: null, abuse_email: "abuse@registrar.example.com", abuse_phone: null, status: ["active"], error: null,
  });
}

export const fakeYoutube = (ids: string[]): Promise<YoutubeLookup> =>
  Promise.resolve({ ok: false, error: `not used in this sample (${ids.length})` });

/** Evidence rows as the Clerk writes them, plus the manifest. */
export async function sampleEvidence(items = ITEMS): Promise<(CheckEvidence & { item_id: string | null })[]> {
  const deps = { probe: fakeProbe, rdap: fakeRdap, youtube: fakeYoutube };
  const recs = (await Promise.all(items.map((it, n) => itemEvidence(it, `I${n + 1}`, deps)))).flat();
  const rows = recs.map((r) => ({ item_id: r.item_id, kind: r.kind, data: r.data, sha256: r.sha256, captured_at: DB_TIME }));
  rows.push({
    item_id: null, kind: "manifest", sha256: "c".repeat(64), captured_at: DB_TIME,
    data: { db_time: DB_TIME, sha256: "c".repeat(64), entries: recs.map((r) => ({ kind: r.kind, sha256: r.sha256 })) },
  });
  return rows;
}
