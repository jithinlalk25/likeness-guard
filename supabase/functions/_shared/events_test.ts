import { assertEquals } from "jsr:@std/assert@1.0.13";
import { eventData } from "./events.ts";

Deno.test("eventData marks local test runs only", () => {
  assertEquals(eventData({ n: 1 }, false), { n: 1 });
  assertEquals(eventData(null, false), null);
  assertEquals(eventData(undefined, false), null);
  assertEquals(eventData({ n: 1 }, true), { n: 1, test: true });
  assertEquals(eventData(null, true), { test: true });
});
