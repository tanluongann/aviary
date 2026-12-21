export const MESSAGE_PAGE: number;
export function pageByMessages<T extends { id?: string; role?: string }>(
  items: T[],
  limit?: number,
): { items: T[]; trimmed: boolean; cursor?: string };
