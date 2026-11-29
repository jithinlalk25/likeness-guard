// Typed access to the `settings` key/value table.
import type postgres from "npm:postgres@3.4.5";

export interface FaceBands {
  certain: number;
  confident: number;
  uncertain: number;
  weak: number;
}

export interface Settings {
  engine_paused: boolean;
  claude_daily_cap_usd: number;
  face_bands: FaceBands;
  pdq: { match: number; near: number; min_quality: number };
  gate_version: string;
  investigator_daily_runs: number;
  scan_now_cooldown_min: number;
  last_scan_now_at: string | null;
}

export const DEFAULT_SETTINGS: Settings = {
  engine_paused: true,
  claude_daily_cap_usd: 5,
  face_bands: { certain: 0.6, confident: 0.5, uncertain: 0.4, weak: 0.3 },
  pdq: { match: 31, near: 10, min_quality: 50 },
  gate_version: "g5",
  investigator_daily_runs: 10,
  scan_now_cooldown_min: 10,
  last_scan_now_at: null,
};

export async function getSettings(sql: postgres.Sql): Promise<Settings> {
  const rows = await sql<{ key: string; value: unknown }[]>`select key, value from settings`;
  const out: Record<string, unknown> = { ...DEFAULT_SETTINGS };
  for (const { key, value } of rows) if (key in DEFAULT_SETTINGS) out[key] = value;
  return out as unknown as Settings;
}

export async function setSetting<K extends keyof Settings>(
  sql: postgres.Sql,
  key: K,
  value: Settings[K],
): Promise<void> {
  await sql`
    insert into settings (key, value) values (${key}, ${JSON.stringify(value)}::text::jsonb)
    on conflict (key) do update set value = excluded.value`;
}
