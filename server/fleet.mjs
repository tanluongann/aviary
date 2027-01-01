// The fleet roster is configuration, not code. Agents join and retire, and doing
// that must be a data edit — not a change to this bridge and a redeploy. The roster is read from
// `AVIARY_FLEET` or `fleet.json` beside this module, and re-read when the file changes, so an edit lands
// on the next request with no rebuild and no restart.
//
// A wrong roster is worse than no roster: a malformed file, a duplicate id, a port that is not a port, or
// a harness kind this bridge has no connector for all fail loudly at startup rather than quietly serving
// half a fleet. After a good load, a later broken edit keeps the last good roster and says so.

import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// The bridge runs on node, where `import.meta.url` is a file: URL. A test runner may load this module
// under another URL scheme; the default path only matters when nobody passed one, so fall back to the cwd.
const here = (() => {
  try {
    return dirname(fileURLToPath(import.meta.url));
  } catch {
    return process.cwd();
  }
})();

export const DEFAULT_FLEET = process.env.AVIARY_FLEET ?? join(here, "fleet.json");

const isSafeId = (id) => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id);
const isPort = (value) => Number.isInteger(value) && value > 0 && value < 65536;
const isHue = (value) => value === undefined || (Number.isInteger(value) && value >= 0 && value < 360);

/**
 * Validate a roster into `{ dsh, other }`. DSH entries carry their RPC and plugin ports; the other
 * entries name the runtime the bridge should build for them (aerie today).
 */
export function parseFleet(raw, source = "fleet.json") {
  let value;
  try {
    value = typeof raw === "string" ? JSON.parse(raw) : raw;
  } catch (error) {
    throw new Error(`${source}: not JSON (${error.message})`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${source}: the roster must be an object with "dsh" and "other"`);
  }
  const dsh = value.dsh ?? [];
  const other = value.other ?? [];
  if (!Array.isArray(dsh) || !Array.isArray(other)) throw new Error(`${source}: "dsh" and "other" must be arrays`);

  const seen = new Set();
  const identity = (agent, section) => {
    if (!isSafeId(agent?.id)) throw new Error(`${source}: a ${section} entry has a missing or unsafe id`);
    if (seen.has(agent.id)) throw new Error(`${source}: duplicate agent id "${agent.id}"`);
    seen.add(agent.id);
    if (typeof agent.name !== "string" || !agent.name.trim()) throw new Error(`${source}: agent "${agent.id}" needs a name`);
    if (!isHue(agent.hue)) throw new Error(`${source}: agent "${agent.id}" has a hue outside 0-359`);
  };

  for (const agent of dsh) {
    identity(agent, "dsh");
    if (agent.host !== undefined && (typeof agent.host !== "string" || !agent.host.trim())) {
      throw new Error(`${source}: dsh agent "${agent.id}" has a host that is not a name`);
    }
    // rpc and plugin are the legacy doors (the bridge dials them). A dial-out runtime omits both and
    // is served entirely through the channel it opens; if present they still have to be real ports.
    if (agent.rpc !== undefined && !isPort(agent.rpc)) throw new Error(`${source}: dsh agent "${agent.id}" has an invalid "rpc" port`);
    if (agent.plugin !== undefined && !isPort(agent.plugin)) throw new Error(`${source}: dsh agent "${agent.id}" has an invalid "plugin" port`);
  }
  for (const agent of other) {
    identity(agent, "other");
    if (agent.kind !== "aerie") {
      throw new Error(`${source}: agent "${agent.id}" has kind "${agent.kind}", which this bridge has no connector for`);
    }
    for (const key of ["runtimeId", "host", "instance"]) {
      if (typeof agent[key] !== "string" || !agent[key].trim()) {
        throw new Error(`${source}: agent "${agent.id}" needs "${key}"`);
      }
    }
    // the old reach-in address is optional now; a roster that still carries it is still a valid roster
    for (const key of ["endpoint", "sshHost"]) {
      if (agent[key] !== undefined && (typeof agent[key] !== "string" || !agent[key].trim())) {
        throw new Error(`${source}: agent "${agent.id}" has an invalid "${key}"`);
      }
    }
    if (agent.plugin !== undefined && !isPort(agent.plugin)) throw new Error(`${source}: agent "${agent.id}" has an invalid "plugin" port`);
  }
  return { dsh, other };
}

export function loadFleet(path = DEFAULT_FLEET) {
  return parseFleet(readFileSync(path, "utf8"), path);
}

let cache = { key: null, value: null };

/**
 * The control plane's enrolled runtimes are merged over the file roster at request time. The file stays
 * the seed/DR-export; an enrollment never edits it (SPEC §3.7, docs/MULTI-USER §4).
 */
let overlay = () => [];

export function setFleetOverlay(provider) {
  overlay = typeof provider === "function" ? provider : () => [];
}

const withOverlay = (base) => {
  let extra;
  try {
    extra = overlay();
  } catch {
    return base;
  }
  if (!Array.isArray(extra) || extra.length === 0) return base;
  const seen = new Set(base.dsh.map((agent) => agent.id));
  const dsh = [...base.dsh, ...extra.filter((agent) => agent && typeof agent.id === "string" && !seen.has(agent.id))];
  return dsh.length === base.dsh.length ? base : { ...base, dsh };
};

let nameProvider = () => ({});

/** Console renames of deployment roster agents; the roster file remains the deployment's config. */
export function setAgentNameOverrides(provider) {
  nameProvider = typeof provider === "function" ? provider : () => ({});
}

const withNames = (roster) => {
  let names;
  try {
    names = nameProvider();
  } catch {
    return roster;
  }
  if (!names || typeof names !== "object" || Object.keys(names).length === 0) return roster;
  const apply = (agent) =>
    agent && typeof names[agent.id] === "string" && names[agent.id].trim()
      ? { ...agent, name: names[agent.id] }
      : agent;
  const dsh = roster.dsh.map(apply);
  const other = roster.other.map(apply);
  let changed = false;
  for (let index = 0; index < dsh.length; index += 1) {
    if (dsh[index] !== roster.dsh[index]) changed = true;
  }
  for (let index = 0; index < other.length; index += 1) {
    if (other[index] !== roster.other[index]) changed = true;
  }
  return changed ? { ...roster, dsh, other } : roster;
};

let hiddenProvider = () => [];

/**
 * Agents disabled in the console (deployment roster or registry) are hidden from the live roster:
 * the client tree, readiness, plugin calls and the runtime channel all agree they are not there.
 * `fleetAll()` still sees them so the admin console and the lifecycle routes can manage them.
 */
export function setHiddenAgents(provider) {
  hiddenProvider = typeof provider === "function" ? provider : () => [];
}

const withoutHidden = (roster) => {
  let ids;
  try {
    ids = hiddenProvider();
  } catch {
    return roster;
  }
  const hidden = ids instanceof Set ? ids : new Set(Array.isArray(ids) ? ids : []);
  if (hidden.size === 0) return roster;
  const dsh = roster.dsh.filter((agent) => !hidden.has(agent.id));
  const other = roster.other.filter((agent) => !hidden.has(agent.id));
  return dsh.length === roster.dsh.length && other.length === roster.other.length
    ? roster
    : { ...roster, dsh, other };
};

/** The roster, re-read when the file changes — retiring an agent is an edit, not a deploy. */
function fullFleet(path = DEFAULT_FLEET) {
  let key;
  try {
    const stat = statSync(path);
    key = `${path}:${stat.mtimeMs}:${stat.size}`;
  } catch (error) {
    if (cache.value) return withOverlay(cache.value);
    throw new Error(
      `${path}: cannot read the fleet roster (${error.code ?? error.message}) — set AVIARY_FLEET to a roster file; ` +
        `server/fleet.example.json shows the shape`,
    );
  }
  if (cache.key === key && cache.value) return withOverlay(cache.value);
  try {
    const value = loadFleet(path);
    cache = { key, value };
    return withOverlay(value);
  } catch (error) {
    if (!cache.value) throw error;
    // keep serving the last good fleet, and do not retry the same broken bytes on every request
    console.warn(`aviary: keeping the last good fleet roster — ${error.message}`);
    cache = { key, value: cache.value };
    return withOverlay(cache.value);
  }
}

/** The live roster: the file plus enrolled runtimes, minus agents disabled in the console. */
export function fleet(path = DEFAULT_FLEET) {
  return withoutHidden(withNames(fullFleet(path)));
}

/** The complete roster including disabled agents, for administration and lifecycle decisions. */
export function fleetAll(path = DEFAULT_FLEET) {
  return withNames(fullFleet(path));
}
