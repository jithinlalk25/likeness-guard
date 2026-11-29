-- Bright Data search pages on the existing SERP zone (5,000 free credits a month, 1 per call):
-- Google's Short videos tab (Reels, TikTok, Shorts) and Bing web (a second index, plus search ads).
-- Lens through this zone cannot read Wikimedia-hosted reference photos (measured 28 Nov), so
-- brightdata_lens stays off and SerpApi keeps Lens. Both new sources start disabled.

alter table public.query drop constraint query_source_check;
alter table public.item drop constraint item_source_check;
alter table public.source_budget drop constraint source_budget_source_check;

alter table public.query add constraint query_source_check check (source in (
  'serper_web', 'serper_images', 'serper_videos', 'serper_news', 'youtube', 'youtube_handles', 'lens',
  'brightdata_lens', 'brightdata_shorts', 'brightdata_bing', 'exa', 'bing_images', 'bing_videos',
  'google_short_videos', 'bing_reverse_image', 'google_play', 'ads_transparency', 'dailymotion', 'gdelt',
  'rss', 'huggingface', 'wordpress', 'urlscan', 'fishaudio', 'vision'));
alter table public.source_budget add constraint source_budget_source_check check (source in (
  'serper_web', 'serper_images', 'serper_videos', 'serper_news', 'youtube', 'youtube_handles', 'lens',
  'brightdata_lens', 'brightdata_shorts', 'brightdata_bing', 'exa', 'bing_images', 'bing_videos',
  'google_short_videos', 'bing_reverse_image', 'google_play', 'ads_transparency', 'dailymotion', 'gdelt',
  'rss', 'huggingface', 'wordpress', 'urlscan', 'fishaudio', 'vision'));
alter table public.item add constraint item_source_check check (source in (
  'serper_web', 'serper_images', 'serper_videos', 'serper_news', 'youtube', 'youtube_handles', 'lens',
  'brightdata_lens', 'brightdata_shorts', 'brightdata_bing', 'exa', 'bing_images', 'bing_videos',
  'google_short_videos', 'bing_reverse_image', 'google_play', 'ads_transparency', 'dailymotion', 'gdelt',
  'rss', 'huggingface', 'wordpress', 'urlscan', 'fishaudio', 'vision', 'manual'));

-- Hourly, 30 calls a day each: at most 1,800 credits a month, well inside the free 5,000.
insert into public.source_budget (source, every_minutes, daily_cap, total_cap, reserve, enabled) values
  ('brightdata_shorts', 60, 30, null, 0, false),
  ('brightdata_bing',   60, 30, null, 0, false)
on conflict (source) do nothing;
