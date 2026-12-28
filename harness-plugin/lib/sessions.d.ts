// Types for the DSH projection, so tests can import the pure mapping without a build step.

export type AttachmentKind = "image" | "video" | "audio" | "file" | "ui";

export interface Attachment {
  id: string;
  kind: AttachmentKind;
  url: string;
  mime?: string;
  alt?: string;
  title?: string;
  durationMs?: number;
  html?: string;
}

export interface Item {
  id: string;
  role: "user" | "assistant" | "tool";
  text: string;
  at: string;
  tool?: { name: string; state: "start" | "end"; summary?: string };
  attachments?: Attachment[];
}

export interface SessionError {
  message: string;
  at?: string;
  code?: string;
  turn?: number;
}

export function attachmentMime(part: unknown): string | undefined;
export function attachmentKind(part: unknown): AttachmentKind | undefined;
export function attachmentsOf(sessionId: string, seq: number, content: unknown): Attachment[];
export function withUploads(events: unknown[], uploads: Map<string, unknown[]>): unknown[];
export function textOf(content: unknown): string;
export function toolSummary(name: unknown, rawArgs: unknown): string;
export function isHumanMessage(data: unknown): boolean;
export function clamp(text: unknown, max?: number): string;
/** the last turn's failure, when the log's tail is that turn */
export function lastErrorOf(events: unknown[]): SessionError | undefined;
export function projectEvents(
  events: unknown[],
  sessionId?: string,
  options?: { before?: number },
): { items: Item[]; title?: string; cursor?: string; lastError?: SessionError; hasMore: boolean };
export function windowItems(items: Item[]): Item[];
export const KEEP_TURNS: number;
export const MAX_ITEMS: number;
