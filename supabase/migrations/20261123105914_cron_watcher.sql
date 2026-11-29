-- Watcher: pg_cron calls the watcher function every 6 hours (at minute 17, away from the other jobs).
-- It re-checks the links of staged and removed cases and returns at once while engine_paused is true.
select cron.schedule(
  'watcher',
  '17 */6 * * *',
  $$
  select net.http_post(
    url     := (select decrypted_secret from vault.decrypted_secrets where name = 'project_url') || '/functions/v1/watcher',
    headers := jsonb_build_object(
                 'content-type', 'application/json',
                 'x-cron-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret')),
    body    := '{}'::jsonb,
    timeout_milliseconds := 120000
  );
  $$
);
