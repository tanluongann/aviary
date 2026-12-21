export interface AuthRuntime {
  auth: {
    api: {
      signInMagicLink(input: {
        body: { email: string; callbackURL?: string; newUserCallbackURL?: string; errorCallbackURL?: string };
        headers: Headers;
      }): Promise<unknown>;
      getSession(input: { headers: Headers }): Promise<{ user: Record<string, unknown>; session: unknown } | null>;
    };
  };
  db: { close(): void };
  social: { github: boolean; google: boolean };
  baseUrl: string;
  magicLinkTtlMinutes: number;
  signInCodeTtlMinutes: number;
  migrate(): Promise<void>;
  takeMagicLink(email: string): string | undefined;
}

export function createAuth(options?: {
  baseUrl: string;
  dbPath?: string;
  secret?: string;
  magicLinkTtlMinutes?: number;
  signInCodeTtlMinutes?: number;
  sendSignInCode?: (input: { email: string; otp: string; minutes: number }) => Promise<void>;
  github?: { clientId?: string; clientSecret?: string };
  google?: { clientId?: string; clientSecret?: string };
  now?: () => number;
}): AuthRuntime;
