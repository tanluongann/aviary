// Types for the aerie connector, so the bridge's tests can inject the platform edge. The module itself
// is plain JS: the bridge runs on node with no build step. There is no SQL path: the plugin is the only
// reader, over the runtime channel's adapter.

export interface AerieAgent {
  id: string;
  plugin: number;
}

export interface AerieResult {
  status: number;
  ok: boolean;
  body: unknown;
}

export interface AerieConnector {
  agent: AerieAgent;
  describe(timeoutMs?: number): Promise<unknown>;
  listSessions(): Promise<Array<Record<string, unknown>>>;
  readArtifacts(id: string): Promise<unknown[] | undefined>;
  readArtifact(id: string, artifactId: string): Promise<unknown>;
  readSession(id: string, options?: { artifacts?: boolean; before?: string }): Promise<
    | {
        items: Array<Record<string, unknown>>;
        title?: string;
        approvals?: unknown[];
        artifacts?: unknown[];
        progress?: unknown[];
        hasMore?: boolean;
        cursor?: string;
        model?: unknown;
        closed?: boolean;
        tags?: string[];
        lastError?: import("../src/types").SessionError;
      }
    | undefined
  >;
  reachable(): Promise<boolean>;
  sendMessage(
    id: string,
    text: string,
    mode?: "turn" | "steer",
    options?: { files?: unknown[] },
  ): Promise<AerieResult>;
  interruptSession(id: string): Promise<AerieResult>;
  decideApproval(id: string, verdict: string): Promise<AerieResult>;
  setClosed(id: string, closed: boolean): Promise<AerieResult>;
}

export function connector(agent: AerieAgent, deps?: { fetchImpl?: typeof fetch }): AerieConnector;
