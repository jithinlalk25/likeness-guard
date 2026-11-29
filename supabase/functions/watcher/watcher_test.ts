import { assertEquals } from "jsr:@std/assert@1.0.13";
import { nextCaseStage, youtubeVerdict } from "./run.ts";

Deno.test("nextCaseStage: all down -> removed; any back up -> staged; otherwise no change", () => {
  assertEquals(nextCaseStage("staged", ["down", "down"]), "removed");
  assertEquals(nextCaseStage("staged", ["down", "unknown"]), null);
  assertEquals(nextCaseStage("staged", ["down", "live"]), null);
  assertEquals(nextCaseStage("removed", ["down", "live"]), "staged");
  assertEquals(nextCaseStage("removed", ["down", "unknown"]), null);
  assertEquals(nextCaseStage("review", ["down"]), null);
  assertEquals(nextCaseStage("staged", []), null);
});

Deno.test("youtubeVerdict: from the API lookup; an API error is unknown", () => {
  const video = (found: boolean, privacy = "public") => ({
    id: "aaaaaaaaaaa", found, title: null, channel_title: null, channel_id: null, published_at: null,
    privacy_status: found ? privacy : null, upload_status: found ? "processed" : null,
  });
  const ok = (v: ReturnType<typeof video>) => ({ ok: true as const, fetched_at: "t", videos: new Map([[v.id, v]]) });
  assertEquals(youtubeVerdict("aaaaaaaaaaa", ok(video(true))).state, "live");
  assertEquals(youtubeVerdict("aaaaaaaaaaa", ok(video(true, "private"))).state, "down");
  assertEquals(youtubeVerdict("aaaaaaaaaaa", ok(video(false))).state, "down");
  assertEquals(youtubeVerdict("aaaaaaaaaaa", { ok: false, error: "http_403" }).state, "unknown");
});
