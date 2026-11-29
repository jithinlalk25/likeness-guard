// Cheap HTML text extraction with regexes (the Edge runtime has a 2 s CPU limit; no DOM parser).

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
function decode(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => safeChar(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => safeChar(Number(d)))
    .replace(/&([a-z#0-9]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);
}
const safeChar = (n: number) => (n > 0 && n < 0x110000 ? String.fromCodePoint(n) : "");
const clean = (s: string | null | undefined) => (s == null ? null : decode(s).replace(/\s+/g, " ").trim() || null);

function meta(html: string, names: string[]): string | null {
  for (const name of names) {
    const re = new RegExp(
      `<meta[^>]+(?:property|name)\\s*=\\s*["']${name}["'][^>]*>`,
      "i",
    );
    const tag = html.match(re)?.[0];
    const content = tag?.match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
    if (content) return clean(content[1] ?? content[2]);
  }
  return null;
}

export interface PageInfo {
  title: string | null;
  description: string | null;
  og_image: string | null;
  text: string;
}

export function extractPage(html: string, baseUrl: string, excerptChars = 2_000): PageInfo {
  const title = clean(html.match(/<title[^>]*>([\s\S]{0,1000}?)<\/title>/i)?.[1]) ?? meta(html, ["og:title", "twitter:title"]);
  const description = meta(html, ["description", "og:description", "twitter:description"]);
  let og_image: string | null = null;
  const img = meta(html, ["og:image", "og:image:url", "og:image:secure_url", "twitter:image"]);
  if (img) {
    try {
      const u = new URL(img, baseUrl);
      if (u.protocol === "https:" || u.protocol === "http:") og_image = u.toString();
    } catch { /* ignore bad URLs */ }
  }
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ");
  const text = [description, clean(body)].filter(Boolean).join(" ").slice(0, excerptChars);
  return { title: title?.slice(0, 500) ?? null, description: description?.slice(0, 1000) ?? null, og_image, text };
}
