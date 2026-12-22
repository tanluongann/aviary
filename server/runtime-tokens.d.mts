// Types for the runtime token store: the channel and the admin CLI share it, and tests mint into a
// temporary path rather than the deployment's file.

export interface RuntimeTokenRecord {
  agent: string;
  runtime: string;
  hash: string;
  createdAt: string;
  revokedAt: string | null;
}

/** A deployment admin token: an agent principal with the admin role and no runtime. */
export interface DeploymentAdminRecord {
  agent: string;
  runtime: "admin";
  hash: string;
  admin: true;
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
export function readDeploymentAdmins(raw?: string | undefined): DeploymentAdminRecord[];
export function authenticateToken(
  token: string | undefined,
  options?: { path?: string; admins?: DeploymentAdminRecord[] },
): RuntimeTokenRecord | DeploymentAdminRecord | undefined;
export function revokeTokens(agent: string, path?: string, now?: Date): number;
export function listTokens(path?: string): Array<Omit<RuntimeTokenRecord, "hash">>;
