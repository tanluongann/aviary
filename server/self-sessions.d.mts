import type { StoredNote, StoredNoteSummary } from "./notes-store.mjs";

export interface SelfPrincipal {
  id: string;
  displayName?: string;
  avatar?: string;
}

export function selfParty(principal: SelfPrincipal): {
  kind: "human";
  id: string;
  name: string;
  avatar?: { image: string };
};
export function selfSession(note: StoredNote, principal: SelfPrincipal): Record<string, unknown>;
export function selfSessionSummary(summary: StoredNoteSummary, principal: SelfPrincipal): Record<string, unknown>;
