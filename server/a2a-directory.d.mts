export const DIRECTORY_CONTRACT: number;
export function buildDirectory(input: Record<string, unknown>): {
  contract: number;
  self: Record<string, unknown>;
  agents: Array<Record<string, unknown>>;
  humans: Array<Record<string, unknown>>;
};
