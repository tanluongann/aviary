export type ReadPath = "plugin" | "file" | "down";

export interface HealthAgent {
  id: string;
  name: string;
  kind: string;
  read: ReadPath;
  write: boolean;
  implementation?: "plugin" | "file";
  plugin: { ok: boolean; uptimeMs?: number };
}

export interface HealthBody {
  ok: boolean;
  asOf: string;
  uptimeMs?: number;
  agents: HealthAgent[];
}

export function healthSummary(
  agents: HealthAgent[],
  options?: { now?: string; uptimeMs?: number },
): { status: number; body: HealthBody };
