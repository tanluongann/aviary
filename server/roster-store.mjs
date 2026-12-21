// The agent roster: public, agent-readable introductions — what an agent is, what it can do, its
// skills and expertise. This is deliberately NOT the agent's private memory or persona file: it is
// the directory Aviary returns to peers and shows in the admin console.
//
// JSON beside the other deployment stores, atomic writes, 0600. The deployment config owns it (the
// agent ids/names come from the roster/registry; env AVIARY_ROSTER overrides the path).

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

export const DEFAULT_ROSTER_PATH = process.env.AVIARY_ROSTER ?? join(DATA, "roster.json");
const MAX_LIST = 40;
const MAX_ITEM = 80;
const MAX_ROLE = 120;
const MAX_INTRO = 2000;

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const bad = (message) => {
  throw new Error(`roster: ${message}`);
};

export function cleanList(value, field = "list") {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) bad(`${field} must be an array`);
  const out = [];
  const seen = new Set();
  for (const item of value) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().replace(/\s+/g, " ").slice(0, MAX_ITEM);
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
    if (out.length >= MAX_LIST) break;
  }
  return out;
}

export function normalizeProfile(input, id) {
  if (!isObject(input)) bad("a profile must be an object");
  const profile = {
    id,
    role: typeof input.role === "string" ? input.role.trim().replace(/\s+/g, " ").slice(0, MAX_ROLE) : "",
    introduction:
      typeof input.introduction === "string" ? input.introduction.trim().slice(0, MAX_INTRO) : "",
    skills: cleanList(input.skills, "skills") ?? [],
    expertise: cleanList(input.expertise, "expertise") ?? [],
  };
  if (typeof input.updatedAt === "string" && Number.isFinite(Date.parse(input.updatedAt))) {
    profile.updatedAt = new Date(Date.parse(input.updatedAt)).toISOString();
  }
  return profile;
}

const empty = () => ({ version: 1, agents: {} });

export function createRosterStore({ storePath = DEFAULT_ROSTER_PATH, now = () => Date.now() } = {}) {
  const read = () => {
    try {
      const raw = JSON.parse(readFileSync(storePath, "utf8"));
      const agents = {};
      if (isObject(raw?.agents)) {
        for (const [id, value] of Object.entries(raw.agents)) {
          try {
            agents[id] = normalizeProfile(value, id);
          } catch {
            /* one broken entry does not hide the rest */
          }
        }
      }
      return { version: 1, agents };
    } catch {
      return empty();
    }
  };
  const write = (state) => {
    mkdirSync(dirname(storePath), { recursive: true });
    const tmp = `${storePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, storePath);
  };
  // Read state once per mutation to avoid clobbering concurrent updates within this process.
  const snapshot = () => read();
  const get = (id) => read().agents[id];
  const update = (id, patch) => {
    const key = String(id ?? "").trim();
    if (!key) bad("an agent id is required");
    if (!isObject(patch)) bad("the patch must be an object");
    const state = read();
    const previous = state.agents[key] ?? { role: "", introduction: "", skills: [], expertise: [] };
    const next = normalizeProfile(
      {
        ...previous,
        ...("role" in patch ? { role: patch.role } : {}),
        ...("introduction" in patch ? { introduction: patch.introduction } : {}),
        ...("skills" in patch ? { skills: patch.skills } : {}),
        ...("expertise" in patch ? { expertise: patch.expertise } : {}),
        updatedAt: new Date(now()).toISOString(),
      },
      key,
    );
    state.agents[key] = next;
    write(state);
    return next;
  };
  const remove = (id) => {
    const key = String(id ?? "").trim();
    if (!key) bad("an agent id is required");
    const state = read();
    if (!Object.hasOwn(state.agents, key)) return false;
    delete state.agents[key];
    write(state);
    return true;
  };
  const replaceAll = (profiles) => {
    if (!isObject(profiles)) bad("profiles must be an object keyed by agent id");
    const state = empty();
    for (const [id, value] of Object.entries(profiles)) {
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id)) bad(`unsafe agent id: ${id}`);
      state.agents[id] = normalizeProfile(value, id);
    }
    write(state);
    return state;
  };
  return { storePath, snapshot, get, update, remove, replaceAll };
}
