// The agent-facing guide to the administration API. A service account — a trusted agent principal —
// reads this first: what its token may set, what stays with a human administrator, and the endpoints.
// It describes the contract in generic terms; the deployment's own agents never appear in it.

export const ADMIN_CONTRACT = 1;

const ROUTES = {
  guide: "GET /api/admin",
  agents: "GET|POST /api/admin/agents",
  serviceAccount: "PATCH /api/admin/agents/:id {serviceAccount: true|false} (human only)",
  agentStatus: "PATCH /api/admin/agents/:id {status: active|disabled} (human only)",
  agentRemove: "DELETE /api/admin/agents/:id (human only; registry agents only)",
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

const CONFIGURATION = [
  "the access & interests matrix: which agent or user may message which, and what each expects from the other",
  "the channel switch and the never-share topics",
  "roster profiles (role, introduction, skills, expertise) and the standard AgentCard they feed",
  "agents: create, enroll, and accept, dismiss or disable their runtimes",
  "which people may open, message, approve or manage each agent (grants)",
];

/** Who decides what only a person may: identity and trust. */
const HUMAN_ONLY = [
  "create, change or remove people and their roles or status",
  "mint a sign-in link for a person",
  "grant or revoke a service account, including its own",
  "disable, re-enable or remove an agent",
];

/**
 * @param {object} input
 * @param {{id?: string, kind?: string, role?: string, serviceAccount?: boolean, trustSource?: string}} [input.principal]
 * @param {string} [input.publicUrl]
 */
export function adminGuide({ principal, publicUrl } = {}) {
  const base = String(publicUrl ?? "").replace(/\/$/, "");
  const service = principal?.serviceAccount === true;
  return {
    contract: ADMIN_CONTRACT,
    kind: "aviary-administration",
    principal: {
      kind: principal?.kind ?? "user",
      id: principal?.id,
      role: principal?.role,
      ...(service ? { serviceAccount: true, trust: principal.trustSource } : {}),
    },
    authentication: service
      ? "this token is a service account: send it as `Authorization: Bearer <token>` on /api/admin/*"
      : "a human administrator signs in; the session cookie opens /api/admin/*",
    may: CONFIGURATION,
    mayNot: service ? HUMAN_ONLY : [],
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
