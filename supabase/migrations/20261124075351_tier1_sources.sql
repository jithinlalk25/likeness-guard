-- Tier 1 discovery sources. Every new source gets a source_budget row with
-- hard daily caps; a source runs only when `enabled`. Sources that wait for a key or for a freed
-- SerpApi pool start disabled. query.opts carries per-template options (language, script, kind...).

alter table public.source_budget add column if not exists enabled boolean not null default true;
alter table public.query add column if not exists opts jsonb not null default '{}'::jsonb;

-- One list of source names for the three checks.
alter table public.query drop constraint query_source_check;
alter table public.item drop constraint item_source_check;
alter table public.source_budget drop constraint source_budget_source_check;

alter table public.query add constraint query_source_check check (source in (
  'serper_web', 'serper_images', 'serper_videos', 'serper_news', 'youtube', 'youtube_handles', 'lens',
  'brightdata_lens', 'exa', 'bing_images', 'bing_videos', 'google_short_videos', 'bing_reverse_image',
  'google_play', 'ads_transparency', 'dailymotion', 'gdelt', 'rss', 'huggingface', 'wordpress',
  'urlscan', 'fishaudio', 'vision'));
alter table public.source_budget add constraint source_budget_source_check check (source in (
  'serper_web', 'serper_images', 'serper_videos', 'serper_news', 'youtube', 'youtube_handles', 'lens',
  'brightdata_lens', 'exa', 'bing_images', 'bing_videos', 'google_short_videos', 'bing_reverse_image',
  'google_play', 'ads_transparency', 'dailymotion', 'gdelt', 'rss', 'huggingface', 'wordpress',
  'urlscan', 'fishaudio', 'vision'));
alter table public.item add constraint item_source_check check (source in (
  'serper_web', 'serper_images', 'serper_videos', 'serper_news', 'youtube', 'youtube_handles', 'lens',
  'brightdata_lens', 'exa', 'bing_images', 'bing_videos', 'google_short_videos', 'bing_reverse_image',
  'google_play', 'ads_transparency', 'dailymotion', 'gdelt', 'rss', 'huggingface', 'wordpress',
  'urlscan', 'fishaudio', 'vision', 'manual'));

-- Budgets. Serper keeps ~168 credits/day in total: /news takes 4 of web's 48.
--   source               every  daily cap  total cap   notes
--   serper_news          6 h    4          ~50/12 days 1 credit per call
--   youtube_handles      24 h   200        none        channels.list forHandle, 1 unit each (10k pool)
--   brightdata_lens      24 h   150        none        5,000 free credits a month; awaits key
--   exa                  1 h    24         none        ~720 a month inside the $10 credit; awaits key
--   SerpApi engines      ...    8 in all   240 in all  share the 250/month pool once Lens moves off it
--   scout2's sources     set when each client is wired; start disabled
insert into public.source_budget (source, every_minutes, daily_cap, total_cap, reserve, enabled) values
  ('serper_news',         360,   4, null, 0, true),
  ('youtube_handles',    1440, 200, null, 0, true),
  ('brightdata_lens',    1440, 150, null, 0, false),
  ('exa',                  60,  24, null, 0, false),
  ('bing_images',         720,   2,   60, 0, false),
  ('google_short_videos', 720,   2,   60, 0, false),
  ('bing_videos',        1440,   1,   30, 0, false),
  ('bing_reverse_image', 1440,   1,   30, 0, false),
  ('google_play',        1440,   1,   30, 0, false),
  ('ads_transparency',   1440,   1,   30, 0, false),
  ('dailymotion',          30,  96, null, 0, false),
  ('gdelt',                60,  72, null, 0, false),
  ('rss',                  30, 960, null, 0, false),
  ('huggingface',         360,  40, null, 0, false),
  ('wordpress',           360,  16, null, 0, false),
  ('urlscan',             360,  80, null, 0, false),
  ('fishaudio',          1440,  10, null, 0, false),
  ('vision',             1440,  20,  900, 0, false)
on conflict (source) do nothing;

-- serper_news total: 4/day to 6 Dec (IST) + 50 reserve; web gives up those 4 a day.
update public.source_budget
   set total_cap = used_total + ceil(4 * extract(epoch from (timestamptz '2026-12-06 18:30+00' - now())) / 86400)::int + 50,
       reserve = 50
 where source = 'serper_news';
update public.source_budget
   set daily_cap = 44,
       total_cap = used_total + ceil(44 * extract(epoch from (timestamptz '2026-12-06 18:30+00' - now())) / 86400)::int + 50
 where source = 'serper_web';
