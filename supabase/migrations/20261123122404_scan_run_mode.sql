-- Record whether a scan used the real APIs (live, record) or saved responses (replay, mock),
-- so scan_run history reconciles with source_budget, which only replay/mock runs leave untouched.
alter table public.scan_run
  add column mode text not null default 'live' check (mode in ('live', 'record', 'replay', 'mock'));
