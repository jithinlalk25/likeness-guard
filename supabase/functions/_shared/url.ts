// URL normalisation for dedupe (item.url_norm) and account matching (item.handle_norm).
// Pure functions: no network, no DB.

export interface NormalizedUrl {
  url_norm: string;
  domain: string;
  platform: string | null;
  handle_norm: string | null;
}

const PLATFORMS: Record<string, string> = {
  "instagram.com": "instagram",
  "x.com": "x",
  "twitter.com": "x",
  "facebook.com": "facebook",
  "fb.com": "facebook",
  "fb.watch": "facebook",
  "youtube.com": "youtube",
  "youtu.be": "youtube",
  "tiktok.com": "tiktok",
  "threads.net": "threads",
  "threads.com": "threads",
  "t.me": "telegram",
  "telegram.me": "telegram",
  "reddit.com": "reddit",
  "pinterest.com": "pinterest",
  "linkedin.com": "linkedin",
  "snapchat.com": "snapchat",
  "sharechat.com": "sharechat",
  "mojapp.in": "moj",
  "dailymotion.com": "dailymotion",
};

/** Platform name for a host (subdomains included), or null for ordinary websites. */
export function platformOf(domain: string): string | null {
  let d = domain.toLowerCase();
  while (d.includes(".")) {
    if (PLATFORMS[d]) return PLATFORMS[d];
    if (/^pinterest\.[a-z.]+$/.test(d)) return "pinterest";
    d = d.slice(d.indexOf(".") + 1);
  }
  return null;
}

// Query parameters that only track the click, never change the content.
const TRACKING = new Set([
  "fbclid", "gclid", "dclid", "gbraid", "wbraid", "msclkid", "yclid", "ttclid", "twclid",
  "igshid", "igsh", "si", "feature", "ref", "ref_src", "ref_url", "mibextid", "rdid",
  "share_id", "sfnsn", "_rdr", "__tn__", "__cft__", "spm", "mc_cid", "mc_eid", "_ga",
  "pp", "ab_channel", "is_from_webapp", "sender_device", "sender_web_id", "ved", "usg", "ei",
]);

// Platforms where the query string never identifies the content.
const DROP_ALL_PARAMS = new Set(["instagram", "x", "tiktok", "threads"]);

/** Follows known redirect wrappers (Google, Facebook, Instagram, YouTube). */
function unwrap(u: URL): URL {
  for (let i = 0; i < 3; i++) {
    const host = u.hostname.toLowerCase().replace(/^www\./, "");
    const p = u.searchParams;
    let target: string | null = null;
    const google = /^google\.[a-z.]+$/.test(host);
    if (google && u.pathname === "/url") target = p.get("q") ?? p.get("url");
    else if (google && u.pathname === "/imgres") target = p.get("imgrefurl") ?? p.get("imgurl");
    else if ((google || host === "googleadservices.com") && /\/aclk$/.test(u.pathname)) target = p.get("adurl");
    else if ((host === "l.facebook.com" || host === "lm.facebook.com") && u.pathname === "/l.php") target = p.get("u");
    else if (host === "l.instagram.com") target = p.get("u");
    else if (/(^|\.)youtube\.com$/.test(host) && u.pathname === "/redirect") target = p.get("q");
    if (!target) return u;
    try {
      const next = new URL(target);
      if (next.protocol !== "http:" && next.protocol !== "https:") return u;
      u = next;
    } catch {
      return u;
    }
  }
  return u;
}

function cleanHost(host: string): string {
  let h = host.toLowerCase().replace(/\.$/, "");
  for (const prefix of ["www.", "www-fallback.", "m.", "mobile.", "mbasic.", "web."]) {
    if (h.startsWith(prefix) && h.split(".").length > 2) h = h.slice(prefix.length);
  }
  return h;
}

/** Rewrites youtu.be/ID and /shorts/ID to youtube.com/watch?v=ID; keeps only v on watch pages. */
function canonicalYoutube(u: URL, host: string): { host: string; path: string; params: [string, string][] } | null {
  let id: string | null = null;
  if (host === "youtu.be") id = u.pathname.split("/")[1] || null;
  else if (/^\/(shorts|live|embed)\/[^/]+/.test(u.pathname)) id = u.pathname.split("/")[2];
  else if (u.pathname === "/watch") id = u.searchParams.get("v");
  if (!id) return null;
  return { host: "youtube.com", path: "/watch", params: [["v", id]] };
}

/** Google's /goto?url=<opaque token> links (Google Videos) only resolve with an HTTP request; see resolveGoogleGoto. */
export function isGoogleGoto(raw: string): boolean {
  try {
    const u = new URL(raw);
    return /^(www\.)?google\.[a-z.]+$/i.test(u.hostname) && u.pathname === "/goto";
  } catch {
    return false;
  }
}

/** Normalises a URL for dedupe. Returns null when it is not a usable http(s) URL (or an unresolved Google /goto). */
export function normalizeUrl(raw: string): NormalizedUrl | null {
  if (!raw || typeof raw !== "string") return null;
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return null;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return null;
  u = unwrap(u);
  if (isGoogleGoto(u.toString())) return null;

  let host = cleanHost(u.hostname);
  if (!host.includes(".")) return null;
  const platform = platformOf(host);

  let path = u.pathname.replace(/\/{2,}/g, "/");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  let params: [string, string][] = [];

  const yt = platform === "youtube" ? canonicalYoutube(u, host) : null;
  if (yt) {
    ({ host, path, params } = yt);
  } else if (!platform || !DROP_ALL_PARAMS.has(platform)) {
    for (const [k, v] of u.searchParams) {
      const key = k.toLowerCase();
      if (key.startsWith("utm_") || TRACKING.has(key) || key.startsWith("__cft__")) continue;
      params.push([k, v]);
    }
    params.sort((a, b) => (a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])));
  }

  const query = params.length ? "?" + new URLSearchParams(params).toString() : "";
  const url_norm = `https://${host}${path === "/" ? "" : path}${query}`;
  return { url_norm, domain: host, platform, handle_norm: handleOf(platform, path, params) };
}

// First path segments that are features, not accounts.
const RESERVED: Record<string, Set<string>> = {
  instagram: new Set(["p", "reel", "reels", "tv", "explore", "stories", "accounts", "direct", "about",
    "developer", "legal", "web", "challenge", "s", "share", "ar"]),
  x: new Set(["home", "explore", "search", "hashtag", "i", "intent", "share", "settings", "messages",
    "notifications", "compose", "login", "signup", "tos", "privacy", "lists", "communities"]),
  facebook: new Set(["watch", "groups", "events", "photo.php", "photo", "photos", "permalink.php", "story.php",
    "share", "sharer", "sharer.php", "hashtag", "marketplace", "reel", "reels", "videos", "login", "help",
    "ads", "plugins", "gaming", "pages", "people", "media", "public", "search", "stories", "profile.php",
    "l.php", "home.php", "business", "policies", "privacy", "dialog"]),
  threads: new Set(["search", "login", "t"]),
  tiktok: new Set([]),
};

function clean(handle: string | undefined | null): string | null {
  if (!handle) return null;
  let h = handle;
  try {
    h = decodeURIComponent(h);
  } catch { /* keep raw */ }
  h = h.replace(/^@/, "").toLowerCase().trim();
  return /^[\p{L}\p{N}._-]{1,100}$/u.test(h) ? h : null;
}

/** Account handle (lower-case, no @) for social platforms, else null. */
function handleOf(platform: string | null, path: string, params: [string, string][]): string | null {
  const seg = path.split("/").filter(Boolean);
  if (!platform || seg.length === 0) return null;
  const first = seg[0].toLowerCase();
  switch (platform) {
    case "instagram":
      if (first === "stories" && seg[1] && seg[1] !== "highlights") return clean(seg[1]);
      return RESERVED.instagram.has(first) ? null : clean(seg[0]);
    case "x":
      return RESERVED.x.has(first) ? null : clean(seg[0]);
    case "facebook": {
      if (first === "profile.php") return clean(params.find(([k]) => k === "id")?.[1]);
      if (first === "people" && seg[2]) return clean(seg[2]);
      return RESERVED.facebook.has(first) ? null : clean(seg[0]);
    }
    case "youtube":
      if (first.startsWith("@")) return clean(seg[0]);
      if ((first === "c" || first === "channel" || first === "user") && seg[1]) return clean(seg[1]);
      return null;
    case "tiktok":
    case "threads":
      return first.startsWith("@") ? clean(seg[0]) : null;
    default:
      return null;
  }
}
