// Types for the fleet roster loader, so the frontend's tsc can import it in tests.

export interface DshAgent {
  id: string;
  name: string;
  hue?: number;
  host?: string;
  rpc: number;
  plugin: number;
  /** set by the control-plane overlay; not part of the file roster */
  enrolled?: boolean;
}

export interface OtherAgent {
  id: string;
  name: string;
  hue?: number;
  /** the connector the bridge builds for this runtime; aerie is the only one implemented */
  kind: "aerie";
  runtimeId: string;
  host: string;
  instance: string;
  endpoint: string;
  implementation?: "plugin" | "cli" | "file";
}

export interface Fleet {
  dsh: DshAgent[];
  other: OtherAgent[];
}

export const DEFAULT_FLEET: string;
export function parseFleet(raw: unknown, source?: string): Fleet;
export function loadFleet(path?: string): Fleet;
/** the roster, re-read when the file changes */
export function fleet(path?: string): Fleet;
/** merge control-plane enrolled runtimes over the file roster; `[]` restores the file-only view */
export function setFleetOverlay(provider: () => DshAgent[] | undefined | void): void;
