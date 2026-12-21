// The admin API: people and their agent grants, agents, and the communication policy. This is a
// control-plane surface, not a harness connector — the administration console is its human client,
// a service account is its agent client, and the admin CLI writes the same stores.

import type {
  AdminAgents,
  AdminPeople,
  AdminPerson,
  AgentProfile,
  A2AConsole,
  A2APolicy,
  A2APolicyPatch,
  Capability,
  EnrollmentLink,
  SignInLink,
} from "../types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers ?? {}) },
  });
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) throw new Error(body.error || `${response.status} ${response.statusText}`);
  return body as T;
}

export const listPeople = () => request<AdminPeople>("/api/admin/people");

export const createPerson = (input: {
  id: string;
  name: string;
  email?: string;
  emailVerified?: boolean;
  role: "admin" | "member";
  /** target agents granted in the same action (default caps: open + message) */
  agents?: Array<{ agentId: string; caps?: Capability[] }>;
  /** mint a one-time sign-in link and email it through SES when configured */
  sendSignInLink?: boolean;
}) =>
  request<{ person: AdminPerson; signInLink?: SignInLink; signInLinkError?: string }>("/api/admin/people", {
    method: "POST",
    body: JSON.stringify(input),
  });

export const removePerson = (id: string) =>
  request<{ removed: boolean; id: string }>(`/api/admin/people/${encodeURIComponent(id)}`, {
    method: "DELETE",
  });

export const updatePerson = (
  id: string,
  patch: Partial<{
    name: string;
    email: string;
    emailVerified: boolean;
    role: "admin" | "member";
    status: "active" | "disabled";
  }>,
) =>
  request<{ person: AdminPerson }>(`/api/admin/people/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify(patch),
  });

export const setGrant = (agentId: string, principalId: string, caps: Capability[]) =>
  request<{ grant: unknown | null }>(
    `/api/admin/agents/${encodeURIComponent(agentId)}/grants/${encodeURIComponent(principalId)}`,
    { method: "PUT", body: JSON.stringify({ caps }) },
  );

/** A one-time link: emailed by a local magic sign-in link, or an OIDC passkey-registration link. */
export const createSignInLink = (principalId: string) =>
  request<SignInLink>(`/api/admin/people/${encodeURIComponent(principalId)}/passkey-link`, {
    method: "POST",
  });

export const createPasskeyLink = createSignInLink;

export const listAgents = () => request<AdminAgents>("/api/admin/agents");

export const createAgent = (input: { id: string; name: string; hue?: number }) =>
  request<{ agent: { id: string; name: string } }>("/api/admin/agents", {
    method: "POST",
    body: JSON.stringify(input),
  });

/** Trust is a person's decision: turn an agent into a service account, or take it back. */
export const setAgentServiceAccount = (agentId: string, serviceAccount: boolean) =>
  request<{ agent: { id: string; serviceAccount: boolean }; changed: boolean }>(
    `/api/admin/agents/${encodeURIComponent(agentId)}`,
    { method: "PATCH", body: JSON.stringify({ serviceAccount }) },
  );

/** Disable or re-enable an agent without deleting its identity. */
export const setAgentStatus = (agentId: string, status: "active" | "disabled") =>
  request<{ agent: { id: string; status: "active" | "disabled" }; changed: boolean }>(
    `/api/admin/agents/${encodeURIComponent(agentId)}`,
    { method: "PATCH", body: JSON.stringify({ status }) },
  );

/** Remove a registry agent, its runtimes, enrollment links and grants. */
export const removeAgent = (agentId: string) =>
  request<{ removed: boolean; id: string }>(`/api/admin/agents/${encodeURIComponent(agentId)}`, {
    method: "DELETE",
  });

export const createEnrollment = (agentId: string) =>
  request<EnrollmentLink>(`/api/admin/agents/${encodeURIComponent(agentId)}/enrollments`, {
    method: "POST",
  });

export const acceptRuntime = (runtimeId: string) =>
  request<{ runtime: unknown }>(`/api/admin/runtimes/${encodeURIComponent(runtimeId)}/accept`, {
    method: "POST",
  });

export const dismissRuntime = (runtimeId: string) =>
  request<{ removed: boolean }>(`/api/admin/runtimes/${encodeURIComponent(runtimeId)}/dismiss`, {
    method: "POST",
  });

export const disableRuntime = (runtimeId: string) =>
  request<{ runtime: unknown }>(`/api/admin/runtimes/${encodeURIComponent(runtimeId)}/disable`, {
    method: "POST",
  });

/** The A2A administration console: roster profiles, access matrix, interests and policy. */
export const getA2AConsole = () => request<A2AConsole>("/api/admin/a2a/console");

export const updateA2APolicy = (policy: A2APolicy) =>
  request<{ policy: A2APolicy }>("/api/admin/a2a/policy", {
    method: "PUT",
    body: JSON.stringify({ policy }),
  });

/**
 * Edit one thing in the policy — the channel, the never-share topics, or cells addressed by their
 * participants — and get the stored document back. The server owns the cell logic, so the window, a
 * service account and a test all change the same edge the same way.
 */
export const patchA2APolicy = (patch: A2APolicyPatch) =>
  request<{ policy: A2APolicy }>("/api/admin/a2a/policy", {
    method: "PATCH",
    body: JSON.stringify(patch),
  });

export const updateAgentProfile = (
  agentId: string,
  profile: Partial<Pick<AgentProfile, "role" | "introduction" | "skills" | "expertise">>,
) =>
  request<{ profile: AgentProfile }>(`/api/admin/a2a/roster/${encodeURIComponent(agentId)}`, {
    method: "PATCH",
    body: JSON.stringify(profile),
  });
