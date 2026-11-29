import { assert, assertEquals } from "jsr:@std/assert@1.0.13";
import {
  createSessionToken, GO_LINK_SECONDS, SESSION_DAYS, signGoLink, verifyGoLink, verifySessionToken,
} from "./auth.ts";
import { timingSafeEqual } from "./http.ts";

const SECRET = "test-secret-not-real";
const NOW = Date.UTC(2026, 10, 23, 12);

Deno.test("token round-trips and expires after 7 days", async () => {
  const { token, expires_at } = await createSessionToken(NOW, SECRET);
  assertEquals(new Date(expires_at).getTime(), NOW + SESSION_DAYS * 86400_000);
  assert(await verifySessionToken(token, NOW, SECRET));
  assert(await verifySessionToken(token, NOW + 6 * 86400_000, SECRET));
  assert(!(await verifySessionToken(token, NOW + 7 * 86400_000 + 1000, SECRET)));
});

Deno.test("rejects tampered, foreign and malformed tokens", async () => {
  const { token } = await createSessionToken(NOW, SECRET);
  const [payload, sig] = token.split(".");
  const later = btoa(JSON.stringify({ exp: 9999999999 })).replace(/=+$/, "");
  assert(!(await verifySessionToken(`${later}.${sig}`, NOW, SECRET)));
  assert(!(await verifySessionToken(`${payload}.${sig.slice(0, -2)}xx`, NOW, SECRET)));
  assert(!(await verifySessionToken(token, NOW, "another-secret")));
  for (const bad of ["", "abc", "a.b.c", `${payload}.`, `.${sig}`, `${payload}.***`]) {
    assert(!(await verifySessionToken(bad, NOW, SECRET)), bad);
  }
});

Deno.test("timingSafeEqual", () => {
  assert(timingSafeEqual("abc", "abc"));
  assert(!timingSafeEqual("abc", "abd"));
  assert(!timingSafeEqual("abc", "abcd"));
  assert(!timingSafeEqual("", "a"));
  assert(timingSafeEqual("", ""));
});

Deno.test("go links: sign, verify, expiry, tamper, wrong item", async () => {
  const ITEM = "0b0e7c8e-1d2a-4c3b-9f00-000000000001";
  const { i, e, s } = await signGoLink(ITEM, NOW, SECRET);
  assertEquals(e, Math.floor(NOW / 1000) + GO_LINK_SECONDS);
  assert(await verifyGoLink(i, String(e), s, NOW, SECRET));
  assert(await verifyGoLink(i, String(e), s, NOW + 59_000, SECRET));
  assert(!(await verifyGoLink(i, String(e), s, NOW + 60_000, SECRET)), "expired");
  assert(!(await verifyGoLink(i, String(e + 3600), s, NOW, SECRET)), "extended expiry");
  assert(!(await verifyGoLink("0b0e7c8e-1d2a-4c3b-9f00-000000000002", String(e), s, NOW, SECRET)), "other item");
  assert(!(await verifyGoLink(i, String(e), s.slice(0, -2) + (s.endsWith("AA") ? "BB" : "AA"), NOW, SECRET)), "tampered");
  assert(!(await verifyGoLink(i, String(e), s, NOW, "another-secret")), "other secret");
  for (const [a, b, c] of [[i, "", s], [i, "12x", s], [undefined, String(e), s], [i, String(e), ""], [i, String(e), "***"]]) {
    assert(!(await verifyGoLink(a, b, c, NOW, SECRET)));
  }
});

Deno.test("go link signatures are not session tokens", async () => {
  // The derived key differs from the session key, so a go signature can't be replayed as a session.
  const { s } = await signGoLink("x", NOW, SECRET);
  const { token } = await createSessionToken(NOW, SECRET);
  assert(s !== token.split(".")[1]);
  assert(!(await verifySessionToken(`${btoa(JSON.stringify({ exp: 9999999999 }))}.${s}`, NOW, SECRET)));
});
