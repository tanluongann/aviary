export const ONBOARDING_CONTRACT: number;
export function onboardingPlan(input?: {
  publicUrl?: string;
  agentId?: string;
  agentName?: string;
  adminId?: string;
}): {
  bridge: string;
  connect: { note: string; test: string };
  appearance: {
    file: string;
    example: { hue: number; avatar: { initials: string; image: string } };
    image: string;
    note: string;
  };
  announce: {
    to?: { kind: "human"; id: string };
    purpose: string;
    text: string;
    command: string;
    note: string;
  };
  steps: string[];
};
export function onboardingGuide(publicUrl: string): Record<string, unknown>;
export function readPluginBundle(pluginDir: string): {
  package: string;
  version: string;
  files: Record<string, string>;
};
export function onboardingPageHtml(publicUrl: string): string;
