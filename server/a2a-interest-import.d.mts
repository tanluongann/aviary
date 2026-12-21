export interface LegacyTradingMatrix {
  internal: string[];
  external: string[];
  generalCategories: string[];
  trades: Record<string, Record<string, string[]>>;
}

export function parseLegacyTradingMatrix(text: string): LegacyTradingMatrix;
export function interestsFromLegacy(matrix: LegacyTradingMatrix): Record<string, { wantsFrom: Record<string, string[]> }>;
export function populateLegacyInterests(policy: unknown, matrix: LegacyTradingMatrix): Record<string, unknown>;
