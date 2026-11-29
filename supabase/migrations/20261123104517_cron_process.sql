-- Engine: pg_cron calls the process function every 2 minutes (Sifter -> Verifier -> Analyst ->
-- Gatekeeper -> Clusterer, about 100 s per run). It returns at once while engine_paused is true.
-- URL and secret come from Vault, so nothing secret lives in this file.
select cron.schedule(
  'process',
  '*/2 * * * *',
  $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/process',
    headers := jsonb_build_object(
                 'content-type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 140000
  );
  $$
);
