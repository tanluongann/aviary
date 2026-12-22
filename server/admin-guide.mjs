// The agent-facing guide to the administration API. An agent holding the tenant admin role reads
// this first: who it is, what it may set, and the endpoints. An agent admin has the same powers as a
// human admin. It describes the contract in generic terms; the deployment's own agents never appear.

export const ADMIN_CONTRACT = 1;

const ROUTES = {
  guide: "GET /api/admin",
  agents: "GET|POST /api/admin/agents",
  admin: "PATCH /api/admin/agents/:id {admin: true|false}",
  agentStatus: "PATCH /api/admin/agents/:id {status: active|disabled}",
  agentRemove: "DELETE /api/admin/agents/:id (registry agents and deployment token accounts)",
  enrollment: "POST /api/admin/agents/:id/enrollments",
  runtimes: "POST /api/admin/runtimes/:id/accept|dismiss|disable",
  roster: "GET /api/admin/a2a/roster · PATCH /api/admin/a2a/roster/:id {role,introduction,skills,expertise}",
  people: "GET /api/admin/people",
  grants: "PUT|DELETE /api/admin/agents/:id/grants/:principalId {caps}",
  signInLink: "POST /api/admin/people/:id/passkey-link",
  peopleWrite: "POST /api/admin/people · PATCH|DELETE /api/admin/people/:id",
  policy: "GET /api/admin/a2a/policy · PUT (whole document) · PATCH (targeted edit)",
  console: "GET /api/admin/a2a/console",
};

const POWERS = [
  "the access & interests matrix: which agent or user may message which, and what each expects from the other",
  "the channel switch and the never-share topics",
  "roster profiles (role, introduction, skills, expertise) and the standard AgentCard they feed",
  "agents: create, enroll and manage runtimes",
  "disable, re-enable or remove an agent",
  "which people may open, message, approve or manage each agent (grants)",
  "create, change or remove people and their roles or status",
  "mint a sign-in link for a person",
  "grant or revoke an agent's admin role, including its own",
];

/**
 * @param {object} input
 * @param {{id?: string, kind?: string, role?: string, admin?: boolean, trustSource?: string}} [input.principal]
 * @param {string} [input.publicUrl]
 */
export function adminGuide({ principal, publicUrl } = {}) {
  const base = String(publicUrl ?? "").replace(/\/$/, "");
  const agentAdmin = principal?.kind === "agent" && principal?.admin === true;
  return {
    contract: ADMIN_CONTRACT,
    kind: "aviary-administration",
    principal: {
      kind: principal?.kind ?? "user",
      id: principal?.id,
      role: principal?.role,
      ...(agentAdmin ? { admin: true, trust: principal.trustSource } : {}),
    },
    authentication: agentAdmin
      ? "this token is an agent admin: send it as `Authorization: Bearer <token>` on /api/admin/*"
      : "an administrator signs in; the session cookie opens /api/admin/*",
    may: POWERS,
    mayNot: [],
    endpoints: Object.fromEntries(
      Object.entries(ROUTES).map(([name, route]) => [name, route.replaceAll("/api/", `${base}/api/`)]),
    ),
    patch: {
      path: `${base}/api/admin/a2a/policy`,
      method: "PATCH",
      body: {
        enabled: "true | false — the channel switch",
        neverShare: '["health"] — topics that never leave an owner\'s agents',
        cell: '{from, to, access?, basis?, interests?}; from and to are {kind: "agent"|"human", id} or a bare agent id',
        cells: "an array of the same, applied together",
        example: {
          cells: [
            { from: "planner", to: "builder", access: true, interests: ["design"] },
            { from: { kind: "human", id: "owner" }, to: { kind: "human", id: "guest" }, access: true },
          ],
        },
      },
      rule: "a cell is addressed by its participants, so an edit touches one edge and never rewrites the rest of the matrix",
    },
  };
}
