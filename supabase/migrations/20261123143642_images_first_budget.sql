-- Google Images first: 100 results per call (2 credits, measured) and the thumbnails lead to the
-- video pages, so images get the largest share of the one-off Serper credits; web second, videos third.
--
--   source         cadence   credits/call  calls/day  credits/day  share
--   serper_images  30 min    2             48         96           57%
--   serper_web     30 min    1             48         48           29%
--   serper_videos  60 min    1             24         24           14%
--   total                                             168 per day x 13.2 days (to 6 Dec IST) = 2218
-- total_cap = credits already used + 13.2 days of daily_cap + a 50-credit reserve per source,
-- so 150 credits stay untouched at the end (balance at the time of writing: 2454).
update public.source_budget b
   set every_minutes = v.every_minutes,
       daily_cap     = v.daily_cap,
       reserve       = 50,
       total_cap     = b.used_total + ceil(v.daily_cap * 13.2)::int + 50
  from (values ('serper_images', 30, 96), ('serper_web', 30, 48), ('serper_videos', 60, 24))
       as v (source, every_minutes, daily_cap)
 where b.source = v.source;
