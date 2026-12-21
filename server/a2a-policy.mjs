// A2A / communication policy: the access matrix and interests.
//
// This is one authorization document for the channel, not per-harness config. It replaces aerie's
// host-local `sharing-matrix.yaml` / `accept-policy.yaml` / `interests.yaml` as the policy point:
// the hub evaluates every submission against it, and the admin API edits it. Access is a yes/no
// edge granted by an admin (ticking the box is the approval); there is no per-request accept policy.
// Proactive/nightly sharing is filtered by the target's interest cell.

import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DATA = (() => {
  try {
    return fileURLToPath(new URL("../data/", import.meta.url));
  } catch {
    return join(process.cwd(), "data");
  }
})();

export const DEFAULT_POLICY_PATH = process.env.AVIARY_A2A_POLICY ?? join(DATA, "a2a-policy.json");
const MAX_STRING = 200;
const MAX_LIST = 200;

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const strings = (value, fallback = []) =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string" && item.trim()).map((item) => item.trim()) : fallback;

const bad = (message) => {
  throw new Error(`a2a policy: ${message}`);
};

function normalizeCell(raw, index) {
  if (!isObject(raw)) bad(`cell ${index} must be an object`);
  const fromRaw = isObject(raw.from) ? raw.from : undefined;
  const fromAgentValue = raw.from_agent ?? raw.fromAgent ?? fromRaw?.agent;
  const fromUserValue = raw.from_user ?? raw.fromUser ?? fromRaw?.user;
  const fromAgent = typeof fromAgentValue === "string" && fromAgentValue.trim() ? fromAgentValue.trim() : undefined;
  const fromUser = typeof fromUserValue === "string" && fromUserValue.trim() ? fromUserValue.trim() : undefined;
  if (!fromAgent && !fromUser) bad(`cell ${index} needs from_agent or from_user`);
  if (fromAgent && fromUser) bad(`cell ${index} needs exactly one of from_agent or from_user`);
  const toRaw = raw.to;
  if (!isObject(toRaw)) bad(`cell ${index} needs a to object`);
  const agent = typeof toRaw.agent === "string" && toRaw.agent.trim() ? toRaw.agent.trim() : undefined;
  const user = typeof toRaw.user === "string" && toRaw.user.trim() ? toRaw.user.trim() : undefined;
  if (!agent && !user) bad(`cell ${index} needs to.user or to.agent`);
  // Access is a yes/no edge granted by the admin; no topic list or flags live on the edge.
  const cell = {
    ...(fromAgent ? { from_agent: fromAgent } : { from_user: fromUser }),
    to: { ...(user ? { user } : {}), ...(agent ? { agent } : {}) },
  };
  if (typeof raw.basis === "string" && raw.basis.trim()) cell.basis = raw.basis.trim().slice(0, 500);
  return cell;
}

/**
 * Validate and normalize a policy document. Throws on a bad shape so a broken write is refused;
 * the store still fails closed when an edited file on disk is corrupt.
 */
export function normalizePolicy(raw) {
  if (!isObject(raw)) bad("the policy must be an object");
  if (raw.version !== undefined && raw.version !== 1) bad("unsupported policy version");
  const owner = typeof raw.owner === "string" && raw.owner.trim() ? raw.owner.trim() : "default";
  const matrixRaw = isObject(raw.sharingMatrix)
    ? raw.sharingMatrix
    : isObject(raw.sharing_matrix)
      ? raw.sharing_matrix
      : {};
  const cellsRaw = Array.isArray(matrixRaw.cells) ? matrixRaw.cells : [];
  const neverShare = strings(matrixRaw.never_share ?? raw.never_share);
  const matrix = {
    owner: typeof matrixRaw.owner === "string" && matrixRaw.owner.trim() ? matrixRaw.owner.trim() : owner,
    never_share: [...new Set(neverShare)],
    cells: cellsRaw.map(normalizeCell),
  };
  if (isObject(matrixRaw.review)) {
    matrix.review = {
      proposal_allowed: matrixRaw.review.proposal_allowed !== false,
      ...(Number.isInteger(matrixRaw.review.recertify_days) && matrixRaw.review.recertify_days > 0
        ? { recertify_days: matrixRaw.review.recertify_days }
        : { recertify_days: 90 }),
    };
  }
  const interests = {};
  if (isObject(raw.interests)) {
    for (const [agentId, entry] of Object.entries(raw.interests)) {
      if (typeof agentId !== "string" || !agentId.trim() || !isObject(entry)) {
        bad(`interests for ${agentId} must be an object`);
      }
      // Interests are a signal only; keep the object bounded but do not interpret it here.
      const serialized = JSON.stringify(entry);
      if (serialized.length > 64 * 1024) bad(`interests for ${agentId} are too large`);
      interests[agentId] = JSON.parse(serialized);
    }
  }
  // External standard-A2A peers: a peer id is an agent principal in the access matrix; the bearer
  // token is stored only as a SHA-256 hex digest. No plaintext secret belongs in this file.
  const peersRaw = Array.isArray(raw.externalPeers) ? raw.externalPeers : [];
  const externalPeers = peersRaw.map((peer, index) => {
    if (!isObject(peer)) bad(`externalPeers ${index} must be an object`);
    const id = typeof peer.id === "string" ? peer.id.trim() : "";
    if (!/^[A-Za-z0-9][A-Za-z0-9_]{0,63}$/.test(id)) {
      bad(`externalPeers ${index}: id must be a slug (A-Z a-z 0-9 _)`);
    }
    const tokenHash = typeof peer.tokenHash === "string" ? peer.tokenHash.trim().toLowerCase() : "";
    if (!/^[0-9a-f]{64}$/.test(tokenHash)) bad(`externalPeers ${index}: tokenHash must be a SHA-256 hex digest`);
    return {
      id,
      tokenHash,
      enabled: peer.enabled !== false,
      ...(typeof peer.description === "string" && peer.description.trim()
        ? { description: peer.description.trim().slice(0, 300) }
        : {}),
    };
  });
  return {
    version: 1,
    enabled: raw.enabled === true,
    owner,
    sharingMatrix: matrix,
    interests,
    externalPeers,
  };
}

const emptyPolicy = () => normalizePolicy({ enabled: false });

/**
 * The stored cell that grants one directed edge. An agent target's cell may also name the owning
 * user (an aerie-style cell); when present it must match the deployment's owner rather than silently
 * granting another owner's peer.
 */
function findCell(policy, from, to) {
  const matrix = policy.sharingMatrix;
  for (const cell of matrix.cells) {
    if (from.kind === "agent") {
      if (cell.from_agent !== from.id) continue;
    } else if (from.kind === "human") {
      if (cell.from_user !== from.id) continue;
    } else {
      continue;
    }
    if (to.kind === "agent") {
      if (cell.to.agent !== to.id) continue;
      if (cell.to.user !== undefined && policy.owner && cell.to.user !== policy.owner) continue;
    } else if (to.kind === "human") {
      if (cell.to.user !== to.id) continue;
      if (cell.to.agent !== undefined) continue;
    } else {
      continue;
    }
    return cell;
  }
  return undefined;
}

const SAFE_PARTICIPANT = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_PATCH_CELLS = 2000;

/** `from` / `to` of a cell edit: `{kind, id}`, or a bare id, which means an agent. */
function principalOf(raw, field, index) {
  const label = `cell ${index} ${field}`;
  const id = isObject(raw) ? raw.id : raw;
  if (typeof id !== "string" || !SAFE_PARTICIPANT.test(id.trim())) bad(`${label} needs a participant id`);
  const kind = isObject(raw) ? (raw.kind ?? (raw.user && !raw.agent ? "human" : "agent")) : "agent";
  if (kind !== "agent" && kind !== "human") bad(`${label} kind must be agent or human`);
  return { kind, id: id.trim() };
}

/** One targeted cell edit: the two participants plus any of `access`, `basis` and `interests`. */
export function normalizeCellPatch(raw, index = 0) {
  if (!isObject(raw)) bad(`cell ${index} must be an object`);
  const patch = { from: principalOf(raw.from, "from", index), to: principalOf(raw.to, "to", index) };
  if (patch.from.kind === patch.to.kind && patch.from.id === patch.to.id) bad(`cell ${index} sends to itself`);
  if (!("access" in raw) && !("interests" in raw) && !("basis" in raw)) {
    bad(`cell ${index} needs access, interests or basis`);
  }
  if ("access" in raw) {
    if (typeof raw.access !== "boolean") bad(`cell ${index} access must be true or false`);
    patch.access = raw.access;
  }
  if ("basis" in raw) {
    if (typeof raw.basis !== "string" || !raw.basis.trim()) bad(`cell ${index} basis must be a short text`);
    patch.basis = raw.basis.trim().slice(0, 500);
  }
  if ("interests" in raw) {
    if (!Array.isArray(raw.interests)) bad(`cell ${index} interests must be an array of topics`);
    patch.interests = [...new Set(strings(raw.interests))];
    if (patch.interests.length > MAX_LIST) bad(`cell ${index} lists too many topics`);
  }
  return patch;
}

/** The stored cells that grant exactly this directed edge. */
const isEdge = (cell, from, to) =>
  isObject(cell) &&
  (from.kind === "human" ? cell.from_user === from.id : cell.from_agent === from.id) &&
  (to.kind === "human"
    ? cell.to?.user === to.id && cell.to?.agent === undefined
    : cell.to?.agent === to.id);

function applyCellPatch(policy, patch, index) {
  // Interests are independent of the edge: an edit that names only interests leaves the cells alone.
  if ("access" in patch || "basis" in patch) {
    const matrix = isObject(policy.sharingMatrix) ? policy.sharingMatrix : {};
    const cells = Array.isArray(matrix.cells) ? matrix.cells : [];
    // one edge is one cell: every stored copy of it gives way to the write below, which keeps the
    // first one's place so an edit does not reshuffle the document
    const matches = (cell) => isEdge(cell, patch.from, patch.to);
    const first = cells.findIndex(matches);
    const existing = first >= 0 && isObject(cells[first]) ? { ...cells[first] } : {};
    const kept = cells.filter((cell, at) => at === first || !matches(cell));
    const basisOnly = patch.access === undefined;
    if (basisOnly && first < 0) bad(`cell ${index} has no access edge to describe: send access: true`);
    const grant = patch.access === true || (basisOnly && "basis" in patch);
    if (grant) {
      if (patch.from.kind === "human") {
        delete existing.from_agent;
        existing.from_user = patch.from.id;
      } else {
        delete existing.from_user;
        existing.from_agent = patch.from.id;
      }
      // an agent target keeps the user its cell already named, or names the owner
      const owner = existing.to?.user ?? policy.owner;
      existing.to =
        patch.to.kind === "human"
          ? { user: patch.to.id }
          : { ...(owner ? { user: owner } : {}), agent: patch.to.id };
      if ("basis" in patch) existing.basis = patch.basis;
      if (first >= 0) kept[first] = existing;
      else kept.push(existing);
    } else if (first >= 0) {
      kept.splice(first, 1);
    }
    policy.sharingMatrix = { ...matrix, cells: kept };
  }

  if ("interests" in patch) {
    const interests = isObject(policy.interests) ? { ...policy.interests } : {};
    const entry = isObject(interests[patch.from.id]) ? { ...interests[patch.from.id] } : {};
    const wantsFrom = isObject(entry.wantsFrom) ? { ...entry.wantsFrom } : {};
    if (patch.interests.length) wantsFrom[patch.to.id] = patch.interests;
    else delete wantsFrom[patch.to.id];
    if (Object.keys(wantsFrom).length) entry.wantsFrom = wantsFrom;
    else delete entry.wantsFrom;
    if (Object.keys(entry).length) interests[patch.from.id] = entry;
    else delete interests[patch.from.id];
    policy.interests = interests;
  }
}

/**
 * Apply a targeted edit to a policy document and return the new one: the channel switch, the
 * never-share topics, and individual cells (access on/off, its basis, the interests the row expects
 * from the column). A cell is addressed by its participants, so a caller edits one edge without
 * rewriting — or clobbering, if its copy of the document is stale — the rest of the matrix.
 */
export function patchPolicy(document, patch) {
  if (!isObject(patch)) bad("the patch must be an object");
  const next = JSON.parse(JSON.stringify(document ?? {}));
  let changes = 0;
  if ("enabled" in patch) {
    if (typeof patch.enabled !== "boolean") bad("enabled must be true or false");
    next.enabled = patch.enabled;
    changes += 1;
  }
  if ("neverShare" in patch) {
    if (!Array.isArray(patch.neverShare)) bad("neverShare must be an array of topics");
    next.sharingMatrix = {
      ...(isObject(next.sharingMatrix) ? next.sharingMatrix : {}),
      never_share: [...new Set(strings(patch.neverShare))],
    };
    changes += 1;
  }
  const edits = [];
  if ("cell" in patch) edits.push(patch.cell);
  if ("cells" in patch) {
    if (!Array.isArray(patch.cells)) bad("cells must be an array");
    edits.push(...patch.cells);
  }
  if (edits.length > MAX_PATCH_CELLS) bad(`a patch carries at most ${MAX_PATCH_CELLS} cells`);
  edits.forEach((edit, index) => applyCellPatch(next, normalizeCellPatch(edit, index), index));
  if (changes === 0 && edits.length === 0) bad("the patch changes nothing: send enabled, neverShare, cell or cells");
  return next;
}

/**
 * A file-backed policy store. `read()` returns the normalized document; an absent or corrupt file
 * is the disabled, deny-all default so a broken edit cannot open the gate.
 */
export function createA2APolicy({ storePath = DEFAULT_POLICY_PATH, now = () => Date.now() } = {}) {
  const read = () => {
    try {
      const raw = JSON.parse(readFileSync(storePath, "utf8"));
      return normalizePolicy(raw);
    } catch {
      return emptyPolicy();
    }
  };

  const write = (next) => {
    const normalized = normalizePolicy(next);
    mkdirSync(dirname(storePath), { recursive: true });
    const tmp = `${storePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(normalized, null, 2), { mode: 0o600 });
    renameSync(tmp, storePath);
    return normalized;
  };

  const snapshot = () => read();

  /**
   * Apply a targeted edit to the stored policy in one step — the store is the only writer, so a
   * patch never races another patch and never rewrites from a stale copy.
   */
  const patch = (edit) => write(patchPolicy(read(), edit));

  const refTopics = (ref) => {
    if (!isObject(ref)) return undefined;
    if (Array.isArray(ref.topics)) return strings(ref.topics);
    // A concept ref without inline topics cannot be proven cleared for the recipient: fail closed.
    return undefined;
  };

  /**
   * Project one proactive content item through the target's interest cell for the source: expected
   * topics + link scrubbing; never_share always wins; untagged items have no expected topic and are
   * not shared. Direct messages are not content-filtered.
   */
  const projectItem = (item, expectedTopics, neverShare, origin) => {
    if (!isObject(item)) return undefined;
    const topics = strings(item.topics);
    if (topics.some((topic) => neverShare.includes(topic))) return undefined;
    if (topics.length === 0) return undefined;
    const granted = new Set(expectedTopics);
    if (topics.length > 0 && !topics.every((topic) => granted.has(topic))) return undefined;
    if (typeof item.text !== "string") return undefined;
    const refs = [];
    if (Array.isArray(item.concept_refs)) {
      for (const ref of item.concept_refs) {
        const refTops = refTopics(ref);
        if (refTops && refTops.length > 0 && refTops.every((topic) => granted.has(topic))) refs.push(ref);
      }
    }
    const projected = {
      item_id: String(item.item_id ?? ""),
      type: typeof item.type === "string" ? item.type : "fact",
      origin: { user: origin.user, agent: origin.agent },
      text: item.text,
      topics,
      concept_refs: refs,
    };
    if (item.last_confirmed !== undefined) projected.last_confirmed = item.last_confirmed;
    if (item.revision !== undefined) projected.revision = item.revision;
    return projected;
  };

  /**
   * Outbound gate. Every agent or human sender needs a directed yes/no access cell; the admin ticking
   * that cell is the approval. Returns `{allowed, reason?, cell?, items?}`; `items` is the projected
   * shareable subset when supplied.
   */
  const evaluateOutbound = ({ from, to, requestType = "message", topics = [], items, flow, owner } = {}) => {
    const policy = read();
    if (!policy.enabled) return { allowed: false, reason: "a2a_disabled" };
    if (!from || !to || !from.kind || !from.id || !to.kind || !to.id) {
      return { allowed: false, reason: "malformed_principal" };
    }
    if (from.kind === to.kind && from.id === to.id) return { allowed: false, reason: "self_send" };
    if (from.kind !== "agent" && from.kind !== "human") return { allowed: false, reason: "unsupported_sender" };
    const cell = findCell(policy, from, to);
    if (!cell) return { allowed: false, reason: "no_matrix_cell" };
    const neverShare = policy.sharingMatrix.never_share ?? [];
    const requestedTopics = strings(topics);
    if (requestedTopics.some((topic) => neverShare.includes(topic))) {
      return { allowed: false, reason: "never_share" };
    }
    if (items !== undefined) {
      if (!Array.isArray(items)) return { allowed: false, reason: "items_must_be_an_array" };
      // Proactive/nightly sharing is filtered by what the target expects from this source — an
      // agent or a human: the matrix's rows are participants, not only agents.
      const entry = policy.interests?.[to.id];
      const wantsFrom = isObject(entry?.wantsFrom) ? entry.wantsFrom : {};
      const expectedTopics = strings(wantsFrom[from.id]);
      const projected = [];
      for (const item of items) {
        const next = projectItem(item, expectedTopics, neverShare, { user: owner ?? policy.owner, agent: from.id });
        if (next) projected.push(next);
      }
      if (projected.length === 0 && items.length > 0) {
        return { allowed: false, reason: "no_shareable_items", cell };
      }
      return { allowed: true, cell, items: projected };
    }
    return { allowed: true, cell };
  };

  const interestsFor = (agentId) => snapshot().interests[agentId];
  /** The directed outbound cell for a pair, from the current policy. */
  const cellFor = (from, to) => findCell(read(), from, to);
  /** Authenticate a standard-A2A bearer token against the configured external peers (hash-only). */
  const authenticatePeer = (token) => {
    if (typeof token !== "string" || !token) return undefined;
    const hash = createHash("sha256").update(token).digest("hex");
    return snapshot().externalPeers.find((peer) => peer.enabled && peer.tokenHash === hash);
  };
  const policyForAgent = (agentId) => {
    const policy = snapshot();
    return {
      agent: agentId,
      enabled: policy.enabled,
      interests: policy.interests[agentId] ?? null,
      outbound: policy.sharingMatrix.cells.filter((cell) => cell.from_agent === agentId),
      inbound: policy.sharingMatrix.cells.filter((cell) => cell.to.agent === agentId),
      never_share: policy.sharingMatrix.never_share,
    };
  };

  return {
    storePath,
    snapshot,
    write,
    patch,
    interestsFor,
    cellFor,
    authenticatePeer,
    policyForAgent,
    evaluateOutbound,
    // exposed for tests and the admin UI
    _cellFor: (policy, from, to) => findCell(policy, from, to),
    _projectItem: projectItem,
  };
}
