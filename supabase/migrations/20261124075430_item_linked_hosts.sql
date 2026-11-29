-- Locker / short-link footprint: hosts a page links to, recorded by the Sifter as
-- [{operator, kind, host}] (domains only; those links are never fetched). Read by the Clerk and Counsel.
alter table public.item add column if not exists linked_hosts jsonb;
