-- Labels a source attaches to a result: news_lead, likeness_model, voice_model, partial_match,
-- full_match, taken_down, redirected. Plain facts for the Analyst and the dashboard; never a route by themselves.
alter table public.item add column if not exists tags text[] not null default '{}';
