"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { api, ApiError, getToken, subscribeToken } from "./api";

/** Refresh rhythm for live data (overview, activity feed). */
export const POLL_MS = 15_000;

/** The current session token; null on the server and when signed out. */
export function useToken(): string | null | undefined {
  // undefined during prerender/hydration, so the shell can tell "not checked yet" from "signed out".
  return useSyncExternalStore(subscribeToken, getToken, () => undefined);
}

/** Runs `fn` now and then every `ms` while the tab is visible; also when the tab becomes visible again. */
export function useVisibleInterval(fn: () => void, ms: number | null) {
  useEffect(() => {
    if (!ms) return;
    const tick = () => {
      if (document.visibilityState === "visible") fn();
    };
    const id = window.setInterval(tick, ms);
    document.addEventListener("visibilitychange", tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", tick);
    };
  }, [fn, ms]);
}

export interface ApiState<T> {
  data: T | undefined;
  error: ApiError | undefined;
  loading: boolean;
  reload: () => void;
  /** Replace the data with a fresh copy (e.g. a POST that returns the same shape). */
  replace: (data: T) => void;
}

/** GET `/api<path>`; `path = null` skips the call. With `poll`, refreshes while the tab is visible. */
export function useApi<T>(path: string | null, opts: { poll?: number } = {}): ApiState<T> {
  const [state, setState] = useState<{ data?: T; error?: ApiError; path?: string | null }>({});
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!path) return;
    let alive = true;
    api<T>(path).then(
      (data) => alive && setState({ data, path }),
      (error: unknown) =>
        alive &&
        setState((s) => ({
          data: s.path === path ? s.data : undefined,
          path,
          error: error instanceof ApiError ? error : new ApiError(0, "unknown", String(error)),
        })),
    );
    return () => {
      alive = false;
    };
  }, [path, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  const replace = useCallback((data: T) => setState({ data, path }), [path]);
  useVisibleInterval(reload, opts.poll ?? null);

  const current = state.path === path;
  return {
    data: current ? state.data : undefined,
    error: current ? state.error : undefined,
    loading: !!path && !current,
    reload,
    replace,
  };
}

/** Current time, re-rendering every `ms` (for countdowns and "3 min ago"). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(id);
  }, [ms]);
  return now;
}
