-- Wikipedia is an encyclopedia, not a news site: classify it as unknown.
insert into public.domain_class (domain, class, note) values
  ('wikipedia.org', 'unknown', 'Encyclopedia'),
  ('en.wikipedia.org', 'unknown', 'Encyclopedia')
on conflict (domain) do update set class = excluded.class, note = excluded.note;
