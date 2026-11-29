import { assertEquals } from "jsr:@std/assert@1.0.13";
import { gateRouteCounts, WORKER_REPORT_WINDOW_MS, workerOk } from "./overview.ts";

Deno.test("gateRouteCounts: fixed shape, unknown routes and nulls ignored", () => {
  assertEquals(gateRouteCounts([]), { auto: 0, review: 0, ignore: 0, minor_stop: 0 });
  assertEquals(
    gateRouteCounts([{ route: "auto", n: 61 }, { route: "ignore", n: 2647 }, { route: null, n: 3 }, { route: "bogus", n: 9 }]),
    { auto: 61, review: 0, ignore: 2647, minor_stop: 0 },
  );
});

Deno.test("workerOk: down, back up, or unknown from the Verifier's events", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000);
  // A fresh outage report and no successful check since: down.
  assertEquals(workerOk(ago(4 * 24 * 60), ago(58), now), false);
  assertEquals(workerOk(null, ago(5), now), false);
  // The throttled report repeats about hourly, so a 62-minute-old one still counts.
  assertEquals(workerOk(null, ago(62), now), false);
  // The worker came back: a check after the last report.
  assertEquals(workerOk(ago(1), ago(20), now), true);
  assertEquals(workerOk(ago(3), null, now), true);
  // Nothing recent either way (engine paused, or no image items lately).
  assertEquals(workerOk(ago(WORKER_REPORT_WINDOW_MS / 60_000 + 5), ago(200), now), null);
  assertEquals(workerOk(null, null, now), null);
});
