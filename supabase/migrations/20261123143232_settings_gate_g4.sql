-- Gate g4 adds A5 (known adult site naming Subject A -> auto, no image check) and the review flag
-- R8 (adult site without her full name). Items record the version that routed them in item.gate_version.
update public.settings set value = '"g4"'::jsonb where key = 'gate_version';
