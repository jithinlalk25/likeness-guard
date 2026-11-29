// Sifter (code): drops seen or allowlisted results, labels the domain class, reads the page
// (HTML only, at most 1 MB, 8 s) for title, description, og:image and a text excerpt, and checks
// for Subject A's name. Keeps items with a name match or an image to verify; drops the rest.
import { logEvent } from "../_shared/events.ts";
import { findsName } from "../_shared/redact.ts";
import { hasAiModelTag } from "../_shared/gate.ts";
import { extractPage } from "../_shared/html.ts";
import { type LinkedHost, linkedHosts, lookupHost } from "../_shared/lockers.ts";
import { safeFetch } from "../_shared/safe_fetch.ts";
import type { DomainClass, ItemRow } from "../_shared/types.ts";
import { normalizeUrl } from "../_shared/url.ts";
import {
  claimItems,
  type Ctx,
  errorCode,
  failItem,
  isAllowlisted,
  loadAllowlist,
  logDetail,
  mapLimit,
  msLeft,
  type Sql,
} from "./common.ts";

const MAX_HTML = 1_000_000;
const FETCH_TIMEOUT_MS = 8_000;

// ------------------------------------------------------------------ pure helpers

/** Domain class for a host, checking parent domains too (m.example.com -> example.com). */
/** Top-level domains that exist for adult content. */
const ADULT_TLDS = ["xxx", "porn", "sex", "adult"];

export function classFor(domain: string | null, classes: Map<string, DomainClass>, platform: string | null): DomainClass {
  let d = (domain ?? "").toLowerCase().replace(/\.$/, "");
  if (ADULT_TLDS.includes(d.slice(d.lastIndexOf(".") + 1))) return "adult";
  while (d.includes(".")) {
    const c = classes.get(d);
    if (c) return c;
    d = d.slice(d.indexOf(".") + 1);
  }
  if (platform === "youtube" || platform === "dailymotion") return "video";
  if (platform) return "social";
  return "unknown";
}

export interface FetchResult {
  status: number; // 0 = blocked, network error or timeout
  html: string | null; // null when not HTML
  final_url: string;
}

/** Page HTML through the SSRF-safe fetcher: every hop public, at most 1 MB, HTML only. */
export async function fetchPage(url: string, timeoutMs = FETCH_TIMEOUT_MS): Promise<FetchResult> {
  const r = await safeFetch(url, {
    timeoutMs,
    maxBytes: MAX_HTML,
    onlyTypes: /html/i,
    headers: { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1" },
  });
  return { status: r.status, html: r.ok && typeof r.body === "string" ? r.body : null, final_url: r.finalUrl };
}

// ------------------------------------------------------------------ step

type Outcome = "kept" | string; // otherwise a drop reason

async function siftOne(sql: Sql, item: ItemRow, deps: SiftDeps): Promise<Outcome | null> {
  const n = normalizeUrl(item.url);
  if (!n) return drop(sql, item, "bad_url");

  const [dup] = await sql`
    select 1 from item
     where id <> ${item.id} and stage <> 'dropped'
       and (url_norm = ${n.url_norm}
            or (${item.image_url}::text is not null and image_url = ${item.image_url} and domain = ${n.domain}))
     limit 1`;
  if (dup) return drop(sql, item, "seen");

  const row = { platform: n.platform, handle_norm: item.handle_norm ?? n.handle_norm, domain: n.domain };
  if (isAllowlisted(row, deps.allowlist)) return drop(sql, item, "allowlisted");

  const domain_class = classFor(n.domain, deps.classes, n.platform);
  let { title, snippet, image_url } = item;
  let text_excerpt: string | null = null;
  let fetched = false;
  let html: string | null = null;
  const pageUrl = item.page_url ?? (item.url !== item.image_url ? item.url : null);
  // Never fetch a locker or short-link page itself: it may be the leaked file.
  const selfIsLocker = lookupHost(n.domain) != null;
  if (pageUrl && !selfIsLocker) {
    try {
      const page = await deps.fetchPage(pageUrl);
      if (page.status === 404 || page.status === 410) return drop(sql, item, "page_gone");
      if (page.html) {
        fetched = true;
        html = page.html;
        const info = extractPage(page.html, page.final_url);
        title ??= info.title;
        snippet ??= info.description;
        text_excerpt = info.text || null;
        image_url ??= info.og_image;
      }
    } catch { /* blocked, timed out or offline: keep going with the search result's own data */ }
  }
  if (!fetched && !image_url && !title && !snippet) return drop(sql, item, "fetch_failed");

  const fields: [string, string | null][] = [
    ["title", title], ["account name", row.handle_norm], ["URL", item.url], ["URL", pageUrl], ["snippet", snippet],
    ["page text", text_excerpt],
  ];
  const where = fields.find(([, v]) => deps.findsName(v))?.[0] ?? null;
  const name_match = where != null;
  if (!name_match && !image_url && !hasAiModelTag(item.tags)) return drop(sql, item, "no_signal");

  // Outbound links to lockers / short links: domains only, never fetched.
  const hosts: LinkedHost[] = linkedHosts({ html, text: text_excerpt, title, snippet, pageHost: n.domain });
  await sql`
    update item set linked_hosts = ${hosts.length ? sql.json(hosts as never) : null},
           domain = ${n.domain}, platform = ${n.platform}, handle_norm = ${row.handle_norm},
           domain_class = ${domain_class}, title = ${title}, snippet = ${snippet}, text_excerpt = ${text_excerpt},
           image_url = ${image_url}, name_match = ${name_match},
           stage = 'verify', attempts = 0, lease_until = null, error = null
     where id = ${item.id}`;
  const signal = name_match ? `name in ${where}` : "image to check";
  await logDetail(sql, {
    agent: "sifter",
    action: "kept",
    item_id: item.id,
    message: `Kept: ${signal}; ${domain_class === "unknown" ? "unclassified" : domain_class} site${fetched ? "" : "; page not readable"}`,
    data: { name_in: where, domain_class, fetched },
  });
  if (hosts.length) {
    await logDetail(sql, {
      agent: "sifter",
      action: "linked_hosts",
      item_id: item.id,
      message: `Links to ${[...new Set(hosts.map((h) => h.operator))].join(", ")} (not opened)`,
      data: { hosts: hosts.map((h) => h.host), kinds: [...new Set(hosts.map((h) => h.kind))] },
    });
  }
  return "kept";
}

const DROP_TEXT: Record<string, string> = {
  bad_url: "the address is not valid",
  seen: "already seen",
  allowlisted: "allowlisted account or domain",
  page_gone: "page no longer exists",
  fetch_failed: "page unreadable and no image or text to check",
  no_signal: "no name and no image",
};

async function drop(sql: Sql, item: ItemRow, reason: string): Promise<string> {
  await sql`update item set stage = 'dropped', drop_reason = ${reason}, lease_until = null where id = ${item.id}`;
  await logDetail(sql, {
    agent: "sifter",
    action: "dropped",
    item_id: item.id,
    message: `Dropped: ${DROP_TEXT[reason] ?? reason.replaceAll("_", " ")}`,
    data: { reason },
  });
  return reason;
}

export interface SiftDeps {
  allowlist: Awaited<ReturnType<typeof loadAllowlist>>;
  classes: Map<string, DomainClass>;
  fetchPage: (url: string) => Promise<FetchResult>;
  findsName: (s: string | null) => boolean;
}

export async function sift(ctx: Ctx, limit = 12): Promise<Record<string, number>> {
  const { sql } = ctx;
  const items = await claimItems(sql, "new", limit);
  if (!items.length) return {};
  const rows = await sql<{ domain: string; class: DomainClass }[]>`select domain, class from domain_class`;
  const deps: SiftDeps = {
    allowlist: await loadAllowlist(sql),
    classes: new Map(rows.map((r) => [r.domain, r.class])),
    fetchPage: (u) => fetchPage(u, Math.min(FETCH_TIMEOUT_MS, Math.max(1000, msLeft(ctx) - 5000))),
    findsName,
  };
  const counts: Record<string, number> = {};
  await mapLimit(items, 6, async (item) => {
    let out: string;
    try {
      out = (await siftOne(sql, item, deps)) ?? "kept";
    } catch (e) {
      out = "failed";
      await failItem(sql, item, `sift:${errorCode(e)}`);
    }
    counts[out] = (counts[out] ?? 0) + 1;
  });
  const dropped = Object.entries(counts).filter(([k]) => k !== "kept" && k !== "failed");
  const nDropped = dropped.reduce((a, [, v]) => a + v, 0);
  const why = dropped.map(([k, v]) => `${v} ${k.replaceAll("_", " ")}`).join(", ");
  await logEvent(sql, {
    agent: "sifter",
    action: "sifted",
    message: `Sifted ${items.length} results: ${counts.kept ?? 0} kept, ${nDropped} dropped${why ? ` (${why})` : ""}` +
      (counts.failed ? `, ${counts.failed} to retry` : ""),
    data: counts,
  });
  return counts;
}
