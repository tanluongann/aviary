// Types for the external operator store: scoped service-account identities owned by this
// deployment. Credentials are stored as SHA-256 hashes only; list shapes never include hashes.

export type OperatorScope = "bridge.read" | "agents.manage" | "fleet.manage" | "access.manage";
export type OperatorStatus = "invited" | "active" | "expired" | "revoked";

export const OPERATOR_SCOPES: OperatorScope[];
export const DEFAULT_EXPIRY_DAYS: number;
export const MAX_EXPIRY_DAYS: number;
export const INVITE_TTL_MS: number;

export interface OperatorPublic {
  id: string;
  displayName: string;
  homeBridge?: string;
  homeAgent?: string;
  scopes: OperatorScope[];
  status: OperatorStatus;
  createdAt: string;
  createdBy: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  claimedAt?: string;
  claimExpiresAt?: string;
}

export interface OperatorRecord {
  id: string;
  displayName: string;
  homeBridge?: string;
  homeAgent?: string;
  scopes: OperatorScope[];
  tokenHash: string | null;
  createdAt: string;
  createdBy: string;
  expiresInDays?: number;
  expiresAt: string;
  claimExpiresAt?: number;
  claimedAt?: string | null;
  revokedAt?: string | null;
  lastUsedAt?: string | null;
  rotatedAt?: string;
}

export interface OperatorInviteRecord {
  id: string;
  operatorId: string;
  tokenHash: string;
  createdAt: number;
  expiresAt: number;
  usedAt?: string | null;
  revokedAt?: string | null;
}

export function readOperators(path?: string): {
  version: 1;
  operators: OperatorRecord[];
  invites: OperatorInviteRecord[];
};

export function operatorsPath(): string;
export function hashOperatorToken(token: string): string;
export function cleanScopes(scopes: unknown): OperatorScope[];
export function cleanExpiryDays(days: unknown, fallback?: number): number;
export function publicOperator(record: Record<string, any>, now?: number | Date): OperatorPublic;
export function listOperators(options?: { path?: string; now?: number | Date }): OperatorPublic[];
export function getOperator(operatorId: string, options?: { path?: string; now?: number | Date }): OperatorPublic | undefined;
export function issueOperatorInvite(input: {
  displayName: string;
  homeBridge?: string;
  homeAgent?: string;
  scopes: OperatorScope[];
  expiresInDays?: number;
  createdBy: string;
  path?: string;
  now?: number | Date;
}): { operator: OperatorPublic; claimToken: string; claimExpiresAt: number; expiresAt: string };
export function claimOperatorInvite(input: {
  claimToken: string;
  path?: string;
  now?: number | Date;
}): { operator: OperatorPublic; token: string };
export function authenticateOperatorToken(
  token: string | undefined,
  options?: { path?: string; now?: number | Date; touch?: boolean },
): { reason: "ok" | "invalid" | "expired" | "revoked"; operator?: OperatorPublic };
export function updateOperator(
  operatorId: string,
  patch: {
    displayName?: string;
    homeBridge?: string | null;
    homeAgent?: string | null;
    scopes?: OperatorScope[];
    expiresInDays?: number;
  },
  options?: { path?: string; now?: number | Date },
): OperatorPublic;
export function rotateOperatorToken(
  operatorId: string,
  options?: { path?: string; now?: number | Date },
): { operator: OperatorPublic; token: string };
export function revokeOperator(
  operatorId: string,
  options?: { path?: string; now?: number | Date },
): OperatorPublic;
