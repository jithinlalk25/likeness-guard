// Session tokens for the dashboard: base64url({exp}) + "." + base64url(HMAC-SHA256).
// No user table: there is one hard-coded user (APP_USER / APP_PASSWORD secrets).
import { json } from "./http.ts";

export const SESSION_DAYS = 7;

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

function unb64url(s: string): Uint8Array<ArrayBuffer> | null {
  try {
    const bin = atob(s.replaceAll("-", "+").replaceAll("_", "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function hmacKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  return crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

function sessionSecret(): string {
  const s = Deno.env.get("SESSION_SECRET");
  if (!s) throw new Error("SESSION_SECRET is not set");
  return s;
}

export async function createSessionToken(
  now = Date.now(),
  secret = sessionSecret(),
): Promise<{ token: string; expires_at: string }> {
  const exp = Math.floor(now / 1000) + SESSION_DAYS * 86400;
  const payload = b64url(enc.encode(JSON.stringify({ exp })));
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), enc.encode(payload));
  return { token: `${payload}.${b64url(new Uint8Array(sig))}`, expires_at: new Date(exp * 1000).toISOString() };
}

/** True when the signature is valid (constant-time, via WebCrypto) and the token has not expired. */
export async function verifySessionToken(token: string, now = Date.now(), secret = sessionSecret()): Promise<boolean> {
  const [payload, sig, extra] = token.split(".");
  if (!payload || !sig || extra !== undefined) return false;
  const sigBytes = unb64url(sig);
  if (!sigBytes) return false;
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret, "verify"), sigBytes, enc.encode(payload));
  if (!ok) return false;
  try {
    const { exp } = JSON.parse(new TextDecoder().decode(unb64url(payload)!));
    return typeof exp === "number" && exp * 1000 > now;
  } catch {
    return false;
  }
}

/** Returns a 401 response unless the request carries a valid `Authorization: Bearer <token>`. */
export async function requireSession(req: Request): Promise<Response | null> {
  const m = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "");
  if (m && (await verifySessionToken(m[1]))) return null;
  return json({ error: "unauthorized" }, 401);
}

// ---------------------------------------------------------------- signed "Open link" redirects
// The dashboard only ever sees redacted URLs, so "Open link" goes through a short-lived
// signed redirect: sig = HMAC-SHA256(goKey, "go:" + itemId + ":" + exp), where goKey is
// derived from SESSION_SECRET (never the raw secret itself).

export const GO_LINK_SECONDS = 60;

async function goKey(secret: string, usage: "sign" | "verify"): Promise<CryptoKey> {
  const derived = await crypto.subtle.sign("HMAC", await hmacKey(secret, "sign"), enc.encode("lg-go-v1"));
  return crypto.subtle.importKey("raw", derived, { name: "HMAC", hash: "SHA-256" }, false, [usage]);
}

export async function signGoLink(
  itemId: string,
  now = Date.now(),
  secret = sessionSecret(),
): Promise<{ i: string; e: number; s: string }> {
  const e = Math.floor(now / 1000) + GO_LINK_SECONDS;
  const sig = await crypto.subtle.sign("HMAC", await goKey(secret, "sign"), enc.encode(`go:${itemId}:${e}`));
  return { i: itemId, e, s: b64url(new Uint8Array(sig)) };
}

/** True when the signature matches (constant-time, via WebCrypto) and the link has not expired. */
export async function verifyGoLink(
  i: string | undefined,
  e: string | undefined,
  s: string | undefined,
  now = Date.now(),
  secret = sessionSecret(),
): Promise<boolean> {
  if (!i || !e || !s || !/^\d{1,12}$/.test(e)) return false;
  if (Number(e) * 1000 <= now) return false;
  const sig = unb64url(s);
  if (!sig) return false;
  return crypto.subtle.verify("HMAC", await goKey(secret, "verify"), sig, enc.encode(`go:${i}:${e}`));
}
