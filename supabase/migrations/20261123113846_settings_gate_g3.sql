-- Gate g3 adds rule R2c (likely legitimate news or fan content -> ignore). Items record the
-- version that routed them in item.gate_version.
update public.settings set value = '"g3"'::jsonb where key = 'gate_version';
