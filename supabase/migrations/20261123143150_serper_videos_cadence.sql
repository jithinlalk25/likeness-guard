-- Google Videos (Serper /videos) as a fifth source, and a faster cadence that still makes the
-- one-off Serper credits last until 6 Dec. Measured costs: 1 credit per web or video page
-- (Google returns ~10 per page whatever `num` says), 2 credits for 100 images.
--
--   source         cadence   credits/call  calls/day  credits/day
--   serper_web     15 min    1             96         96   (rotates pages 1-3, then past week)
--   serper_images  60 min    2             24         48   (100 results per call)
--   serper_videos  60 min    1             24         24   (rotates pages 1-2, then past week)
--   total                                             168 per day x 13.25 days (to 6 Dec IST) = 2226
-- total_cap = credits already used + 13.25 days of daily_cap + a 50-credit reserve per source,
-- so 150 credits stay untouched at the end.

alter table public.query drop constraint query_source_check;
alter table public.query add constraint query_source_check
  check (source in ('serper_web', 'serper_images', 'serper_videos', 'youtube', 'lens'));
alter table public.item drop constraint item_source_check;
alter table public.item add constraint item_source_check
  check (source in ('serper_web', 'serper_images', 'serper_videos', 'lens', 'youtube', 'manual'));
alter table public.source_budget drop constraint source_budget_source_check;
alter table public.source_budget add constraint source_budget_source_check
  check (source in ('serper_web', 'serper_images', 'serper_videos', 'youtube', 'lens'));

insert into public.source_budget (source, every_minutes, daily_cap, total_cap, reserve)
values ('serper_videos', 60, 24, 0, 50)
on conflict (source) do nothing;

update public.source_budget b
   set every_minutes = v.every_minutes,
       daily_cap     = v.daily_cap,
       reserve       = 50,
       total_cap     = b.used_total + ceil(v.daily_cap * 13.25)::int + 50
  from (values ('serper_web', 15, 96), ('serper_images', 60, 48), ('serper_videos', 60, 24))
       as v (source, every_minutes, daily_cap)
 where b.source = v.source;

-- YouTube: every cron tick; the 90/day cap keeps 10 of Google's 100 daily searches spare.
update public.source_budget set every_minutes = 15 where source = 'youtube';
