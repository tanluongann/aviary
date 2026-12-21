export interface IdTokenClaims {
  iss: string;
  sub: string;
  aud: string | string[];
  exp: number;
  iat?: number;
  nonce?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
  picture?: string;
  auth_time?: number;
  [key: string]: unknown;
}

export interface Jwks {
  keys: Array<Record<string, unknown>>;
}

export function safeReturnTo(value: string | null | undefined): string;
export function parseCookies(header?: string): Record<string, string>;
export function serializeCookie(
  name: string,
  value: string,
  options?: {
    maxAge?: number;
    secure?: boolean;
    httpOnly?: boolean;
    sameSite?: string;
    path?: string;
  },
): string;

export function verifyIdToken(input: {
  idToken: string;
  jwks: Jwks;
  issuer: string;
  clientId: string;
  nonce?: string;
  now?: number;
  skewSeconds?: number;
}): IdTokenClaims;

export interface OidcClient {
  begin(input?: { returnTo?: string }): Promise<{ url: string; state: string }>;
  complete(input: { code: string; state: string }): Promise<{ claims: IdTokenClaims; returnTo: string }>;
  discover(): Promise<Record<string, unknown>>;
  fetchJwks(force?: boolean): Promise<Jwks>;
  logoutUrl(): Promise<string | undefined>;
  redirectUri: string;
  issuer: string;
  baseUrl: string;
}

export function createOidc(options: {
  issuer: string;
  clientId: string;
  clientSecret: string;
  publicUrl: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  stateTtlMs?: number;
  jwksTtlMs?: number;
}): OidcClient;
