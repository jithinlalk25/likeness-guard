import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import { contactFor, ROUTES, routesFor } from "./routes.ts";

const variants = (c: Parameters<typeof routesFor>[0], p: string | null) => routesFor(c, p).map((r) => r.variant).sort();

Deno.test("clocks match the legal windows", () => {
  const by = (v: string) => ROUTES.find((r) => r.variant === v)!;
  assertEquals(by("ncii").due_hours, 2);
  assertEquals(by("grievance").due_hours, 168);
  assertEquals(by("take_it_down").due_hours, 48);
  assert(ROUTES.filter((r) => r.route === "platform_form").every((r) => r.due_hours === null));
});

Deno.test("routesFor by category and platform", () => {
  assertEquals(variants("impersonation", "instagram"), ["grievance", "instagram_impersonation"]);
  assertEquals(variants("scam_ad", "youtube"), ["google_legal", "grievance", "youtube_privacy"]);
  assertEquals(variants("ncii", "x"), ["google_ncii", "ncii", "take_it_down"]);
  assertEquals(variants("morph", null), ["google_ncii", "ncii"]); // unknown website: no TAKE IT DOWN
  assertEquals(variants("synthetic_ncii", "facebook"), ["google_ncii", "ncii", "take_it_down"]);
  for (const c of ["news", "fan_or_parody", "unrelated", "unknown"] as const) assertEquals(routesFor(c, "instagram"), []);
  assertEquals(routesFor(null, "instagram"), []);
});

Deno.test("contactFor falls back to the default contact", () => {
  const g = ROUTES.find((r) => r.variant === "grievance")!;
  assert(contactFor(g, "instagram")?.url?.startsWith("https://"));
  assertEquals(contactFor(g, "some-site")?.use_rdap_abuse, true);
});
