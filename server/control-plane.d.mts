export type Capability = "read" | "send" | "decide" | "admin";
export type PrincipalKind = "user" | "agent";
export type PrincipalRole = "admin" | "member";
export type PrincipalStatus = "active" | "disabled";

export interface Principal {
  id: string;
  kind: PrincipalKind;
  displayName: string;
  email?: string;
  emailVerified?: boolean;
  avatar?: string;
  role: PrincipalRole;
  status: PrincipalStatus;
  issuer?: string;
  subject?: string;
  /** when an admin last sent this person a sign-in link (ISO time), never the link itself */
  invitedAt?: string;
  createdAt: string;
}

export interface Grant {
  agentId: string;
  principalId: string;
  caps: Capability[];
  grantedAt: string;
  grantedBy: string;
}

export interface AgentRecord {
  id: string;
  name: string;
  hue?: number;
  status: "active" | "disabled";
  createdAt: string;
  createdBy: string;
}

export type RuntimeStatus = "pending" | "active" | "disabled";

export interface RuntimeRecord {
  id: string;
  agentId: string;
  kind: string;
  host: string;
  instance: string;
  port: number;
  rpc: number;
  profile: string;
  capabilities: string[];
  status: RuntimeStatus;
  secretHash: string;
  createdAt: string;
  acceptedAt?: string;
  disabledAt?: string;
  enrolledBy?: string;
  requiresApproval?: boolean;
}

/** A runtime as the admin surface sees it: never the secret hash. */
export interface PublicRuntime {
  id: string;
  status: RuntimeStatus;
  kind: string;
  host: string;
  instance: string;
  port: number;
  rpc: number;
  profile: string;
  capabilities: string[];
  createdAt: string;
  acceptedAt?: string;
  requiresApproval?: boolean;
}

export interface EnrollmentRecord {
  id: string;
  agentId: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: number;
  createdBy: string;
  usedAt?: string;
  revokedAt?: string;
  requiresApproval?: boolean;
}

export interface AdminEnrollmentState {
  status: "ready" | "used" | "expired" | "revoked";
  createdAt: string;
  expiresAt: number;
  usedAt?: string;
}

export interface AdminAgent {
  id: string;
  name: string;
  hue?: number;
  status: "active" | "disabled";
  source: "registry";
  admin?: boolean;
  runtimes: PublicRuntime[];
  enrollment?: AdminEnrollmentState;
}

export interface SessionRecord {
  principalId: string;
  authTime: number;
  expiresAt: number;
}

export interface ControlPlaneState {
  version: 1;
  workspace: { id: string; name: string };
  principals: Principal[];
  grants: Grant[];
  sessions: Record<string, SessionRecord>;
  agents: AgentRecord[];
  agentStates?: Record<
    string,
    {
      status?: "disabled";
      removed?: boolean;
      updatedAt?: string;
      updatedBy?: string;
      name?: string;
      nameOverride?: string;
      nameUpdatedAt?: string;
      nameUpdatedBy?: string;
    }
  >;
  enrollments: EnrollmentRecord[];
  runtimes: RuntimeRecord[];
  bootstrap?: { at: string; adminId: string };
}

export interface BootstrapUser {
  id: string;
  name?: string;
  email?: string;
  emailVerified?: boolean;
  avatar?: string;
  role?: PrincipalRole;
  status?: PrincipalStatus;
}

export interface BootstrapInput {
  agents?: string[];
  admin: {
    id: string;
    name?: string;
    email?: string;
    emailVerified?: boolean;
    avatar?: string;
    role?: PrincipalRole;
  };
  /** additional humans seeded on first boot; they start with no grants */
  users?: BootstrapUser[];
}

export interface ControlPlane {
  storePath: string;
  auditPath: string;
  bootstrap(input: BootstrapInput): { created: boolean; admin: Principal; users: Principal[] };
  adminPrincipal(): Principal | undefined;
  findById(id: string): Principal | undefined;
  findBySubject(issuer: string, subject: string): Principal | undefined;
  findByEmail(email: string): Principal | undefined;
  addPrincipal(input: Partial<Principal> & { id: string }): { principal: Principal; created: boolean };
  addGrant(input: { agentId: string; principalId: string; caps?: string[]; grantedBy?: string }): Grant;
  updatePrincipal(
    principalId: string,
    patch: Partial<Pick<Principal, "displayName" | "email" | "emailVerified" | "role" | "status">>,
  ): Principal | undefined;
  removePerson(input: { principalId: string; actor?: string }): { removed: true; id: string; person: Principal };
  markInvited(principalId: string, at?: string): Principal | undefined;
  setGrant(input: {
    agentId: string;
    principalId: string;
    caps?: string[];
    grantedBy?: string;
  }): Grant | undefined;
  removeGrant(input: { agentId: string; principalId: string; grantedBy?: string }): boolean;
  createAgent(input: { id: string; name: string; hue?: number; createdBy?: string }): AgentRecord;
  setAgentName(input: {
    agentId: string;
    name: string;
    actor?: string;
    allowExternal?: boolean;
  }): { agent: Partial<AgentRecord> & { id: string; name: string }; changed: boolean };
  agentNameOverrides(): Record<string, string>;
  setAgentAdmin(input: {
    agentId: string;
    admin: boolean;
    actor?: string;
    allowExternal?: boolean;
    name?: string;
  }): { agent: Partial<AgentRecord> & { id: string; admin: boolean }; changed: boolean };
  agentAdmin(agentId: string): boolean | undefined;
  agentStatus(agentId: string): "active" | "disabled";
  agentRemoved(agentId: string): boolean;
  disabledAgentIds(): string[];
  setAgentStatus(input: {
    agentId: string;
    status: "active" | "disabled";
    actor?: string;
    allowExternal?: boolean;
    name?: string;
  }): { agent: Partial<AgentRecord> & { id: string; status: "active" | "disabled" }; status: "active" | "disabled"; changed: boolean };
  removeAgent(input: { agentId: string; actor?: string }): { removed: true; id: string; agent: AgentRecord };
  removeDeploymentAccount(input: { agentId: string; actor?: string; name?: string }): { removed: true; id: string };
  adminAgents(): { agents: AdminAgent[] };
  createEnrollment(input: {
    agentId: string;
    createdBy?: string;
    ttlMs?: number;
    requiresApproval?: boolean;
  }): { token: string; enrollment: { id: string; agentId: string; expiresAt: number } };
  inspectEnrollment(input: { token: string }): {
    valid: boolean;
    status: "ready" | "invalid" | "revoked" | "used" | "expired" | "unavailable";
    agent?: { id: string; name: string };
    announce?: { kind: "human"; id: string };
    expiresAt?: number;
  };
  consumeEnrollment(input: {
    token: string;
    runtime: {
      id?: string;
      host?: string;
      instance?: string;
      port?: number;
      rpc?: number;
      capabilities?: string[];
    };
    actor?: string;
    activate?: boolean;
  }): {
    agent: { id: string; name: string };
    runtime: PublicRuntime;
    secret: string;
    requiresApproval?: boolean;
    announce?: { kind: "human"; id: string };
  };
  acceptRuntime(runtimeId: string, actor?: string): PublicRuntime;
  dismissRuntime(runtimeId: string, actor?: string): boolean;
  disableRuntime(runtimeId: string, actor?: string): PublicRuntime;
  activeRegistry(): Array<{ agent: AgentRecord; runtime: RuntimeRecord }>;
  bindSubject(
    id: string,
    input: { issuer: string; subject: string; displayName?: string; avatar?: string },
  ): Principal | undefined;
  can(principal: Principal | undefined, agentId: string, cap: Capability): boolean;
  visibleAgentIds(principal: Principal, agentIds: string[]): string[];
  createSession(
    principalId: string,
    options?: { authTime?: number; ttlMs?: number },
  ): { secret: string; expiresAt: number };
  principalBySession(secret: string): Principal | undefined;
  destroySession(secret: string): boolean;
  audit(action: string, actor: string, target: string, meta?: Record<string, unknown>): void;
  snapshot(): ControlPlaneState;
}

export const CAPABILITIES: Capability[];

export function createControlPlane(options?: {
  storePath?: string;
  auditPath?: string;
  now?: () => number;
}): ControlPlane;
