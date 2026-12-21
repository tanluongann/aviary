export interface AgentProfile {
  id: string;
  role: string;
  introduction: string;
  skills: string[];
  expertise: string[];
  updatedAt?: string;
}

export interface RosterStore {
  storePath: string;
  snapshot(): { version: 1; agents: Record<string, AgentProfile> };
  get(id: string): AgentProfile | undefined;
  update(id: string, patch: Partial<Pick<AgentProfile, "role" | "introduction" | "skills" | "expertise">>): AgentProfile;
  remove(id: string): boolean;
  replaceAll(profiles: Record<string, Partial<AgentProfile>>): { version: 1; agents: Record<string, AgentProfile> };
}

export const DEFAULT_ROSTER_PATH: string;
export function cleanList(value: unknown, field?: string): string[] | undefined;
export function normalizeProfile(input: unknown, id: string): AgentProfile;
export function createRosterStore(options?: { storePath?: string; now?: () => number }): RosterStore;
