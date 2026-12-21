export interface A2AMessagePart {
  type: "text" | "data" | "file";
  text?: string;
  data?: unknown;
  objectId?: string;
  name?: string;
  mime?: string;
  size?: number;
  sha256?: string;
  /** Set by the hub when it hands the message to someone entitled to read it. */
  url?: string;
  expiresAt?: string;
  /** Set by the reader's own plugin: where it fetched the file for its agent. */
  path?: string;
  note?: string;
  unavailable?: boolean;
}

export interface A2AMessage {
  seq: number;
  id: string;
  threadId: string;
  requestId?: string;
  sender: { kind: string; id: string };
  kind: string;
  parts: A2AMessagePart[];
  metadata: Record<string, unknown>;
  trust: string;
  clientId?: string;
  createdAt: string;
  receivedAt: string;
}

export interface A2ARequest {
  id: string;
  threadId: string;
  requester: { kind: string; id: string };
  target: { kind: string; id: string };
  intent: string;
  topics: string[];
  state: string;
  stateSource: string;
  stateAt: string;
  progress?: Record<string, unknown> | null;
  provenance?: string;
  resultMessageId?: string;
  error?: string;
  reason?: string;
  deadline?: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  /** For a line to a person: the chat it was said in, as the sender's plugin named it. */
  sessionId?: string;
}

export interface A2AThread {
  id: string;
  title?: string;
  createdBy: { kind: string; id: string };
  createdAt: string;
  updatedAt: string;
  metadata: Record<string, unknown>;
  participants?: Array<{ kind: string; id: string; role: string; joinedAt: string }>;
}

export interface A2ASubmitResult {
  thread?: A2AThread;
  message?: A2AMessage;
  request?: A2ARequest;
  duplicate: boolean;
  httpStatus?: number;
}

export interface A2AViewer {
  kind: string;
  id: string;
  admin?: boolean;
  canReadAgent?: (agentId: string) => boolean;
}

export interface A2ARequestDetail {
  request: A2ARequest;
  thread: A2AThread;
  participants: Array<{ kind: string; id: string; role: string; joinedAt: string }>;
  messages: A2AMessage[];
}

export interface A2AThreadDetail {
  thread: A2AThread;
  participants: Array<{ kind: string; id: string; role: string; joinedAt: string }>;
  messages: A2AMessage[];
  requests: A2ARequest[];
}

export interface A2A {
  contract: number;
  db: unknown;
  submit(body: Record<string, unknown>, options: { sender: { kind: string; id: string; name?: string } }): A2ASubmitResult;
  drain(): Promise<{ delivered: number; failed: number; retried: number }>;
  expire(): number;
  pluginState(input: {
    agentId: string;
    requestId: string;
    state: "started" | "progress" | "completed" | "failed" | "cancelled";
    progress?: unknown;
    result?: unknown;
    error?: unknown;
    reason?: unknown;
    provenance?: string;
    parts?: unknown[];
  }): { request: A2ARequest; message?: A2AMessage; duplicate?: boolean };
  /**
   * A human participant posts into a thread: one submit like any other, addressed to the thread's
   * agent or to `to`. A line an agent sent them is not answered here.
   */
  humanMessage(input: {
    threadId: string;
    by: { kind: string; id: string; name?: string };
    body: Record<string, unknown>;
  }): A2ASubmitResult;
  /** End a request without an answer: `by` is its requester or its target, nobody else. */
  cancel(input: { id: string; by: { kind: string; id: string; name?: string }; reason?: string }): {
    request: A2ARequest;
    duplicate?: boolean;
  };
  listThreads(input: { viewer: A2AViewer; limit?: number }): {
    threads: Array<A2AThread & { latestRequest?: A2ARequest; messageCount: number; lastSeq: number | null }>;
  };
  getThread(input: { id: string; viewer: A2AViewer }): A2AThreadDetail;
  getRequest(input: { id: string; viewer: A2AViewer }): A2ARequestDetail;
  stats(): {
    threads: number;
    requests: Record<string, number>;
    deliveries: Record<string, number>;
  };
  close(): void;
}

export const A2A_CONTRACT: number;
export const REQUEST_STATES: string[];
export const TERMINAL_STATES: Set<string>;
export const NO_ANSWER_TEXT: string;
export function normalizePrincipal(value: unknown, field?: string): { kind: string; id: string; name?: string };
export function normalizeParts(body?: Record<string, unknown>): A2AMessagePart[];
export function createA2A(options?: Record<string, unknown>): A2A;
