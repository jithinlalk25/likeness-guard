// Locker / short-link footprint detector. Pure: finds links from a page to file
// lockers, image hosts, short-link and ad-link services, and link hubs, and returns only their
// domains. Those links are NEVER fetched, HEAD-requested or resolved: they often lead to the leaked
// file itself. The Clerk records the hosts as evidence; Counsel can name the operator as a second
// notice addressee.

export type LinkKind = "locker" | "image_host" | "short_link" | "ad_shortener" | "link_hub";

export interface LinkedHost {
  operator: string;
  kind: LinkKind;
  host: string;
}

/** Known hosts (registrable domains; subdomains match too). */
export const LINK_HOSTS: Record<string, { operator: string; kind: LinkKind }> = {
  // file lockers (TeraBox mirrors: only the confirmed ones)
  "terabox.com": { operator: "TeraBox", kind: "locker" },
  "nephobox.com": { operator: "TeraBox", kind: "locker" },
  "dubox.com": { operator: "TeraBox", kind: "locker" },
  "diskwala.com": { operator: "DiskWala", kind: "locker" },
  "mega.nz": { operator: "MEGA", kind: "locker" },
  "mega.io": { operator: "MEGA", kind: "locker" },
  "mega.co.nz": { operator: "MEGA", kind: "locker" },
  "drive.google.com": { operator: "Google Drive", kind: "locker" },
  "mediafire.com": { operator: "MediaFire", kind: "locker" },
  "dropbox.com": { operator: "Dropbox", kind: "locker" },
  "gofile.io": { operator: "Gofile", kind: "locker" },
  "pixeldrain.com": { operator: "Pixeldrain", kind: "locker" },
  // image hosts
  "imgur.com": { operator: "Imgur", kind: "image_host" },
  "ibb.co": { operator: "ImgBB", kind: "image_host" },
  "imgbb.com": { operator: "ImgBB", kind: "image_host" },
  "postimg.cc": { operator: "Postimages", kind: "image_host" },
  "imagebam.com": { operator: "ImageBam", kind: "image_host" },
  "imagetwist.com": { operator: "ImageTwist", kind: "image_host" },
  "pixhost.to": { operator: "Pixhost", kind: "image_host" },
  // short links
  "bit.ly": { operator: "Bitly", kind: "short_link" },
  "tinyurl.com": { operator: "TinyURL", kind: "short_link" },
  "cutt.ly": { operator: "Cuttly", kind: "short_link" },
  "rb.gy": { operator: "Rebrandly", kind: "short_link" },
  "is.gd": { operator: "is.gd", kind: "short_link" },
  "shorturl.at": { operator: "ShortURL", kind: "short_link" },
  "tiny.cc": { operator: "tiny.cc", kind: "short_link" },
  "ow.ly": { operator: "Hootsuite", kind: "short_link" },
  // ad-link shorteners (pay-per-click gates in front of leaks)
  "ouo.io": { operator: "ouo.io", kind: "ad_shortener" },
  "linkvertise.com": { operator: "Linkvertise", kind: "ad_shortener" },
  "adf.ly": { operator: "AdFly", kind: "ad_shortener" },
  "shrinkme.io": { operator: "ShrinkMe", kind: "ad_shortener" },
  "gplinks.co": { operator: "GPLinks", kind: "ad_shortener" },
  "droplink.co": { operator: "Droplink", kind: "ad_shortener" },
  // link hubs
  "linktr.ee": { operator: "Linktree", kind: "link_hub" },
};

/** Known host for a hostname (exact or parent domain), or null. */
export function lookupHost(hostname: string): (LinkedHost) | null {
  let h = hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  while (h.includes(".")) {
    const hit = LINK_HOSTS[h];
    if (hit) return { ...hit, host: h };
    h = h.slice(h.indexOf(".") + 1);
  }
  return null;
}

/** Undoes common obfuscation in visible text: "terabox[.]com", "terabox (dot) com", "tera box". */
export function deobfuscate(text: string): string {
  return text
    .replace(/\s*(?:\[\s*\.\s*\]|\(\s*\.\s*\)|\{\s*\.\s*\}|\[dot\]|\(dot\)|\s+dot\s+)\s*/gi, ".")
    .replace(/\btera\s+box\b/gi, "terabox")
    .replace(/\bdisk\s+wala\b/gi, "diskwala");
}

/**
 * Locker and short-link hosts linked from a page: href targets in the HTML, plus host names written
 * in the title, snippet or visible text (obfuscated forms included). The page's own site is skipped.
 */
export function linkedHosts(
  page: { html?: string | null; text?: string | null; title?: string | null; snippet?: string | null; pageHost?: string | null },
): LinkedHost[] {
  const found = new Map<string, LinkedHost>();
  const own = page.pageHost ? lookupHost(page.pageHost)?.host : null;
  const add = (hostname: string) => {
    const hit = lookupHost(hostname);
    if (hit && hit.host !== own) found.set(hit.host, hit);
  };
  for (const m of (page.html ?? "").matchAll(/href\s*=\s*["']?\s*(https?:)?\/\/([^/"'\s>?#:]+)/gi)) add(m[2]);
  const text = deobfuscate([page.title, page.snippet, page.text].filter(Boolean).join(" \n "));
  for (const m of text.matchAll(/\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/gi)) add(m[1]);
  return [...found.values()].sort((a, b) => a.host.localeCompare(b.host));
}
