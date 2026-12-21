#!/usr/bin/env node
// The break-glass admin CLI. It writes the same control-plane store the bridge reads, so a change is
// live on the next request. It is deliberately not an HTTP surface: run it on the host as the service
// user (or over SSH), with AVIARY_FLEET/AVIARY_CONTROL_PLANE set as the service has them.
//
//   node server/admin-cli.mjs people
//   node server/admin-cli.mjs agents
//   node server/admin-cli.mjs grants --user blair
//   node server/admin-cli.mjs add-person --id blair --name "Blair Quinn" --email ... --verified
//   node server/admin-cli.mjs update-person --id blair --email ... --verified
//   node server/admin-cli.mjs grant --agent fennel --user blair --caps read,send
//   node server/admin-cli.mjs revoke --agent fennel --user blair

import { createControlPlane } from "./control-plane.mjs";
import { fleet } from "./fleet.mjs";
import { issueToken, listTokens, revokeTokens } from "./runtime-tokens.mjs";

const args = process.argv.slice(2);
const command = args.shift();
const has = (flag) => args.includes(flag);
const value = (flag) => {
  const index = args.indexOf(flag);
  return index >= 0 ? args[index + 1] : undefined;
};

const controlPlane = createControlPlane();
const actor = value("--actor") || controlPlane.adminPrincipal()?.id || "cli";
const fail = (message) => {
  console.error(message);
  process.exit(1);
};

function fleetAgents() {
  try {
    const { dsh, other } = fleet();
    return [...dsh, ...other];
  } catch (error) {
    fail(`cannot read the fleet roster: ${error.message}`);
  }
}

function personLine(principal, grants) {
  const caps = grants.map((grant) => `${grant.agentId}:${grant.caps.join(",")}`).join(" ");
  return [
    principal.id,
    principal.displayName,
    principal.email ?? "-",
    principal.emailVerified ? "verified" : "unverified",
    principal.role,
    principal.status,
    principal.subject ? "bound" : "unbound",
    caps || "-",
  ].join("\t");
}

function usage() {
  console.log(`usage: node server/admin-cli.mjs <command> [options]

  people                         list human principals and their grants
  agents                         list the fleet
  grants --user <id>             one person's grants
  add-person --id <id> --name "..." [--email ...] [--verified] [--role member|admin]
  update-person --id <id> [--name "..." ] [--email ...] [--verified|--unverified]
                 [--role member|admin] [--status active|disabled]
  grant --agent <id> --user <id> --caps read,send,decide
  revoke --agent <id> --user <id>

  runtime-token --agent <id> [--runtime <id>]   mint the token the plugin dials the bridge with
  runtime-tokens                                list runtime tokens (never the secret)
  revoke-runtime-token --agent <id>             revoke every live token for that agent

The store is AVIARY_CONTROL_PLANE (default data/control-plane.json); the roster is AVIARY_FLEET;
runtime tokens are AVIARY_RUNTIME_TOKENS (default data/runtime-tokens.json).`);
}

const runtimeIdOf = (agent) =>
  !agent ? undefined : (agent.kind ?? "dsh") === "dsh" ? `dsh-${agent.id}` : (agent.runtimeId ?? `${agent.kind ?? "runtime"}-${agent.id}`);

switch (command) {
  case "people": {
    const state = controlPlane.snapshot();
    for (const principal of state.principals.filter((entry) => entry.kind === "user")) {
      const grants = state.grants.filter((grant) => grant.principalId === principal.id);
      console.log(personLine(principal, grants));
    }
    break;
  }
  case "agents": {
    for (const agent of fleetAgents()) console.log(`${agent.id}\t${agent.name}\t${agent.kind ?? "dsh"}`);
    break;
  }
  case "grants": {
    const userId = value("--user");
    if (!userId) fail("--user is required");
    const principal = controlPlane.findById(userId);
    if (!principal) fail(`no such principal: ${userId}`);
    const grants = controlPlane.snapshot().grants.filter((grant) => grant.principalId === userId);
    for (const grant of grants) console.log(`${grant.agentId}\t${grant.caps.join(",")}`);
    break;
  }
  case "add-person": {
    const id = value("--id");
    const name = value("--name");
    if (!id || !name) fail("--id and --name are required");
    const email = value("--email");
    if (controlPlane.findById(id)) fail(`principal already exists: ${id}`);
    if (email && controlPlane.findByEmail(email)) fail(`email already belongs to another principal: ${email}`);
    const { principal } = controlPlane.addPrincipal({
      id,
      displayName: name,
      ...(email ? { email } : {}),
      ...(email ? { emailVerified: has("--verified") } : {}),
      role: value("--role") === "admin" ? "admin" : "member",
    });
    controlPlane.audit("person.create", actor, principal.id, { role: principal.role });
    console.log(`created ${personLine(principal, [])}`);
    break;
  }
  case "update-person": {
    const id = value("--id");
    if (!id) fail("--id is required");
    const patch = {};
    if (value("--name") !== undefined) patch.displayName = value("--name");
    if (value("--email") !== undefined) patch.email = value("--email");
    if (has("--verified")) patch.emailVerified = true;
    if (has("--unverified")) patch.emailVerified = false;
    if (value("--role") !== undefined) patch.role = value("--role") === "admin" ? "admin" : "member";
    if (value("--status") !== undefined) patch.status = value("--status") === "disabled" ? "disabled" : "active";
    if (Object.keys(patch).length === 0) fail("nothing to update");
    const updated = controlPlane.updatePrincipal(id, patch);
    if (!updated) fail(`no such principal: ${id}`);
    controlPlane.audit("person.update", actor, id, { fields: Object.keys(patch) });
    console.log(`updated ${personLine(updated, controlPlane.snapshot().grants.filter((g) => g.principalId === id))}`);
    break;
  }
  case "grant": {
    const agentId = value("--agent");
    const userId = value("--user");
    const caps = String(value("--caps") ?? "")
      .split(",")
      .map((cap) => cap.trim())
      .filter(Boolean);
    if (!agentId || !userId || caps.length === 0) fail("--agent, --user and --caps are required");
    if (!fleetAgents().some((agent) => agent.id === agentId)) fail(`no such agent: ${agentId}`);
    if (!controlPlane.findById(userId)) fail(`no such principal: ${userId}`);
    const grant = controlPlane.setGrant({ agentId, principalId: userId, caps, grantedBy: actor });
    console.log(`${grant.agentId}\t${grant.principalId}\t${grant.caps.join(",")}`);
    break;
  }
  case "revoke": {
    const agentId = value("--agent");
    const userId = value("--user");
    if (!agentId || !userId) fail("--agent and --user are required");
    const removed = controlPlane.removeGrant({ agentId, principalId: userId, grantedBy: actor });
    console.log(removed ? "removed" : "no such grant");
    break;
  }
  case "runtime-token": {
    const agentId = value("--agent");
    if (!agentId) fail("--agent is required");
    const agent = fleetAgents().find((entry) => entry.id === agentId);
    if (!agent) fail(`no such agent: ${agentId}`);
    const runtime = value("--runtime") ?? runtimeIdOf(agent);
    const { token, record } = issueToken({ agent: agentId, runtime });
    controlPlane.audit("runtime.token", actor, agentId, { runtime });
    console.log(`agent\t${record.agent}`);
    console.log(`runtime\t${record.runtime}`);
    console.log(`token\t${token}`);
    console.log("");
    console.log("Give the plugin bridge + token in its own config; the token is shown once.");
    break;
  }
  case "runtime-tokens": {
    for (const record of listTokens()) {
      console.log(
        `${record.agent}\t${record.runtime}\t${record.createdAt}\t${record.revokedAt ? `revoked ${record.revokedAt}` : "live"}`,
      );
    }
    break;
  }
  case "revoke-runtime-token": {
    const agentId = value("--agent");
    if (!agentId) fail("--agent is required");
    const count = revokeTokens(agentId);
    controlPlane.audit("runtime.token.revoke", actor, agentId, { count });
    console.log(count ? `revoked ${count}` : "no live token");
    break;
  }
  case undefined:
  case "help":
  case "--help":
    usage();
    break;
  default:
    fail(`unknown command: ${command}`);
}
