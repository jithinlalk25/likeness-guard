// Who's who: every agent that writes to the activity log, with an icon, its kind and a one-line role.

import {
  BrainCircuit, ClipboardList, Cog, Eye, Filter, Layers, ListChecks, Radar, Scale, ScanFace, Signpost,
  Telescope, User, Wrench, type LucideIcon,
} from "lucide-react";
import type { Agent } from "./types";

/** code = plain deterministic code · ml = code calling the image worker · ai = a Claude call. */
export type AgentKind = "code" | "ml" | "ai" | "person" | "system";

export interface AgentInfo {
  name: string;
  icon: LucideIcon;
  kind: AgentKind;
  /** Short tag shown next to the name, e.g. "AI · Haiku". */
  tag: string;
  role: string;
}

export const AGENTS: Record<Agent, AgentInfo> = {
  setup: { name: "Setup", icon: Wrench, kind: "system", tag: "Script", role: "One-off: loads reference faces, the allowlist, domain classes and search queries." },
  scout: { name: "Scout", icon: Radar, kind: "code", tag: "Code", role: "Searches Google (web, images and videos), Google Lens and YouTube on a schedule and records new results." },
  sifter: { name: "Sifter", icon: Filter, kind: "code", tag: "Code", role: "Drops repeats and allowlisted accounts, reads the page text and checks it for Subject A's name." },
  verifier: { name: "Verifier", icon: ScanFace, kind: "ml", tag: "Code + ML", role: "Face match, image fingerprint (PDQ) and a safety label, computed in memory; images are never stored." },
  analyst: { name: "Analyst", icon: BrainCircuit, kind: "ai", tag: "AI · Haiku", role: "Reads the page text and scores (never the image) and writes a verdict with reasons. Its verdict is one input to the rules." },
  gatekeeper: { name: "Gatekeeper", icon: Signpost, kind: "code", tag: "Code", role: "Fixed rules in code decide automatic, review, ignore or minor stop. Only code can make an item automatic." },
  clusterer: { name: "Clusterer", icon: Layers, kind: "code", tag: "Code", role: "Groups copies of the same image (PDQ match) or the same account into one case." },
  investigator: { name: "Investigator", icon: Telescope, kind: "ai", tag: "AI agent · Sonnet", role: "On request, researches a held item with read-only tools and recommends a decision. It changes nothing; its recommendation is recorded with the resolution." },
  clerk: { name: "Clerk", icon: ClipboardList, kind: "code", tag: "Code", role: "Builds the evidence pack: headers, page text, domain records and hashes." },
  counsel: { name: "Counsel", icon: Scale, kind: "ai", tag: "AI · Sonnet + templates", role: "Writes the facts into fixed legal templates (routes are chosen by code)." },
  checker: { name: "Checker", icon: ListChecks, kind: "code", tag: "Code", role: "Every link, email, date, hash and platform name in a notice must match the evidence, or it goes to review." },
  watcher: { name: "Watcher", icon: Eye, kind: "code", tag: "Code", role: "Re-checks the links of staged and removed cases every 6 hours and records whether they are still up." },
  human: { name: "Exception queue", icon: User, kind: "person", tag: "Resolution", role: "Resolves held items in the exception queue. Nothing is ever sent." },
  system: { name: "System", icon: Cog, kind: "system", tag: "System", role: "Engine housekeeping: pauses, budgets and errors." },
};

/** The pipeline in order, for the "how it works" strip. */
export const PIPELINE: Agent[] = [
  "scout", "sifter", "verifier", "analyst", "gatekeeper", "clusterer", "clerk", "counsel", "checker", "watcher",
];

export const KIND_CLASS: Record<AgentKind, string> = {
  code: "text-muted-foreground bg-muted",
  ml: "text-ml bg-ml/10",
  ai: "text-ai bg-ai/10",
  person: "text-warning bg-warning/10",
  system: "text-muted-foreground bg-muted",
};

export function agentInfo(agent: string): AgentInfo {
  return AGENTS[agent as Agent] ?? { name: agent, icon: Cog, kind: "system", tag: "", role: "" };
}
