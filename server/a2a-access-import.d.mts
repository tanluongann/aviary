export function legacyTopics(matrix: { generalCategories?: string[]; trades?: Record<string, Record<string, string[]>> }): string[];
export function fleetAgentIds(fleet: unknown): string[];
export function populateFullMeshAccess(
  policy: unknown,
  agentIds: string[],
  options?: {
    owner?: string;
    enabled?: boolean;
    basis?: string;
  },
): Record<string, unknown>;
