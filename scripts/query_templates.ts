// Search query templates for the Scout. Only "{name}" ever stands for Subject A; the scan fills it from
// SUBJECT_NAME_VARIANTS (Latin and Devanagari by default, or the script named in opts.script).
// The concern words are what the product looks for: impersonation, scam ads, morphs, deepfakes, and
// leaked or synthetic intimate content.

export interface Template {
  source: string;
  template: string;
  opts?: Record<string, unknown>;
}

const quoted = (source: string, words: string[], opts?: Record<string, unknown>): Template[] =>
  words.map((c) => ({ source, template: `"{name}" ${c}`, ...(opts ? { opts } : {}) }));
const plain = (source: string, words: string[], opts?: Record<string, unknown>): Template[] =>
  words.map((c) => ({ source, template: `{name} ${c}`.trim(), ...(opts ? { opts } : {}) }));
const raw = (source: string, templates: string[], opts?: Record<string, unknown>): Template[] =>
  templates.map((template) => ({ source, template, ...(opts ? { opts } : {}) }));

// ---------------------------------------------------------------- Google (Serper)

const WEB = [
  "official account", "fan page", "giveaway", "investment", "crypto", "deepfake", "leaked", "mms",
  "morphed", "fake account", "trading app", "AI video", "viral video", "ki viral video",
  "वायरल वीडियो", "डीपफेक", "का फर्जी अकाउंट", "leaked video", "private video", "deepfake video",
  "viral mms", "एमएमएस",
];
// Google Images gets the most templates: 100 results per call, and thumbnails lead to the video pages.
const IMAGES = [
  "deepfake", "morphed photo", "leaked photos", "fake photo", "AI photo", "giveaway", "morphed", "mms",
  "leaked", "fake", "AI generated", "leaked video", "private video", "deepfake video", "viral mms",
  "एमएमएस",
];
const VIDEOS = [
  "mms", "leaked video", "deepfake video", "viral video", "AI video",
];
// Short videos tab (Reels, TikTok, Shorts): scam and impersonation clips as well as fakes.
const SHORTS = [
  "viral video", "deepfake", "AI video", "leaked video", "giveaway", "investment", "official", "fan page",
];
const NEWS = ["deepfake", "morphed photo", "fake account complaint", "personality rights high court", "fake ad investment"];

// Template packs: platform surfaces that plain name queries never rank.
const IMPERSONATION = [
  'site:instagram.com "{name}" official',
  'site:instagram.com "{name}" fan',
  'site:x.com "{name}"',
  'site:facebook.com "{name}" giveaway',
  'site:facebook.com "{name}" official page',
  "site:linktr.ee {name}",
  "(site:beacons.ai OR site:bio.link OR site:taplink.cc OR site:lnk.bio OR site:allmylinks.com OR site:solo.to) {name}",
  'site:instagram.com "{name}" (official OR fan OR fc OR real OR private)',
  'site:facebook.com "{name}" (official OR "fan page")',
  '"whatsapp.com/channel" {name}',
  '"chat.whatsapp.com" {name}',
  "site:play.google.com {name}",
  'intitle:"{name}" "official website"',
  '"{name}" "fan club" (membership OR registration OR fee)',
];
const SOCIAL = [
  '"{name}" site:instagram.com/reel',
  '"{name}" investment site:facebook.com/reel',
  '"{name}" (deepfake OR viral OR leaked) site:x.com',
  '"{name}" (deepfake OR viral OR mms) site:tiktok.com',
  '"{name}" site:sharechat.com',
  '"{name}" site:snapchat.com',
  'site:reddit.com "{name}" (AI OR deepfake OR morphed OR edit)',
];
const BLOG_LOCKER_PASTE = [
  '"{name}" "viral video" (site:blogspot.com OR site:sites.google.com OR site:wordpress.com)',
  '"{name}" "viral video" (site:medium.com OR site:wixsite.com OR site:weebly.com OR site:substack.com)',
  '"{name}" (terabox OR diskwala OR "mega.nz" OR mediafire) video',
  '"{name}" ("drive.google.com" OR terabox) video link',
  '"{name}" (site:terabox.com OR site:1024terabox.com OR site:mega.nz OR site:mediafire.com)',
  '"{name}" (site:rentry.co OR site:rentry.org OR site:justpaste.it OR site:hackmd.io OR site:pastebin.com OR site:pastelink.net) video',
  '"{name}" "video" (site:scribd.com OR site:yumpu.com OR site:issuu.com OR site:fliphtml5.com)',
  '"{name}" filetype:pdf video',
  '"{name}" (apk OR wallpaper OR merch)',
];
const MODEL_HUBS = [
  '"{name}" (lora OR checkpoint OR model OR rvc) site:civarchive.com',
  '"{name}" (LoRA OR model OR "Indian actress") site:tensor.art',
  '"{name}" (LoRA OR model OR face) site:seaart.ai',
  '"{name}" (site:fish.audio OR site:voice-models.com OR site:jammable.com OR site:fakeyou.com OR site:voice.ai OR site:magichour.ai)',
  '"{name}" (site:character.ai OR site:janitorai.com OR site:chub.ai OR site:crushon.ai OR site:spicychat.ai)',
];
const SCAM = [
  '"{name}" "new investment platform"', '"{name}" "passive income" app', '"{name}" arrested news',
  '"{name}" interview "earns" daily', '"{name}" "trading platform" interview', '"{name}" AI trading "quantum"',
  '"{name}" bitcoin interview', '"{name}" निवेश प्लेटफॉर्म', '"{name}" गिरफ्तार', '"{name}" कमाई ऐप',
];

// Regional languages: native-script name (opts.script; Latin when there is no such variant) + native
// concern words. `hl` sets Google's interface language, `lang` YouTube's relevanceLanguage.
const REGIONAL: { lang: string; script: string; viral: string; morph: string }[] = [
  { lang: "hi", script: "Devanagari", viral: "वायरल वीडियो", morph: "डीपफेक वीडियो" },
  { lang: "mr", script: "Devanagari", viral: "व्हायरल व्हिडिओ", morph: "मॉर्फ फोटो" },
  { lang: "ta", script: "Tamil", viral: "வைரல் வீடியோ", morph: "மார்பிங் புகைப்படம்" },
  { lang: "te", script: "Telugu", viral: "వైరల్ వీడియో", morph: "మార్ఫింగ్ ఫోటో" },
  { lang: "ml", script: "Malayalam", viral: "വൈറൽ വീഡിയോ", morph: "മോർഫിംഗ് ഫോട്ടോ" },
  { lang: "kn", script: "Kannada", viral: "ವೈರಲ್ ವಿಡಿಯೋ", morph: "ಮಾರ್ಫಿಂಗ್ ಫೋಟೋ" },
  { lang: "bn", script: "Bengali", viral: "ভাইরাল ভিডিও", morph: "মর্ফ করা ছবি" },
];

// ---------------------------------------------------------------- YouTube

const YOUTUBE = [
  "official account", "fan page", "giveaway", "investment", "crypto", "deepfake", "viral video", "mms",
  "leaked video", "AI video", "वायरल वीडियो", "mms video", "deepfake video",
];

// ---------------------------------------------------------------- the full list

/**
 * Explicit search terms. Finding leaked or synthetic intimate content needs the words people use to
 * share it. Those lists stay out of this public repo so it isn't a ready-made search recipe; the setup
 * script loads them from a private JSON file (QUERY_TERMS_FILE) with the keys below. Without the file,
 * the Scout still runs every other template.
 */
export interface PrivateTerms {
  web?: string[];
  images?: string[];
  videos?: string[];
  youtube?: string[];
  youtube_short?: string[];
}

export const buildTemplates = (extra: PrivateTerms = {}): Template[] => [
  ...quoted("serper_web", [...WEB, ...(extra.web ?? [])]),
  ...raw("serper_web", [...IMPERSONATION, ...SOCIAL, ...BLOG_LOCKER_PASTE, ...MODEL_HUBS, ...SCAM]),
  ...REGIONAL.map((r) => ({ source: "serper_web", template: `"{name}" ${r.viral}`, opts: { script: r.script, hl: r.lang } })),
  ...quoted("serper_images", [...IMAGES, ...(extra.images ?? [])]),
  ...raw("serper_images", [
    "{name} (site:ibb.co OR site:postimg.cc OR site:pixhost.to OR site:imgbb.com)",
    "{name} site:pinterest.com",
  ]),
  ...quoted("serper_videos", [...VIDEOS, ...(extra.videos ?? [])]),
  ...raw("serper_videos", ['"{name}" site:instagram.com/reel', '"{name}" site:vimeo.com']),
  ...plain("serper_news", NEWS),
  ...plain("youtube", [...YOUTUBE, ...(extra.youtube ?? [])]),
  ...REGIONAL.flatMap((r) => [
    { source: "youtube", template: `{name} ${r.viral}`, opts: { script: r.script, lang: r.lang } },
    { source: "youtube", template: `{name} ${r.morph}`, opts: { script: r.script, lang: r.lang } },
  ]),
  ...plain("youtube", ["", "official", "fans"], { kind: "channel" }),
  ...plain("youtube", ["viral", "deepfake", ...(extra.youtube_short ?? [])], { duration: "short" }),
  { source: "youtube_handles", template: "{name}", opts: { script: "Latin" } },
  // Keyless and feed sources (clients by scout2). GDELT and RSS build their own requests; the
  // "{name}" template is a placeholder that carries opts.
  { source: "dailymotion", template: '"{name}"' },
  { source: "gdelt", template: "{name}", opts: { country: "IN" } },
  { source: "gdelt", template: "{name}" },
  { source: "rss", template: "{name}", opts: { feeds: "alerts" } },
  { source: "rss", template: "{name}", opts: { feeds: "factcheck" } },
  { source: "huggingface", template: "{name}", opts: { script: "Latin" } },
  { source: "wordpress", template: '"{name}"' },
  { source: "urlscan", template: "{name}", opts: { script: "Latin" } },
  { source: "fishaudio", template: "{name}", opts: { script: "Latin" } },
  { source: "fishaudio", template: "{name}", opts: { language: "hi" } },
  // Waiting for keys or the freed SerpApi pool (their sources are disabled until then).
  ...raw("exa", [
    "news article claims actress {name} invested in a trading platform",
    "{name} official app download giveaway",
    "website with deepfake videos of actress {name}",
    "fake advertisement using {name} to promote investment",
  ]),
  ...quoted("bing_images", ["hot", "deepfake", "morphed"]),
  ...quoted("bing_videos", ["viral video", "deepfake"]),
  ...quoted("google_short_videos", ["", "viral"]).map((t) => ({ ...t, template: t.template.trim() })),
  // Bright Data search pages (same zone as its Lens client): the Short videos tab and Bing web.
  ...quoted("brightdata_shorts", ["", ...SHORTS, ...(extra.videos ?? [])]).map((t) => ({ ...t, template: t.template.trim() })),
  ...quoted("brightdata_bing", [...WEB, ...(extra.web ?? [])]),
  ...raw("brightdata_bing", [...IMPERSONATION, ...SCAM]),
  ...plain("google_play", [""]),
  ...plain("ads_transparency", [""]),
];

/** Watchlist pack: "{name}" restricted to known leak, fake and NSFW-AI sites, at most 8 per query. */
export function watchlistTemplates(domains: string[]): Template[] {
  const out: Template[] = [];
  for (let i = 0; i < domains.length; i += 8) {
    const sites = domains.slice(i, i + 8).map((d) => `site:${d}`).join(" OR ");
    out.push({ source: "serper_web", template: `"{name}" (${sites})` });
  }
  return out;
}
