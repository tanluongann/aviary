// Types for the appearance handling, so the frontend's tsc can import it in tests.

export interface AgentTheme {
  hue?: number;
  avatar?: { hue?: number; initials?: string; image?: string; version?: string };
}

export function imageType(name: string): string | undefined;
export function extOfType(mime: string | undefined | null): string | undefined;
export function normaliseTheme(value: unknown): AgentTheme | undefined;
export function publicTheme(
  agentId: string,
  hue: number,
  value: unknown,
): { hue: number; avatar?: { hue?: number; initials?: string; image?: string } };
export function avatarUrl(agentId: string): string;
export function isImageName(name: unknown): boolean;
