export interface SessionTitleEntry {
  /** the human's title, or "" for a cleared override (a tombstone carrying `at`) */
  title: string;
  /** ISO time of the rename, so an incremental session poll can see the row move */
  at: string;
}

export const SESSION_TITLE_MAX: number;
export function readSessionTitles(agentId: string): Record<string, SessionTitleEntry>;
export function sessionTitleOf(agentId: string, sessionId: string): string | undefined;
export function setSessionTitle(
  agentId: string,
  sessionId: string,
  rawTitle: string,
  now?: number,
): SessionTitleEntry;
