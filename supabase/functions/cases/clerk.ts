// Clerk (code): builds the evidence pack for each case in stage `evidence`. Per item: response
// headers, page text (stored excerpt plus a fresh capped fetch), RDAP registration data and the
// image hashes the Verifier recorded. Never images. Each record gets the SHA-256 of its canonical
// JSON; a manifest record seals the ordered list of hashes with the database time. Case -> draft.
import {
  canonicalJson, manifestInput, pdqBitsToHex, probe, type ProbeResult, rdapLookup, type RdapResult,
  registrableDomain, sha256Hex, youtubeId, youtubeLookup, type YoutubeLookup,
} from "../_shared/evidence.ts";
import { logEvent } from "../_shared/events.ts";
import { type LinkedHost, lookupHost } from "../_shared/lockers.ts";
import type { EvidenceKind, ItemRow } from "../_shared/types.ts";
import { errorCode, mapLimit, msLeft } from "../process/common.ts";
import {
  claimCases, type Ctx, failCase, itemRefs, KIND_ORDER, loadCaseItems, moveCase, openCaseTask, releaseCases,
  type Sql, StageConflict,
} from "./common.ts";

export interface EvidenceRecord {
  item_id: string | null;
  kind: EvidenceKind;
  data: Record<string, unknown>;
  sha256: string;
}

export interface ClerkDeps {
  probe: (url: string, body: "html" | "none") => Promise<ProbeResult>;
  rdap: (host: string) => Promise<RdapResult>;
  youtube: (ids: string[]) => Promise<YoutubeLookup>;
}

const iso = (d: Date | string | null) => (d == null ? null : new Date(d).toISOString());

export const NOT_OPENED = "link_host_not_opened";

/** The headers record for a URL that is deliberately not fetched. */
function notOpened(url: string): ProbeResult {
  return {
    requested_url: url, final_url: url, status: 0, method: "HEAD", captured_at: new Date().toISOString(),
    headers: { date: null, server: null, "content-type": null, "content-length": null, "last-modified": null, etag: null },
    error: NOT_OPENED, page: null, body_sha256: null, truncated: false,
  };
}

/**
 * Evidence records for one item (pure apart from the injected fetchers). YouTube videos are captured
 * through the YouTube Data API (`yt`, one call per case), because watch pages answer bots with 429.
 */
export async function itemEvidence(
  item: ItemRow,
  ref: string,
  deps: ClerkDeps,
  yt: YoutubeLookup | null = null,
): Promise<EvidenceRecord[]> {
  // Re-read pages as HTML only; never re-open adult sites or image URLs (headers only for those).
  const imageOnly = item.image_url != null && item.url === item.image_url;
  const videoId = youtubeId(item.url);
  const textAllowed = item.domain_class !== "adult" && !imageOnly && !videoId;
  // A locker, image host or short-link URL is never opened, not even with HEAD (it may be the leaked file).
  const linkHost = item.domain ? lookupHost(item.domain) : null;
  const [p, rdap] = await Promise.all([
    linkHost ? Promise.resolve(notOpened(item.url)) : deps.probe(item.url, textAllowed ? "html" : "none"),
    item.domain ? deps.rdap(item.domain) : Promise.resolve(null),
  ]);
  // Outbound links the Sifter found to lockers and short links: domains only, never fetched.
  const linked = (item as ItemRow & { linked_hosts?: LinkedHost[] | null }).linked_hosts ?? null;
  const stored = { title: item.title, snippet: item.snippet, text_excerpt: item.text_excerpt?.slice(0, 2000) ?? null };
  const video = videoId && yt?.ok ? yt.videos.get(videoId) ?? null : null;
  const datas: [EvidenceKind, Record<string, unknown>][] = [
    ["headers", {
      item: ref, requested_url: p.requested_url, final_url: p.final_url, status: p.status, method: p.method,
      headers: p.headers, captured_at: p.captured_at, error: p.error,
    }],
    videoId ? ["page_text", {
      item: ref, url: item.url, source: "youtube_api", video_id: videoId, stored,
      youtube: video && yt?.ok ? { ...video, fetched_at: yt.fetched_at } : null,
      api_error: yt && !yt.ok ? yt.error : yt ? null : "not_called",
      fresh: null, linked_hosts: linked,
    }] : ["page_text", {
      item: ref, url: item.url, stored, linked_hosts: linked,
      fresh: p.page
        ? { captured_at: p.captured_at, title: p.page.title, description: p.page.description, text: p.page.text,
          body_sha256: p.body_sha256, truncated: p.truncated }
        : null,
      fresh_skipped: linkHost ? "link_host" : textAllowed ? null : imageOnly ? "image_url" : "adult_domain",
    }],
  ];
  if (rdap) datas.push(["rdap", { item: ref, host: item.domain, ...rdap }]);
  datas.push(["hashes", {
    item: ref, url: item.url, page_url: item.page_url, image_url: item.image_url, platform: item.platform,
    domain: item.domain, source: item.source, first_seen_at: iso(item.first_seen_at),
    sha256: item.sha256, pdq: pdqBitsToHex(item.pdq), pdq_quality: item.pdq_quality, width: item.width,
    height: item.height, nsfw_label: item.nsfw_label, face_band: item.face_band, face_sim: item.face_sim,
    recorded_by: "verifier",
  }]);
  return Promise.all(datas.map(async ([kind, data]) => ({
    item_id: item.id, kind, data, sha256: await sha256Hex(canonicalJson(data)),
  })));
}

/** Writes the pack (replacing any earlier one), seals the manifest and moves the case to draft. */
async function savePack(sql: Sql, caseId: string, records: EvidenceRecord[], itemCount: number) {
  return await sql.begin(async (tx) => {
    const [{ db_time }] = await tx<{ db_time: string }[]>`
      select to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as db_time`;
    const hashes = records.map((r) => r.sha256);
    const manifestSha = await sha256Hex(manifestInput(hashes, db_time));
    const manifest: EvidenceRecord = {
      item_id: null, kind: "manifest", sha256: manifestSha,
      data: {
        case_id: caseId, db_time, items: itemCount, records: records.length,
        entries: records.map((r) => ({ item: r.data.item, kind: r.kind, sha256: r.sha256 })),
        method: "sha256 over the entry hashes in order, one per line, then db_time",
        sha256: manifestSha,
      },
    };
    const rows = [...records, manifest].map((r) => ({ ...r, data: JSON.parse(canonicalJson(r.data)) }));
    await tx`delete from evidence where case_id = ${caseId}`;
    await tx`
      insert into evidence (case_id, item_id, kind, data, sha256)
      select ${caseId}::uuid, x.item_id, x.kind, x.data, x.sha256
        from jsonb_to_recordset(${JSON.stringify(rows)}::text::jsonb)
             as x(item_id uuid, kind text, data jsonb, sha256 text)`;
    await tx`update cases set manifest_sha256 = ${manifestSha} where id = ${caseId}`;
    await moveCase(tx, caseId, "evidence", "draft");
    return manifestSha;
  });
}

export async function clerk(ctx: Ctx, limit = 3, deps?: ClerkDeps): Promise<Record<string, number>> {
  const { sql } = ctx;
  const rdapCache = new Map<string, Promise<RdapResult>>();
  const d: ClerkDeps = deps ?? {
    probe: (url, body) => probe(url, { body, timeoutMs: Math.min(8_000, Math.max(2_000, msLeft(ctx) - 15_000)) }),
    rdap: (host) => {
      const key = registrableDomain(host);
      if (!rdapCache.has(key)) rdapCache.set(key, rdapLookup(host));
      return rdapCache.get(key)!;
    },
    youtube: youtubeLookup,
  };
  const out = { packed: 0, held: 0, waiting: 0, failed: 0 };
  const cases = await claimCases(sql, "evidence", limit);
  for (const c of cases) {
    if (msLeft(ctx) < 25_000) {
      await releaseCases(sql, [c.id]);
      out.waiting++;
      continue;
    }
    try {
      const items = await loadCaseItems(sql, c.id);
      if (!items.length) {
        await sql.begin(async (tx) => {
          await tx`update cases set stage = 'review', lease_until = null, attempts = 0 where id = ${c.id} and stage = 'evidence'`;
          await openCaseTask(tx, c.id, ["The case has no confirmed items to cite; a person should confirm or close it"]);
        });
        out.held++;
        continue;
      }
      const refs = itemRefs(items);
      const videoIds = items.map((i) => youtubeId(i.url)).filter((x): x is string => !!x);
      const yt = videoIds.length ? await d.youtube(videoIds) : null;
      const perItem = await mapLimit(items, 3, (it) => itemEvidence(it, refs.get(it.id)!, d, yt));
      const records = perItem.flat().sort((a, b) =>
        Number(String(a.data.item).slice(1)) - Number(String(b.data.item).slice(1)) ||
        KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)
      );
      const manifest = await savePack(sql, c.id, records, items.length);
      out.packed++;
      const down = records.filter((r) => r.kind === "headers" && Number(r.data.status) >= 400).length;
      await logEvent(sql, {
        agent: "clerk", action: "evidence_packed", case_id: c.id,
        message: `Built the evidence pack: ${items.length} item${items.length === 1 ? "" : "s"}, ` +
          `${records.length + 1} records, sealed with SHA-256` + (down ? ` (${down} link${down === 1 ? "" : "s"} already erroring)` : ""),
        data: { items: items.length, records: records.length + 1, manifest_sha256: manifest },
      });
    } catch (e) {
      if (e instanceof StageConflict) continue; // the Clusterer moved the case; nothing to do
      out.failed++;
      await failCase(sql, c, "clerk", errorCode(e));
    }
  }
  return out;
}
