export const ONBOARDING_CONTRACT: number;
export function onboardingGuide(publicUrl: string): Record<string, unknown>;
export function readPluginBundle(pluginDir: string): {
  package: string;
  version: string;
  files: Record<string, string>;
};
export function onboardingPageHtml(publicUrl: string): string;
