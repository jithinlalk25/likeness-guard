// Small fetch wrapper for the `login` and `api` Edge Functions.
// The session token lives in localStorage; any 401 clears it and the app shell sends the user to /login.

import type { LoginResponse } from "./types";

const BASE = (process.env.NEXT_PUBLIC_API_BASE ?? "").replace(/\/+$/, "");
const TOKEN_KEY = "lg.token";
const EXPIRES_KEY = "lg.token_expires_at";
const CHANGE_EVENT = "lg-token-change";

export class ApiError extends Error {
  constructor(
    public status: number, // 0 = network error / backend unreachable
    public code: string,
    message: string,
    public body: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

// ---- Token store ----

export function getToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const token = localStorage.getItem(TOKEN_KEY);
    const expires = localStorage.getItem(EXPIRES_KEY);
    if (!token) return null;
    if (expires && Date.parse(expires) <= Date.now()) return null;
    return token;
  } catch {
    return null;
  }
}

function setToken(token: string | null, expiresAt?: string) {
  try {
    if (token) {
      localStorage.setItem(TOKEN_KEY, token);
      if (expiresAt) localStorage.setItem(EXPIRES_KEY, expiresAt);
    } else {
      localStorage.removeItem(TOKEN_KEY);
      localStorage.removeItem(EXPIRES_KEY);
    }
  } catch {
    // Storage blocked: the session simply won't persist.
  }
  window.dispatchEvent(new Event(CHANGE_EVENT));
}

export function clearToken() {
  setToken(null);
}

/** For useSyncExternalStore: fires when the token changes in this tab or another. */
export function subscribeToken(onChange: () => void) {
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

// ---- Requests ----

async function request<T>(url: string, init: RequestInit): Promise<T> {
  if (!BASE) throw new ApiError(0, "no_api_base", "NEXT_PUBLIC_API_BASE is not set (see web/.env.example).");
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    throw new ApiError(0, "network", "Can't reach the backend. It may be starting up or not deployed yet.");
  }
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text ? JSON.parse(text) : {};
  } catch {
    body = {};
  }
  if (!res.ok) {
    const code = typeof body.error === "string" ? body.error : `http_${res.status}`;
    const message =
      typeof body.message === "string" ? body.message : res.status === 404 ? "Not found." : `Request failed (${res.status}).`;
    throw new ApiError(res.status, code, message, body);
  }
  return body as T;
}

export async function login(username: string, password: string): Promise<void> {
  const data = await request<LoginResponse>(`${BASE}/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  setToken(data.token, data.expires_at);
}

/** Call `{base}/api/<path>`. GET when no body is given, POST otherwise. */
export async function api<T>(path: string, body?: unknown): Promise<T> {
  const token = getToken();
  if (!token) {
    clearToken();
    throw new ApiError(401, "unauthorized", "Please sign in.");
  }
  try {
    return await request<T>(`${BASE}/api${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${token}`,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) clearToken();
    throw err;
  }
}

/** Build a query string, skipping empty values. */
export function qs(params: Record<string, string | number | null | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== null && v !== undefined && v !== "") sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : "";
}

/**
 * Open an item's page in a new tab through the signed redirect (`POST /api/link` → `GET /api/go`).
 * The dashboard never sees the real URL. The tab is opened synchronously in the click handler so popup
 * blockers allow it, detached from this page, and pointed at the redirect once the link is signed.
 */
export async function openItemLink(itemId: string): Promise<void> {
  const tab = window.open("about:blank", "_blank");
  if (!tab) throw new ApiError(0, "popup_blocked", "The browser blocked the new tab. Allow pop-ups for this site and try again.");
  tab.opener = null;
  try {
    const { url } = await api<{ url: string; expires_at: string }>("/link", { item_id: itemId });
    tab.location.href = url;
  } catch (err) {
    tab.close();
    throw err;
  }
}
