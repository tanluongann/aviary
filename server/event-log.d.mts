export interface StoredEvent {
  seq: number;
  id: string;
  type: string;
  agent: string;
  sessionId?: string;
  at: string;
  data: Record<string, unknown>;
}

export interface EventLog {
  append(input: {
    type: string;
    agent: string;
    data?: Record<string, unknown>;
    sessionId?: string;
    at?: string;
    id?: string;
  }): StoredEvent;
  replay(options?: { after?: number; agents?: string[] | Set<string>; limit?: number }): {
    events: StoredEvent[];
    oldest: number;
    latest: number;
    reset: boolean;
  };
  stats(): { oldest: number; latest: number };
  subscribe(listener: (event: StoredEvent) => void): () => void;
  close(): void;
}

export function createEventLog(options?: { path?: string; retention?: number }): EventLog;
