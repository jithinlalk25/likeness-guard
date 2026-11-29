-- Clerk -> Counsel -> Checker: pg_cron calls the cases function every 5 minutes. The function
-- returns at once while engine_paused is true. URL and secret come from Vault.
select cron.schedule(
  'cases',
  '*/5 * * * *',
  $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/cases',
    headers := jsonb_build_object(
                 'content-type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
