// Types for the runtime token store: the channel and the admin CLI share it, and tests mint into a
// temporary path rather than the deployment's file.

export interface RuntimeTokenRecord {
  agent: string;
  runtime: string;
  hash: string;
  createdAt: string;
  revokedAt: string | null;
}

/** A deployment token account: no runtime, named by its token hash; its trust is console-managed. */
export interface ServiceAccountRecord {
  agent: string;
  runtime: "service";
  hash: string;
  serviceAccount: true;
}

export function tokensPath(): string;
export function hashToken(token: string): string;
export function issueToken(options: {
  agent: string;
  runtime: string;
  path?: string;
  now?: Date;
}): { token: string; record: RuntimeTokenRecord };
export function verifyToken(token: string | undefined, path?: string): RuntimeTokenRecord | undefined;
export function readServiceAccounts(raw?: string | undefined): ServiceAccountRecord[];
export function authenticateToken(
  token: string | undefined,
  options?: { path?: string; serviceAccounts?: ServiceAccountRecord[] },
): RuntimeTokenRecord | ServiceAccountRecord | undefined;
export function revokeTokens(agent: string, path?: string, now?: Date): number;
export function listTokens(path?: string): Array<Omit<RuntimeTokenRecord, "hash">>;
