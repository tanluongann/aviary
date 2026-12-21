// The agent-facing directory: who an agent may talk to, what they work on, what they are interested
// in, and which access edges the sharing matrix grants in each direction. Built from the same policy
// and roster the hub enforces, so an agent never has to guess a peer or an address.

export const DIRECTORY_CONTRACT = 1;

const emptyProfile = (id) => ({ id, role: "", introduction: "", skills: [], expertise: [] });

function cellSummary(cell) {
  if (!cell) return null;
  return { allowed: true, ...(cell.basis ? { basis: cell.basis } : {}) };
}

/**
 * @param {object} input
 * @param {object} input.policy  createA2APolicy() instance
 * @param {string} input.selfId
 * @param {string} [input.selfName]
 * @param {boolean} [input.serviceAccount] the caller is one, so it may use the administration API
 * @param {Array<{id:string,name?:string,profile?:object,interests?:object,online?:boolean}>} input.agents
 * @param {Array<{id:string,name?:string,avatar?:string,email?:string}>} input.humans
 * @param {object} [input.profiles] optional map id -> profile
 * @param {(id:string)=>boolean} [input.online]
 * @param {(personId:string)=>boolean} [input.canReach] whether this agent's lines can reach a person:
 *  the access cell allows it and the person can read the agent
 */
export function buildDirectory({
  policy,
  selfId,
  selfName,
  serviceAccount = false,
  agents = [],
  humans = [],
  profiles = {},
  online = () => false,
  canReach = () => true,
}) {
  const doc = policy.snapshot();
  const enabled = doc.enabled === true;
  const neverShare = doc.sharingMatrix?.never_share ?? [];
  const interestsOf = (id) => doc.interests?.[id] ?? {};
  const profileOf = (id, fallback) => {
    const source = profiles[id] ?? fallback;
    if (source && typeof source === "object" && (source.id === id || source.role !== undefined)) {
      return {
        id,
        role: typeof source.role === "string" ? source.role : "",
        introduction: typeof source.introduction === "string" ? source.introduction : "",
        skills: Array.isArray(source.skills) ? source.skills : [],
        expertise: Array.isArray(source.expertise) ? source.expertise : [],
      };
    }
    return emptyProfile(id);
  };
  const cellFor = (fromId, to) =>
    typeof policy.cellFor === "function"
      ? policy.cellFor({ kind: "agent", id: fromId }, to)
      : undefined;

  const self = {
    id: selfId,
    ...(selfName ? { name: selfName } : {}),
    profile: profileOf(selfId, profiles[selfId]),
    interests: interestsOf(selfId),
    neverShare,
    ...(serviceAccount ? { serviceAccount: true } : {}),
  };

  const outAgents = [];
  for (const raw of agents) {
    if (!raw || typeof raw.id !== "string" || raw.id === selfId) continue;
    const target = { kind: "agent", id: raw.id };
    const outboundCell = cellFor(selfId, target);
    const inboundCell = cellFor(raw.id, { kind: "agent", id: selfId });
    const canMessage = enabled && Boolean(outboundCell);
    const canDigest = canMessage;
    let reason;
    if (!enabled) reason = "a2a_disabled";
    else if (!outboundCell) reason = "no_matrix_cell";
    outAgents.push({
      id: raw.id,
      name: raw.name ?? raw.id,
      online: online(raw.id) || raw.online === true,
      profile: profileOf(raw.id, raw.profile),
      interests: raw.interests ?? interestsOf(raw.id),
      canMessage,
      canDigest,
      ...(reason ? { reason } : {}),
      outbound: cellSummary(outboundCell),
      inbound: cellSummary(inboundCell),
    });
  }

  const outHumans = [];
  for (const human of humans) {
    if (!human || typeof human.id !== "string") continue;
    const outboundCell = cellFor(selfId, { kind: "human", id: human.id });
    const reachable = canReach(human.id);
    const canMessage = enabled && Boolean(outboundCell) && reachable;
    const reason = !enabled ? "a2a_disabled" : !outboundCell ? "no_matrix_cell" : !reachable ? "no_read_grant" : undefined;
    outHumans.push({
      id: human.id,
      name: human.name ?? human.id,
      ...(human.avatar ? { avatar: human.avatar } : {}),
      canMessage,
      outbound: cellSummary(outboundCell),
      ...(reason ? { reason } : {}),
    });
  }

  return { contract: DIRECTORY_CONTRACT, self, agents: outAgents, humans: outHumans };
}
