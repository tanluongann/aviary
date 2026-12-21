#!/usr/bin/env node
// Populate the A2A access matrix for the current "all agents can talk to all agents" arrangement.
//
// Every active agent from the deployment fleet gets a topicless yes/no outbound cell to every other
// active agent; the admin granting the edge is the approval, so no accept policy is written.
// Existing interests, never_share and external peers are preserved; the policy channel is enabled so
// the matrix is in force.

import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_POLICY_PATH, createA2APolicy } from "./a2a-policy.mjs";

const cleanList = (values) =>
  [...new Set((values ?? []).map((value) => String(value).trim()).filter(Boolean))];

/** The union of the general-exchange and curated trade categories in the legacy matrix. */
export function legacyTopics(matrix) {
  const topics = [...(matrix.generalCategories ?? [])];
  for (const targets of Object.values(matrix.trades ?? {})) {
    for (const categories of Object.values(targets ?? {})) topics.push(...(categories ?? []));
  }
  return cleanList(topics);
}

/** Active agent ids from a deployment fleet document ({dsh:[...], other:[...]}). */
export function fleetAgentIds(fleet) {
  const ids = [];
  for (const group of [fleet?.dsh, fleet?.other]) {
    for (const agent of group ?? []) {
      if (agent && typeof agent.id === "string" && agent.id.trim()) ids.push(agent.id.trim());
    }
  }
  return cleanList(ids).sort();
}

/**
 * Replace the access matrix with a full mesh over `agentIds`. Access is a yes/no edge per ordered
 * pair; the admin granting the edge is the approval, so no accept policies are written.
 */
export function populateFullMeshAccess(policy, agentIds, options = {}) {
  const ids = cleanList(agentIds).sort();
  if (ids.length < 2) throw new Error("access import needs at least two active agents");
  const next = policy && typeof policy === "object" && !Array.isArray(policy) ? JSON.parse(JSON.stringify(policy)) : {};
  const owner = typeof options.owner === "string" && options.owner.trim()
    ? options.owner.trim()
    : typeof next.owner === "string" && next.owner.trim()
      ? next.owner.trim()
      : "default";
  const basis =
    typeof options.basis === "string" && options.basis.trim()
      ? options.basis.trim()
      : "all active agents may talk to all active agents (current DSH A2A arrangement)";
  const existingMatrix =
    next.sharingMatrix && typeof next.sharingMatrix === "object" && !Array.isArray(next.sharingMatrix)
      ? next.sharingMatrix
      : {};
  const cells = [];
  for (const from of ids) {
    for (const to of ids) {
      if (from === to) continue;
      cells.push({ from_agent: from, to: { agent: to }, basis });
    }
  }
  next.version = 1;
  next.owner = owner;
  next.enabled = options.enabled !== false;
  next.sharingMatrix = { ...existingMatrix, owner, cells, never_share: existingMatrix.never_share ?? [] };
  delete next.acceptPolicies;
  return next;
}

function valueOf(argv, flag) {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
}

function expand(path) {
  if (!path) return path;
  const absolute = path.startsWith("~") ? resolve(process.env.HOME ?? "", path.slice(1)) : path;
  return isAbsolute(absolute) ? absolute : resolve(absolute);
}

function run(argv) {
  const fleetPath = expand(valueOf(argv, "--fleet") ?? process.env.AVIARY_FLEET);
  const agentsFlag = valueOf(argv, "--agents");
  if (!fleetPath && !agentsFlag) {
    console.error(
      "usage: node server/a2a-access-import.mjs (--fleet <fleet.json> | --agents a,b) [--out <a2a-policy.json>] [--owner <id>] [--disable] [--dry-run]",
    );
    process.exit(1);
  }
  const out = expand(valueOf(argv, "--out") ?? DEFAULT_POLICY_PATH);
  const dryRun = argv.includes("--dry-run");
  const agentIds = agentsFlag ? agentsFlag.split(",") : fleetAgentIds(JSON.parse(readFileSync(fleetPath, "utf8")));
  const existing = (() => {
    try {
      return JSON.parse(readFileSync(out, "utf8"));
    } catch {
      return undefined;
    }
  })();
  const base = existing ?? {
    version: 1,
    enabled: false,
    owner: valueOf(argv, "--owner") ?? "default",
    sharingMatrix: { owner: valueOf(argv, "--owner") ?? "default", never_share: [], cells: [] },
    interests: {},
    externalPeers: [],
  };
  const next = populateFullMeshAccess(base, agentIds, {
    ...(valueOf(argv, "--owner") ? { owner: valueOf(argv, "--owner") } : {}),
    enabled: !argv.includes("--disable"),
  });
  const written = dryRun ? next : createA2APolicy({ storePath: out }).write(next);
  console.log(
    `${dryRun ? "would write" : "wrote"} ${out} (${written.sharingMatrix.cells.length} access cells)`,
  );
}

const invoked = (() => {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  } catch {
    return false;
  }
})();
if (invoked) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(`a2a-access-import: ${error?.message ?? error}`);
    process.exit(1);
  }
}
