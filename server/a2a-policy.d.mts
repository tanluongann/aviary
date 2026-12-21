export interface A2APrincipal {
  kind: string;
  id: string;
}

/** `from` / `to` of a targeted cell edit; a bare string means an agent. */
export type CellParticipant = A2APrincipal | { kind?: "agent" | "human"; id: string } | string;

/** One targeted cell edit: at least one of access, basis or interests. */
export interface CellPatch {
  from: CellParticipant;
  to: CellParticipant;
  access?: boolean;
  basis?: string;
  interests?: string[];
}

/** A targeted edit of the policy document; at least one field. */
export interface A2APolicyPatch {
  enabled?: boolean;
  neverShare?: string[];
  cell?: CellPatch;
  cells?: CellPatch[];
}

export interface NormalizedCellPatch {
  from: { kind: "agent" | "human"; id: string };
  to: { kind: "agent" | "human"; id: string };
  access?: boolean;
  basis?: string;
  interests?: string[];
}

export interface SharingCell {
  from_agent?: string;
  from_user?: string;
  to: { user?: string; agent?: string };
  basis?: string;
}

export interface ExternalPeer {
  id: string;
  tokenHash: string;
  enabled: boolean;
  description?: string;
}

export interface A2APolicyDocument {
  version: 1;
  enabled: boolean;
  owner: string;
  sharingMatrix: {
    owner: string;
    never_share: string[];
    cells: SharingCell[];
    review?: { proposal_allowed: boolean; recertify_days: number };
  };
  interests: Record<string, Record<string, unknown>>;
  externalPeers: ExternalPeer[];
}

export interface OutboundEvaluation {
  allowed: boolean;
  reason?: string;
  cell?: SharingCell;
  items?: Array<Record<string, unknown>>;
}

export interface A2APolicy {
  storePath: string;
  snapshot(): A2APolicyDocument;
  write(next: unknown): A2APolicyDocument;
  /** Apply a targeted edit to the stored policy and return the normalized result. */
  patch(edit: A2APolicyPatch): A2APolicyDocument;
  interestsFor(agentId: string): Record<string, unknown> | undefined;
  cellFor(from: A2APrincipal, to: A2APrincipal): SharingCell | undefined;
  authenticatePeer(token: string): ExternalPeer | undefined;
  policyForAgent(agentId: string): {
    agent: string;
    enabled: boolean;
    interests: Record<string, unknown> | null;
    outbound: SharingCell[];
    inbound: SharingCell[];
    never_share: string[];
  };
  evaluateOutbound(input: {
    from?: A2APrincipal;
    to?: A2APrincipal;
    requestType?: string;
    topics?: string[];
    items?: unknown[];
    flow?: string;
    owner?: string;
  }): OutboundEvaluation;
}

export const DEFAULT_POLICY_PATH: string;
export function normalizePolicy(raw: unknown): A2APolicyDocument;
export function normalizeCellPatch(raw: unknown, index?: number): NormalizedCellPatch;
/** Pure: apply a targeted edit to a document and return the new one. */
export function patchPolicy(document: unknown, patch: unknown): A2APolicyDocument;
export function createA2APolicy(options?: { storePath?: string; now?: () => number }): A2APolicy;
