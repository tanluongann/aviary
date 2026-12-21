export function parseAgentsMarkdown(text: string): { role: string };
export function parseAerieAgentYaml(text: string): { description: string; skills: string[] };
export function collectRoster(input: {
  dshRoot?: string;
  aerieRoot?: string;
  overrides?: Record<string, Record<string, unknown>>;
}): { version: 1; agents: Record<string, Record<string, unknown>> };
