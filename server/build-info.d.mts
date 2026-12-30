export function buildInfo(options?: {
  env?: Record<string, string | undefined>;
  file?: string;
}): { ref?: string; builtAt?: string; version?: string };
