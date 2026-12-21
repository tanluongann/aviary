// Types for the runtime channel: one outbound WSS per plugin, one loopback adapter per connected
// runtime. The adapter is what the connectors resolve their port through.

import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

export const CHANNEL_PATH: string;
export function legacyEnabled(): boolean;
export function channelPortFor(agentId: string): number | undefined;
export function runtimeConnected(agentId: string): boolean;

export interface RuntimeChannel {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  portFor(agentId: string): number | undefined;
  connected(agentId: string): boolean;
  /** Close a live runtime's socket (agent disabled/removed); false when it was not connected. */
  disconnect(agentId: string, reason?: string): boolean;
  subscribe(agentId: string, write: (event: string, data: unknown) => void): () => void;
  /** Bridge-owned observer for every runtime's events; returns an unsubscribe. */
  subscribeAll(write: (agentId: string, event: string, data: unknown) => void): () => void;
  entry(agentId: string): { runtime: string; port: number | undefined; pending: number } | undefined;
  close(): void;
}

export function createRuntimeChannel(options?: {
  knownAgent?: (agentId: string) => boolean;
  log?: Pick<Console, "info" | "warn">;
  tokenPath?: string;
  /** Lease/ping interval; tests shorten it, the bridge uses 15 s. */
  heartbeatMs?: number;
}): RuntimeChannel;
