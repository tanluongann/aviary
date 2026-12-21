export const DEFAULT_SIGNIN_TTL_MINUTES: number;
export const MIN_SIGNIN_TTL_MINUTES: number;
export const MAX_SIGNIN_TTL_MINUTES: number;
export const DEFAULT_SIGNIN_CODE_TTL_MINUTES: number;
export const MAX_SIGNIN_CODE_TTL_MINUTES: number;

export function minutesSetting(
  raw: unknown,
  fallback?: number,
  min?: number,
  max?: number,
): number;
export function signInTtlMinutes(env?: Record<string, string | undefined>): number;
export function signInCodeTtlMinutes(env?: Record<string, string | undefined>): number;
export function formatExpiry(minutes: number): string;
export function signInEmail(input: { link: string; minutes?: number }): {
  subject: string;
  text: string;
  html: string;
};
export function signInCodeEmail(input: { code: string; minutes?: number }): {
  subject: string;
  text: string;
  html: string;
};

export interface Mailer {
  enabled: boolean;
  from: string;
  region: string;
  reason?: string;
  sendSignIn(input: { to: string; link: string; minutes?: number }): Promise<{
    messageId?: string;
    to: string;
    subject: string;
  }>;
  sendSignInCode(input: { to: string; code: string; minutes?: number }): Promise<{
    messageId?: string;
    to: string;
    subject: string;
  }>;
}

export function createMailer(options?: {
  env?: Record<string, string | undefined>;
  client?: { send(command: unknown): Promise<{ MessageId?: string }> };
  backend?: string;
  from?: string;
  region?: string;
  endpoint?: string;
}): Mailer;
