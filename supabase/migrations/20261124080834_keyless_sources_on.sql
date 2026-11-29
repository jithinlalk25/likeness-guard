-- Keyless and feed sources go live (clients by scout2, recorded once each). Caps are hard daily limits.
--   source       every   daily cap  calls per run                      notes
--   dailymotion  30 min  48         1 (100 newest per call)            keyless
--   gdelt        30 min  48         1 (India, then worldwide)          keyless; 429s are soft
--   rss          60 min  600        1 per feed (Alerts + 10 fact-check) Alerts need GOOGLE_ALERTS_RSS_FEEDS
--   huggingface  6 h     40         8 (3 slugs × models/spaces + 2 full-text)
--   wordpress    6 h     16         1-2 (20 per page)
-- Waiting for keys (stay off): urlscan (URLSCAN_API_KEY), fishaudio (FISH_AUDIO_API_KEY),
-- vision (GOOGLE_CLOUD_VISION_API_KEY; 32/day keeps a 31-day month at 992 of 1,000 free units).
update public.source_budget b
   set every_minutes = v.every_minutes, daily_cap = v.daily_cap, enabled = v.enabled
  from (values
    ('dailymotion',   30,  48, true),
    ('gdelt',         30,  48, true),
    ('rss',           60, 600, true),
    ('huggingface',  360,  40, true),
    ('wordpress',    360,  16, true),
    ('urlscan',      360,  80, false),
    ('fishaudio',   1440,  10, false),
    ('vision',      1440,  32, false)
  ) as v (source, every_minutes, daily_cap, enabled)
 where b.source = v.source;
