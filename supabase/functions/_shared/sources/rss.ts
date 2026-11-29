// Generic RSS 2.0 / Atom poller. Main use: Google Alerts feeds (Atom, links wrapped in google.com/url),
// set up by hand in Jithin's account; their URLs live in the secret GOOGLE_ALERTS_RSS_FEEDS (JSON list).
// Optional: fact-checker feeds (all their articles), kept only when an entry names her.
import { XMLParser } from "npm:fast-xml-parser@4.5.0";
import { findsName } from "../redact.ts";
import { SourceError } from "./fixtures.ts";
import { callOpen, type ExtraCandidate, httpUrl, type OpenRequest, stripHtml } from "./open_api.ts";
import { arr, obj } from "./types.ts";

/** Fact-checker feeds: Indian fact-checkers in English and regional languages. */
export const FACT_CHECK_FEEDS = [
  "https://factly.in/feed/",
  "https://www.vishvasnews.com/feed/",
  "https://www.vishvasnews.com/marathi/feed/",
  "https://newschecker.in/ta/feed/",
  "https://newschecker.in/bn/feed/",
  "https://tamil.factcrescendo.com/feed/",
  "https://malayalam.factcrescendo.com/feed/",
  "https://marathi.factcrescendo.com/feed/",
  "https://english.factcrescendo.com/feed/",
  "https://digiteye.in/feed/",
];

/** Feed URLs from GOOGLE_ALERTS_RSS_FEEDS; [] when unset. Non-https entries are dropped. */
export function googleAlertFeeds(raw = Deno.env.get("GOOGLE_ALERTS_RSS_FEEDS")): string[] {
  if (!raw?.trim()) return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    throw new SourceError("bad_feed_list");
  }
  return [...new Set(arr(list).map(httpUrl).filter((u): u is string => !!u && u.startsWith("https://")))];
}

export function feedRequest(feedUrl: string): OpenRequest {
  const u = httpUrl(feedUrl);
  if (!u?.startsWith("https://")) throw new SourceError("bad_feed_url");
  return { source: "rss", method: "GET", url: u, format: "text", timeoutMs: 15_000, retries: 1 };
}

/** Google Alerts links point at https://www.google.com/url?...&url=<real>; returns the real URL. */
export function unwrapGoogleLink(raw: string | null): string | null {
  const u = httpUrl(raw);
  if (!u) return null;
  const p = new URL(u);
  if (/(^|\.)google\.[a-z.]+$/.test(p.hostname) && p.pathname === "/url") {
    return httpUrl(p.searchParams.get("url") ?? p.searchParams.get("q"));
  }
  return u;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  processEntities: true,
  htmlEntities: true,
  isArray: (name) => ["item", "entry", "link", "category"].includes(name),
});

/** Text of a node that may be a string, a number or {#text}. */
function text(v: unknown): string | null {
  if (typeof v === "string") return v;
  if (typeof v === "number") return String(v);
  const t = obj(v)["#text"];
  return typeof t === "string" ? t : null;
}

/** Atom: <link rel="alternate" href=".."/>; RSS: <link>..</link> (both parsed as arrays). */
function pickLink(links: unknown[]): string | null {
  const plain = links.find((l) => typeof l === "string");
  if (typeof plain === "string") return plain;
  const ls = links.map(obj);
  const alt = ls.find((l) => !l["@_rel"] || l["@_rel"] === "alternate") ?? ls[0];
  return alt ? (typeof alt["@_href"] === "string" ? alt["@_href"] : text(alt)) : null;
}

function isoDate(s: string | null): string | null {
  if (!s) return null;
  const d = new Date(s.trim());
  return isNaN(d.getTime()) ? null : d.toISOString();
}

export interface FeedEntry {
  id: string; // <id> / <guid>, else the link
  url: string;
  title: string | null;
  summary: string | null;
  published_at: string | null;
}

/** Parses RSS 2.0 or Atom XML into entries; unknown documents give []. */
export function parseFeed(xml: string): FeedEntry[] {
  let doc: Record<string, unknown>;
  try {
    doc = obj(parser.parse(xml));
  } catch {
    throw new SourceError("bad_xml");
  }
  const atom = obj(doc.feed);
  const rss = obj(obj(doc.rss).channel);
  const rdf = obj(doc["rdf:RDF"]);
  const raw = arr(atom.entry).length ? arr(atom.entry) : arr(rss.item).length ? arr(rss.item) : arr(rdf.item);
  const seen = new Set<string>();
  return raw.flatMap((r) => {
    const o = obj(r);
    const link = pickLink(arr(o.link));
    const url = unwrapGoogleLink(link?.trim() ?? null);
    if (!url) return [];
    const id = (text(o.id) ?? text(o.guid) ?? url).trim();
    if (seen.has(id)) return [];
    seen.add(id);
    return [{
      id,
      url,
      title: stripHtml(text(o.title), 300),
      summary: stripHtml(text(o.content) ?? text(o.summary) ?? text(o.description), 500),
      published_at: isoDate(text(o.published) ?? text(o.updated) ?? text(o.pubDate) ?? text(o["dc:date"])),
    }];
  });
}

export interface PollOpts {
  since?: Date; // keep entries published after this (entries without a date are kept)
  requireName?: boolean; // keep only entries whose title or summary names her (fact-checker feeds)
  tags?: string[]; // e.g. ["news_lead"] for fact-checker feeds
}

export function feedCandidates(entries: FeedEntry[], opts: PollOpts = {}): ExtraCandidate[] {
  return entries
    .filter((e) => !opts.since || !e.published_at || new Date(e.published_at) > opts.since)
    .filter((e) => !opts.requireName || findsName(`${e.title ?? ""} ${e.summary ?? ""}`))
    .map((e) => ({
      url: e.url,
      page_url: e.url,
      image_url: null,
      title: e.title,
      snippet: e.summary,
      source: "rss" as const,
      published_at: e.published_at,
      ...(opts.tags?.length ? { tags: opts.tags } : {}),
    }));
}

/** One GET of one feed. */
export async function pollFeed(feedUrl: string, opts: PollOpts = {}): Promise<ExtraCandidate[]> {
  const body = await callOpen(feedRequest(feedUrl));
  if (typeof body !== "string") throw new SourceError("bad_xml");
  return feedCandidates(parseFeed(body), opts);
}
