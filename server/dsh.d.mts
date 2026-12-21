// Types for the pure DSH projection and the plugin probe. The module itself is plain JS on purpose:
// the server runs on node with no build step and no dependencies. The store reader lives in the
// harness plugin now.

export function messageText(content: unknown): string;
/** an id echoed as a title is not a title */
export function titleOf(title: unknown, id: string): string;
/** the host's injected context (instructions, runtime snapshot, skill catalog, time) is not the human's words */
export function isHumanMessage(data: unknown): boolean;
export function toolSummary(name?: string, rawArgs?: unknown): string;
export interface Projected {
  items: import("../src/types").SessionItem[];
  title?: string;
  /** the last turn ended in an error, when this is the live page */
  lastError?: import("../src/types").SessionError;
  /** older lines exist behind this page: ask again with `cursor` */
  hasMore?: boolean;
  /** the oldest line in this page; `before` is its seq */
  cursor?: string;
}
export function projectLastError(events: { type: string; time?: number; data?: any }[]): import("../src/types").SessionError | undefined;
export function projectItems(events: { type: string; seq?: number; time?: number; data?: any }[], options?: { before?: number }): Projected;
export function isSafeId(id: unknown): boolean;

/** the runtime channel's adapter for an agent, probed through `/describe` */
export function pluginFor(
  agentId: string,
  timeoutMs?: number,
  fresh?: boolean,
): Promise<(Record<string, any> & { port: number }) | undefined>;
/** what an instance's plugin can name, complete since the plugin owns the persisted index */
export function liveRows(agentId: string, timeoutMs?: number): Promise<any[]>;
/** the plugin's rows, merged with the list's own freshness */
export function mergeLiveRows(indexed: object[], live: unknown, asOf?: string): any[];
