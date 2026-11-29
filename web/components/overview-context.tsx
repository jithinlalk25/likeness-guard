"use client";

import { createContext, useContext } from "react";
import { POLL_MS, useApi, type ApiState } from "@/lib/hooks";
import type { Overview } from "@/lib/types";

const OverviewContext = createContext<ApiState<Overview> | null>(null);

/** One shared poll of `/api/overview` for the status line, the nav badge and the Overview page. */
export function OverviewProvider({ enabled, children }: { enabled: boolean; children: React.ReactNode }) {
  const state = useApi<Overview>(enabled ? "/overview" : null, { poll: POLL_MS });
  return <OverviewContext.Provider value={state}>{children}</OverviewContext.Provider>;
}

export function useOverview(): ApiState<Overview> {
  const ctx = useContext(OverviewContext);
  if (!ctx) throw new Error("useOverview must be used inside OverviewProvider");
  return ctx;
}
