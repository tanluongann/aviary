export interface ZitadelUser {
  id: string;
  userName?: string;
  human?: { email?: { email?: string } };
}

export interface PasskeyLink {
  link: string;
  expiresIn: string;
  userId: string;
}

export interface ZitadelClient {
  findUserByEmail(email: string): Promise<ZitadelUser | undefined>;
  createPasskeyLink(email: string): Promise<PasskeyLink>;
  baseUrl: string;
}

export function createZitadel(options: {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}): ZitadelClient;

export function zitadelFromEnv(env?: Record<string, string | undefined>): ZitadelClient | undefined;
