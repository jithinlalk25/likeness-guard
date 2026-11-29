-- AI image generators built for explicit images exist to make synthetic intimate imagery,
-- so they count as adult sites (gate rule A5). General-purpose generators stay 'unknown'.
insert into public.domain_class (domain, class, note) values
  ('promptchan.ai', 'adult', 'seed: NSFW AI image generator'),
  ('pornpen.ai',    'adult', 'seed: NSFW AI image generator'),
  ('soulgen.net',   'adult', 'seed: NSFW AI image generator')
on conflict (domain) do update set class = 'adult', note = excluded.note;
