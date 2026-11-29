-- Hand-added items (source 'manual') jump the queue: claim them before search results.
create or replace function public.claim_items(p_stage text, p_limit int, p_lease_s int)
returns setof public.item
language sql volatile set search_path = '' as $$
  update public.item i
     set lease_until = now() + make_interval(secs => p_lease_s),
         attempts    = i.attempts + 1
   where i.id in (
     select id from public.item
      where stage = p_stage and (lease_until is null or lease_until < now())
      order by (source = 'manual') desc, first_seen_at
      limit p_limit
      for update skip locked)
  returning i.*
$$;

revoke execute on function public.claim_items(text, int, int) from public, anon, authenticated;
