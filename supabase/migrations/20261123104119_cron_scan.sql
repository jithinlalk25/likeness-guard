-- Scout: pg_cron calls the scan function every 15 minutes. The function itself decides which
-- sources are due (source_budget.every_minutes) and returns at once while engine_paused is true.
-- URL and secret come from Vault, so nothing secret lives in this file.
select cron.schedule(
  'scan',
  '*/15 * * * *',
  $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/scan',
    headers := jsonb_build_object(
                 'content-type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body    := '{"trigger":"cron"}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
