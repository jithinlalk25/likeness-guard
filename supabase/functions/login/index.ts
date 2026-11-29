// POST /login {username, password} -> {token, expires_at}. One hard-coded user.
import { createSessionToken } from "../_shared/auth.ts";
import { corsHeaders, json, timingSafeEqual } from "../_shared/http.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "method_not_allowed" }, 405);

  const body = await req.json().catch(() => null);
  const username = typeof body?.username === "string" ? body.username : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const user = Deno.env.get("APP_USER");
  const pass = Deno.env.get("APP_PASSWORD");
  if (!user || !pass) return json({ error: "not_configured" }, 500);

  // Evaluate both comparisons so timing does not reveal which one failed.
  const userOk = timingSafeEqual(username, user);
  const passOk = timingSafeEqual(password, pass);
  if (!(userOk && passOk)) return json({ error: "invalid_credentials" }, 401);

  return json(await createSessionToken());
});
