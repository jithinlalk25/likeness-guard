// Claude prices in USD per million tokens (Anthropic first-party API, checked 23 Nov 2026).
// Haiku 5.5 is priced for prompts up to 100K tokens; ours are far shorter.
// Cache reads are 0.1x input; 5-minute cache writes are 1.25x input.

export interface Price {
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

export const PRICES: Record<string, Price> = {
  "claude-haiku-5-5": { input: 0.10, output: 0.50, cache_read: 0.01, cache_write: 0.125 },
  "claude-sonnet-5-5": { input: 2.00, output: 10.00, cache_read: 0.10, cache_write: 2.50 },
};

export interface Usage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

/** Cost of one call. Unknown models are priced like Sonnet so the daily cap stays conservative. */
export function costUsd(model: string, u: Usage): number {
  const p = PRICES[model] ?? PRICES["claude-sonnet-5-5"];
  const usd = ((u.input_tokens ?? 0) * p.input +
    (u.output_tokens ?? 0) * p.output +
    (u.cache_read_input_tokens ?? 0) * p.cache_read +
    (u.cache_creation_input_tokens ?? 0) * p.cache_write) / 1_000_000;
  return Math.round(usd * 1e6) / 1e6; // numeric(10,6)
}
