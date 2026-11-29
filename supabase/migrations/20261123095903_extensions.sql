-- Extensions used by Likeness Guard
create extension if not exists vector with schema extensions;   -- face embeddings (pgvector)
create extension if not exists pg_cron;                          -- scheduler
create extension if not exists pg_net with schema extensions;    -- HTTP calls from cron to Edge Functions
create extension if not exists supabase_vault;                   -- secrets for cron jobs
