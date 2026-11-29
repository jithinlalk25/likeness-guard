-- Likeness Guard schema.
-- Every table has RLS on with no policies, and anon/authenticated get no privileges:
-- only Edge Functions (connecting as postgres) read or write data.

-- ---------------------------------------------------------------- config

create table public.settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now()
);

create table public.reference_face (
  id         uuid primary key default gen_random_uuid(),
  source_url text,
  embedding  extensions.vector(512) not null,
  det_score  real,
  added_at   timestamptz not null default now()
);

create table public.allowlist (
  id           uuid primary key default gen_random_uuid(),
  platform     text,
  handle_norm  text,
  domain       text,
  relationship text not null check (relationship in ('official', 'agency', 'production', 'family', 'press', 'other')),
  note         text,
  added_by     text not null default 'setup' check (added_by in ('setup', 'human')),
  created_at   timestamptz not null default now(),
  check (handle_norm is not null or domain is not null)
);

create table public.domain_class (
  domain text primary key,
  class  text not null check (class in ('adult', 'scam', 'news', 'official', 'social', 'video', 'unknown')),
  note   text
);

create table public.query (
  id          uuid primary key default gen_random_uuid(),
  source      text not null check (source in ('serper_web', 'serper_images', 'youtube', 'lens')),
  template    text not null,
  enabled     boolean not null default true,
  last_run_at timestamptz,
  runs        int not null default 0,
  new_items   int not null default 0,
  created_at  timestamptz not null default now()
);

create table public.source_budget (
  source        text primary key check (source in ('serper_web', 'serper_images', 'youtube', 'lens')),
  every_minutes int not null,
  daily_cap     int not null,
  used_today    int not null default 0,
  day           date,
  total_cap     int,
  used_total    int not null default 0,
  reserve       int not null default 0,
  last_run_at   timestamptz,
  last_error    text
);

create table public.scan_run (
  id         uuid primary key default gen_random_uuid(),
  source     text not null,
  trigger    text not null default 'cron' check (trigger in ('cron', 'scan_now')),
  queries    int not null default 0,
  results    int not null default 0,
  new_items  int not null default 0,
  error      text,
  started_at timestamptz not null default now(),
  ended_at   timestamptz
);

-- ---------------------------------------------------------------- cases and items

create table public.cases (
  id                uuid primary key default gen_random_uuid(),
  category          text check (category in ('impersonation', 'scam_ad', 'morph', 'ncii', 'synthetic_ncii',
                                             'news', 'fan_or_parody', 'unrelated', 'unknown')),
  stage             text not null default 'evidence'
                    check (stage in ('evidence', 'draft', 'check', 'staged', 'review', 'removed', 'closed')),
  confirmed         boolean not null default false,
  item_count        int not null default 0,
  platforms         text[] not null default '{}',
  reopen_count      int not null default 0,
  attempts          int not null default 0,
  lease_until       timestamptz,
  first_detected_at timestamptz,
  staged_at         timestamptz,
  removed_at        timestamptz,
  closed_at         timestamptz,
  manifest_sha256   text,
  error             text,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);

-- url = the page URL when there is one, else the image URL. No media columns.
create table public.item (
  id            uuid primary key default gen_random_uuid(),
  url           text not null,
  url_norm      text not null unique,
  page_url      text,
  image_url     text,
  domain        text,
  platform      text,
  handle_norm   text,
  source        text not null check (source in ('serper_web', 'serper_images', 'lens', 'youtube', 'manual')),
  query_id      uuid references public.query (id) on delete set null,
  title         text,
  snippet       text,
  text_excerpt  text,
  name_match    boolean,
  -- pipeline
  stage         text not null default 'new'
                check (stage in ('new', 'verify', 'analyze', 'gate', 'cluster', 'done', 'dropped', 'error')),
  drop_reason   text,
  attempts      int not null default 0,
  lease_until   timestamptz,
  -- image signals (numbers only, from the worker)
  sha256        text,
  pdq           bit(256),
  pdq_quality   int,
  width         int,
  height        int,
  nsfw_label    text check (nsfw_label in ('safe', 'suggestive', 'sexual')),
  nsfw_score    real,
  face_count    int,
  face_sim      real,
  face_band     text check (face_band in ('certain', 'confident', 'uncertain', 'weak', 'none')),
  other_faces   int,
  pdq_match_item_id   uuid,
  pdq_match_dist      int,
  pdq_match_case_id   uuid,
  pdq_match_confirmed boolean,
  -- decision
  domain_class  text,
  llm_verdict   jsonb,
  route         text check (route in ('auto', 'review', 'ignore', 'minor_stop')),
  rules_fired   text[],
  gate_version  text,
  gated_at      timestamptz,
  -- case and liveness
  case_id         uuid references public.cases (id) on delete set null,
  live_state      text not null default 'unknown' check (live_state in ('live', 'down', 'unknown')),
  down_since      timestamptz,
  live_checks     int not null default 0,
  last_checked_at timestamptz,
  first_seen_at   timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  error           text
);

create table public.evidence (
  id          uuid primary key default gen_random_uuid(),
  case_id     uuid not null references public.cases (id) on delete cascade,
  item_id     uuid references public.item (id) on delete set null,
  kind        text not null check (kind in ('headers', 'page_text', 'rdap', 'hashes', 'manifest')),
  data        jsonb,
  sha256      text,
  captured_at timestamptz not null default now()
);

create table public.draft (
  id            uuid primary key default gen_random_uuid(),
  case_id       uuid not null references public.cases (id) on delete cascade,
  route         text not null check (route in ('it_rules', 'take_it_down', 'platform_form')),
  variant       text,
  platform      text,
  fields        jsonb not null default '{}',
  rendered_text text,
  preview       jsonb,
  check_report  jsonb,
  due_hours     int,
  staged_at     timestamptz,
  previewed_at  timestamptz,
  superseded    boolean not null default false,
  transmitted   boolean not null default false check (transmitted = false),  -- Likeness Guard never sends
  created_at    timestamptz not null default now()
);

create table public.review_task (
  id                  uuid primary key default gen_random_uuid(),
  kind                text not null check (kind in ('item', 'case')),
  item_id             uuid references public.item (id) on delete cascade,
  case_id             uuid references public.cases (id) on delete cascade,
  reasons             text[] not null default '{}',
  investigator_report jsonb,
  investigated_at     timestamptz,
  decision            text check (decision in ('confirm', 'false_positive', 'whitelist', 'leave_alone')),
  comment             text,
  decided_at          timestamptz,
  created_at          timestamptz not null default now(),
  check (kind <> 'item' or item_id is not null),
  check (kind <> 'case' or case_id is not null)
);

-- ---------------------------------------------------------------- logs

-- Activity feed and audit log. Append-only (see trigger below). No foreign keys,
-- so the history survives when items or cases are deleted.
create table public.event (
  id       bigserial primary key,
  at       timestamptz not null default now(),
  agent    text not null,
  action   text not null,
  item_id  uuid,
  case_id  uuid,
  message  text,
  data     jsonb
);

create table public.llm_call (
  id                 bigserial primary key,
  at                 timestamptz not null default now(),
  agent              text,
  model              text,
  input_tokens       int,
  output_tokens      int,
  cache_read_tokens  int,
  cache_write_tokens int,
  cost_usd           numeric(10, 6) not null default 0,
  stop_reason        text,
  ok                 boolean,
  error              text,
  item_id            uuid,
  case_id            uuid
);

create table public.eval_result (
  id          bigserial primary key,
  suite       text not null,
  metric      text not null,
  value       double precision,
  n           int,
  notes       text,
  computed_at timestamptz not null default now()
);

-- ---------------------------------------------------------------- indexes

create index item_stage_lease_idx    on public.item (stage, lease_until);
create index item_case_id_idx        on public.item (case_id);
create index item_query_id_idx       on public.item (query_id);
create index item_first_seen_idx     on public.item (first_seen_at desc);
create index item_route_idx          on public.item (route);
create index item_handle_idx         on public.item (platform, handle_norm) where handle_norm is not null;
create index cases_stage_lease_idx   on public.cases (stage, lease_until);
create index cases_created_idx       on public.cases (created_at desc);
create index evidence_case_id_idx    on public.evidence (case_id);
create index evidence_item_id_idx    on public.evidence (item_id);
create index draft_case_id_idx       on public.draft (case_id);
create index review_task_item_id_idx on public.review_task (item_id);
create index review_task_case_id_idx on public.review_task (case_id);
create index review_task_open_idx    on public.review_task (created_at) where decision is null;
create unique index review_task_one_open_per_item on public.review_task (item_id)
  where decision is null and kind = 'item';
create index event_item_id_idx       on public.event (item_id);
create index event_case_id_idx       on public.event (case_id);
create index event_agent_idx         on public.event (agent, id desc);
create index llm_call_at_idx         on public.llm_call (at);
create index scan_run_started_idx    on public.scan_run (started_at desc);
create index allowlist_handle_idx    on public.allowlist (platform, handle_norm);
create index allowlist_domain_idx    on public.allowlist (domain);

-- ---------------------------------------------------------------- triggers

create function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

create trigger item_touch     before update on public.item     for each row execute function public.touch_updated_at();
create trigger cases_touch    before update on public.cases    for each row execute function public.touch_updated_at();
create trigger settings_touch before update on public.settings for each row execute function public.touch_updated_at();

create function public.event_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'event is append-only';
end $$;

create trigger event_no_update before update or delete on public.event
  for each row execute function public.event_append_only();
create trigger event_no_truncate before truncate on public.event
  for each statement execute function public.event_append_only();

-- ---------------------------------------------------------------- helpers

-- Today's date in India (budget days are IST calendar days).
create function public.ist_today() returns date
language sql stable set search_path = '' as $$
  select (now() at time zone 'Asia/Kolkata')::date
$$;

-- Lease a batch of items in one stage. Skips rows another worker holds.
create function public.claim_items(p_stage text, p_limit int, p_lease_s int)
returns setof public.item
language sql volatile set search_path = '' as $$
  update public.item i
     set lease_until = now() + make_interval(secs => p_lease_s),
         attempts    = i.attempts + 1
   where i.id in (
     select id from public.item
      where stage = p_stage and (lease_until is null or lease_until < now())
      order by first_seen_at
      limit p_limit
      for update skip locked)
  returning i.*
$$;

create function public.claim_cases(p_stage text, p_limit int, p_lease_s int)
returns setof public.cases
language sql volatile set search_path = '' as $$
  update public.cases c
     set lease_until = now() + make_interval(secs => p_lease_s),
         attempts    = c.attempts + 1
   where c.id in (
     select id from public.cases
      where stage = p_stage and (lease_until is null or lease_until < now())
      order by created_at
      limit p_limit
      for update skip locked)
  returning c.*
$$;

-- Spend n calls from a source's budget, atomically. False when the daily cap
-- or the one-off total (minus its reserve) would be exceeded.
create function public.spend_budget(p_source text, p_n int) returns boolean
language plpgsql volatile set search_path = '' as $$
declare
  ok boolean;
begin
  update public.source_budget
     set used_today = 0, day = public.ist_today()
   where source = p_source and day is distinct from public.ist_today();

  update public.source_budget
     set used_today = used_today + p_n,
         used_total = used_total + p_n
   where source = p_source
     and used_today + p_n <= daily_cap
     and (total_cap is null or used_total + p_n <= total_cap - reserve)
  returning true into ok;

  return coalesce(ok, false);
end $$;

-- Best cosine similarity of an embedding to Subject A's reference faces.
create function public.match_face(p_embedding extensions.vector(512)) returns real
language sql stable set search_path = '' as $$
  select max(1 - (embedding operator(extensions.<=>) p_embedding))::real
    from public.reference_face
$$;

-- Nearest PDQ hash among items that belong to a case (Hamming distance).
create function public.pdq_nearest(p_pdq bit(256), p_exclude uuid)
returns table (item_id uuid, case_id uuid, dist int, confirmed boolean)
language sql stable set search_path = '' as $$
  select i.id, i.case_id, bit_count(i.pdq # p_pdq)::int as dist, c.confirmed
    from public.item i
    join public.cases c on c.id = i.case_id
   where i.pdq is not null
     and i.id is distinct from p_exclude
     and coalesce(i.pdq_quality, 0) >= coalesce(
           (select (value ->> 'min_quality')::int from public.settings where key = 'pdq'), 50)
   order by dist
   limit 1
$$;

revoke execute on function
  public.touch_updated_at(), public.event_append_only(), public.ist_today(),
  public.claim_items(text, int, int), public.claim_cases(text, int, int),
  public.spend_budget(text, int), public.match_face(extensions.vector),
  public.pdq_nearest(bit, uuid)
from public, anon, authenticated;

-- ---------------------------------------------------------------- lock down

alter table public.settings       enable row level security;
alter table public.reference_face enable row level security;
alter table public.allowlist      enable row level security;
alter table public.domain_class   enable row level security;
alter table public.query          enable row level security;
alter table public.source_budget  enable row level security;
alter table public.scan_run       enable row level security;
alter table public.cases          enable row level security;
alter table public.item           enable row level security;
alter table public.evidence       enable row level security;
alter table public.draft          enable row level security;
alter table public.review_task    enable row level security;
alter table public.event          enable row level security;
alter table public.llm_call       enable row level security;
alter table public.eval_result    enable row level security;

revoke all on all tables    in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on tables    from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on sequences from anon, authenticated;
alter default privileges for role postgres in schema public revoke all on functions from anon, authenticated;

-- ---------------------------------------------------------------- seeds

insert into public.settings (key, value) values
  ('engine_paused',           'true'),
  ('claude_daily_cap_usd',    '5'),
  ('face_bands',              '{"certain": 0.60, "confident": 0.50, "uncertain": 0.40, "weak": 0.30}'),
  ('pdq',                     '{"match": 31, "near": 10, "min_quality": 50}'),
  ('gate_version',            '"g1"'),
  ('investigator_daily_runs', '10'),
  ('scan_now_cooldown_min',   '10'),
  ('last_scan_now_at',        'null');

insert into public.source_budget (source, every_minutes, daily_cap, total_cap, reserve, day) values
  ('serper_web',      30, 48, 1800, 50, public.ist_today()),
  ('serper_images',  120, 12,  500, 20, public.ist_today()),
  ('lens',          1440,  8,  240, 10, public.ist_today()),
  ('youtube',         16, 90, null,  0, public.ist_today());

insert into public.domain_class (domain, class, note) values
  -- social
  ('instagram.com', 'social', null), ('facebook.com', 'social', null), ('fb.com', 'social', null),
  ('x.com', 'social', null), ('twitter.com', 'social', null), ('threads.net', 'social', null),
  ('threads.com', 'social', null), ('reddit.com', 'social', null), ('snapchat.com', 'social', null),
  ('linkedin.com', 'social', null), ('pinterest.com', 'social', null), ('tumblr.com', 'social', null),
  ('quora.com', 'social', null), ('sharechat.com', 'social', null), ('mojapp.in', 'social', null),
  ('t.me', 'social', 'Telegram (not scanned)'),
  -- video
  ('youtube.com', 'video', null), ('youtu.be', 'video', null), ('tiktok.com', 'video', null),
  ('dailymotion.com', 'video', null), ('vimeo.com', 'video', null), ('rumble.com', 'video', null),
  -- Indian news and entertainment news
  ('indiatimes.com', 'news', null), ('hindustantimes.com', 'news', null), ('ndtv.com', 'news', null),
  ('indianexpress.com', 'news', null), ('thehindu.com', 'news', null), ('news18.com', 'news', null),
  ('indiatoday.in', 'news', null), ('firstpost.com', 'news', null), ('deccanherald.com', 'news', null),
  ('manoramaonline.com', 'news', null), ('onmanorama.com', 'news', null), ('mathrubhumi.com', 'news', null),
  ('thenewsminute.com', 'news', null), ('scroll.in', 'news', null), ('theprint.in', 'news', null),
  ('filmibeat.com', 'news', null), ('pinkvilla.com', 'news', null), ('bollywoodhungama.com', 'news', null),
  ('koimoi.com', 'news', null), ('123telugu.com', 'news', null), ('sify.com', 'news', null),
  -- global news and reference
  ('bbc.com', 'news', null), ('bbc.co.uk', 'news', null), ('reuters.com', 'news', null),
  ('theguardian.com', 'news', null), ('nytimes.com', 'news', null), ('cnn.com', 'news', null),
  ('apnews.com', 'news', null), ('wikipedia.org', 'news', 'Encyclopedia; treated like news'),
  ('imdb.com', 'news', 'Film database; treated like news'),
  -- official
  ('cybercrime.gov.in', 'official', 'National Cyber Crime Reporting Portal'),
  ('pib.gov.in', 'official', 'Government press releases'),
  ('meity.gov.in', 'official', 'Ministry of Electronics and IT'),
  -- adult (classification only; never opened)
  ('pornhub.com', 'adult', null), ('xvideos.com', 'adult', null), ('xnxx.com', 'adult', null),
  ('xhamster.com', 'adult', null), ('redtube.com', 'adult', null), ('youporn.com', 'adult', null),
  ('spankbang.com', 'adult', null), ('eporner.com', 'adult', null), ('tnaflix.com', 'adult', null),
  ('motherless.com', 'adult', null), ('onlyfans.com', 'adult', null), ('fansly.com', 'adult', null),
  -- image hosts
  ('imgur.com', 'unknown', 'Image host'), ('ibb.co', 'unknown', 'Image host'),
  ('imgbb.com', 'unknown', 'Image host'), ('postimg.cc', 'unknown', 'Image host'),
  ('flickr.com', 'unknown', 'Image host'), ('imagetwist.com', 'unknown', 'Image host'),
  ('pixhost.to', 'unknown', 'Image host');
