-- Gate g2: A4 (clear-cut intimate) now requires nsfw_label = 'sexual'.
update public.settings set value = '"g2"'::jsonb where key = 'gate_version';
