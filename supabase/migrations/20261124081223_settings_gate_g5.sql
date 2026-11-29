-- Gate g5 adds the review flag R9: items tagged likeness_model or voice_model (AI models of a
-- likeness or voice, which have no image to face-match) are never ignored by R2, R2b or R2c.
update public.settings set value = '"g5"'::jsonb where key = 'gate_version';
