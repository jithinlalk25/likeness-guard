-- Gate g6: R2c no longer blocked by a "suggestive" NSFW label; R2b also ignores an uncertain face the AI
-- rejects as unrelated; new R2d ignores weak/no-face items with no sign of harm; A5 needs an intimate
-- or unknown Analyst category.
update public.settings set value = '"g6"'::jsonb where key = 'gate_version';
