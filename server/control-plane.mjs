// The control plane's durable state: who exists, what they may touch, and who is signed in.
//
// JSON, not SQLite, for the first build: one file, atomic writes, 0600, no conversation content. The
// shape is deliberately the one a SQLite store would keep (principals, grants, sessions, audit), so the
// swap is mechanical when concurrency or querying needs it. The control plane owns identity; harnesses
// own sessions and transcripts (SPEC §2.7).

import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DATA = (() => {
  try {
    return fileURLToPath(new URL("../data/", import.meta.url));
  } catch {
    return join(process.cwd(), "data");
  }
})();

export const CAPABILITIES = ["read", "send", "decide", "admin"];
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const digest = (value) => createHash("sha256").update(value).digest("hex");
const iso = (millis) => new Date(millis).toISOString();
const clone = (value) => JSON.parse(JSON.stringify(value));

const emptyState = () => ({
  version: 1,
  workspace: { id: "default", name: "Aviary" },
  principals: [],
  grants: [],
  sessions: {},
  agents: [],
  agentStates: {},
  enrollments: [],
  runtimes: [],
});

const normalizeCaps = (caps) => {
  const list = Array.isArray(caps) ? caps : [];
  return [...new Set(list.filter((cap) => CAPABILITIES.includes(cap)))];
};

/**
 * A control plane over one JSON document. `now` and the paths are injectable so tests can use a temp
 * directory and a moving clock without touching the deployment's data.
 */
export function createControlPlane({
  storePath = process.env.AVIARY_CONTROL_PLANE ?? join(DATA, "control-plane.json"),
  auditPath = process.env.AVIARY_AUDIT ?? join(DATA, "audit.jsonl"),
  now = () => Date.now(),
} = {}) {
  const read = () => {
    try {
      const value = JSON.parse(readFileSync(storePath, "utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) return emptyState();
      return {
        version: 1,
        workspace: value.workspace ?? { id: "default", name: "Aviary" },
        principals: Array.isArray(value.principals) ? value.principals : [],
        grants: Array.isArray(value.grants) ? value.grants : [],
        sessions: value.sessions && typeof value.sessions === "object" ? value.sessions : {},
        agents: Array.isArray(value.agents) ? value.agents : [],
        agentStates:
          value.agentStates && typeof value.agentStates === "object" && !Array.isArray(value.agentStates)
            ? value.agentStates
            : {},
        enrollments: Array.isArray(value.enrollments) ? value.enrollments : [],
        runtimes: Array.isArray(value.runtimes) ? value.runtimes : [],
        ...(value.bootstrap ? { bootstrap: value.bootstrap } : {}),
      };
    } catch {
      return emptyState();
    }
  };

  const write = (state) => {
    mkdirSync(dirname(storePath), { recursive: true });
    const tmp = `${storePath}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600 });
    renameSync(tmp, storePath);
  };

  const lastAuditHash = () => {
    try {
      const lines = readFileSync(auditPath, "utf8").split("\n").filter(Boolean);
      const last = lines[lines.length - 1];
      return last ? String(JSON.parse(last).hash ?? "") : "";
    } catch {
      return "";
    }
  };

  /** Append-only and hash-chained; a failed audit write is loud but must not break the action itself. */
  const audit = (action, actor, target, meta = {}) => {
    try {
      const ts = iso(now());
      const prev = lastAuditHash();
      const rawActor = String(actor ?? "");
      // External operator actors are `operator:<id>@<homeBridge>#<homeAgent>`; the structured fields
      // make every audit line attributable without changing the stored actor string or call sites.
      const operator = /^operator:([^@#]+)(?:@([^#]+))?(?:#(.+))?$/.exec(rawActor);
      const actorFields = operator
        ? {
            actorType: "operator",
            actorId: operator[1],
            ...(operator[2] ? { homeBridge: operator[2] } : {}),
            ...(operator[3] ? { homeAgent: operator[3] } : {}),
          }
        : {};
      const event = { ts, actor: rawActor, ...actorFields, action, target, meta, prev };
      const hash = digest(JSON.stringify(event));
      mkdirSync(dirname(auditPath), { recursive: true });
      appendFileSync(auditPath, `${JSON.stringify({ ...event, hash })}\n`, { mode: 0o600 });
    } catch (error) {
      console.warn(`aviary: audit write failed — ${error.message}`);
    }
  };

  /** First boot: one admin, the additional seeded people, and a grant for every agent. */
  const bootstrap = ({ agents = [], admin, users = [] }) => {
    const state = read();
    const first = !state.bootstrap;
    let principal = state.principals.find((entry) => entry.id === admin.id);
    let changed = false;
    const extra = [];

    if (!principal) {
      principal = {
        id: String(admin.id),
        kind: "user",
        displayName: String(admin.name || admin.id).slice(0, 200),
        ...(admin.email ? { email: String(admin.email).toLowerCase(), emailVerified: admin.emailVerified !== false } : {}),
        ...(admin.avatar ? { avatar: String(admin.avatar) } : {}),
        role: admin.role === "member" ? "member" : "admin",
        status: "active",
        createdAt: iso(now()),
      };
      state.principals.push(principal);
      changed = true;
    }

    if (first) {
      for (const agentId of agents) {
        if (!agentId) continue;
        if (state.grants.some((grant) => grant.agentId === agentId && grant.principalId === principal.id)) continue;
        state.grants.push({
          agentId,
          principalId: principal.id,
          caps: [...CAPABILITIES],
          grantedAt: iso(now()),
          grantedBy: "bootstrap",
        });
        changed = true;
      }
      for (const user of users) {
        if (!user?.id || user.id === principal.id) continue;
        if (state.principals.some((entry) => entry.id === user.id)) continue;
        const member = {
          id: String(user.id),
          kind: "user",
          displayName: String(user.name || user.id).slice(0, 200),
          ...(user.email ? { email: String(user.email).toLowerCase(), emailVerified: user.emailVerified === true } : {}),
          ...(user.avatar ? { avatar: String(user.avatar) } : {}),
          role: user.role === "admin" ? "admin" : "member",
          status: user.status === "disabled" ? "disabled" : "active",
          createdAt: iso(now()),
        };
        state.principals.push(member);
        extra.push(member);
        changed = true;
      }
      state.bootstrap = { at: iso(now()), adminId: principal.id };
      changed = true;
    }

    if (changed) write(state);
    if (first) {
      audit("bootstrap.admin", principal.id, "workspace", { agents: agents.length });
      for (const member of extra) audit("bootstrap.user", principal.id, member.id, { role: member.role });
    }
    return { created: first, admin: principal, users: extra };
  };

  const adminPrincipal = () => {
    const state = read();
    const adminId = state.bootstrap?.adminId;
    return adminId ? state.principals.find((entry) => entry.id === adminId) : undefined;
  };

  const findById = (principalId) => read().principals.find((entry) => entry.id === principalId);

  const findBySubject = (issuer, subject) =>
    read().principals.find((entry) => entry.issuer === issuer && entry.subject === subject);

  const findByEmail = (email) => {
    const wanted = String(email ?? "").toLowerCase();
    if (!wanted) return undefined;
    return read().principals.find((entry) => String(entry.email ?? "").toLowerCase() === wanted);
  };

  const addPrincipal = (input) => {
    const state = read();
    const id = String(input?.id ?? "").trim();
    if (!id) throw new Error("a principal needs an id");
    const existing = state.principals.find((entry) => entry.id === id);
    if (existing) return { principal: existing, created: false };
    const principal = {
      id,
      kind: input.kind === "agent" ? "agent" : "user",
      displayName: String(input.displayName || id).slice(0, 200),
      ...(input.email ? { email: String(input.email).toLowerCase(), emailVerified: input.emailVerified === true } : {}),
      ...(input.avatar ? { avatar: String(input.avatar) } : {}),
      role: input.role === "admin" ? "admin" : "member",
      status: input.status === "disabled" ? "disabled" : "active",
      ...(input.issuer ? { issuer: String(input.issuer) } : {}),
      ...(input.subject ? { subject: String(input.subject) } : {}),
      createdAt: iso(now()),
    };
    state.principals.push(principal);
    write(state);
    return { principal, created: true };
  };

  const addGrant = ({ agentId, principalId, caps, grantedBy = "admin" }) => {
    const state = read();
    const clean = normalizeCaps(caps);
    const wanted = clean.length ? clean : ["read"];
    let grant = state.grants.find((entry) => entry.agentId === agentId && entry.principalId === principalId);
    if (grant) {
      grant.caps = [...new Set([...(grant.caps ?? []), ...wanted])];
    } else {
      grant = { agentId, principalId, caps: wanted, grantedAt: iso(now()), grantedBy };
      state.grants.push(grant);
    }
    write(state);
    audit("grant.upsert", grantedBy, agentId, { principalId, caps: grant.caps });
    return grant;
  };

  const updatePrincipal = (principalId, patch = {}) => {
    const state = read();
    const principal = state.principals.find((entry) => entry.id === principalId);
    if (!principal) return undefined;
    let changed = false;

    if (patch.displayName !== undefined) {
      const name = String(patch.displayName).trim();
      if (!name) throw new Error("a display name is required");
      principal.displayName = name.slice(0, 200);
      changed = true;
    }
    if (patch.email !== undefined) {
      const email = String(patch.email).trim().toLowerCase();
      if (
        email &&
        state.principals.some(
          (entry) => entry.id !== principalId && String(entry.email ?? "").toLowerCase() === email,
        )
      ) {
        throw new Error("that email belongs to another principal");
      }
      if (email) {
        principal.email = email;
        // a changed address is not verified until an admin (or the IdP) says so
        principal.emailVerified = patch.emailVerified === true;
      } else {
        delete principal.email;
        delete principal.emailVerified;
      }
      changed = true;
    } else if (patch.emailVerified !== undefined) {
      principal.emailVerified = Boolean(patch.emailVerified);
      changed = true;
    }
    if (patch.role !== undefined) {
      principal.role = patch.role === "admin" ? "admin" : "member";
      changed = true;
    }
    if (patch.status !== undefined) {
      principal.status = patch.status === "disabled" ? "disabled" : "active";
      changed = true;
    }
    if (changed) write(state);
    return principal;
  };

  /** Active tenant admins, human or agent (a disabled agent is suspended and does not count). */
  const activeAdminCount = (state) => {
    const disabled = new Set([
      ...state.agents.filter((agent) => agent.status === "disabled").map((agent) => agent.id),
      ...Object.entries(state.agentStates ?? {})
        .filter(([, entry]) => entry?.status === "disabled")
        .map(([id]) => id),
    ]);
    return state.principals.filter((entry) => {
      if (entry.role !== "admin" || entry.status !== "active") return false;
      if (entry.kind === "user") return true;
      return entry.kind === "agent" && !disabled.has(entry.id);
    }).length;
  };

  /** Delete a person, their grants and their sessions; the last active admin cannot be removed. */
  const removePerson = ({ principalId, actor = "admin" }) => {
    const state = read();
    const index = state.principals.findIndex((entry) => entry.id === principalId && entry.kind === "user");
    if (index < 0) throw Object.assign(new Error("no such person"), { status: 404 });
    const person = state.principals[index];
    if (person.role === "admin" && person.status === "active" && activeAdminCount(state) <= 1) {
      throw Object.assign(new Error("this is the last active admin"), { status: 400 });
    }
    state.principals.splice(index, 1);
    state.grants = state.grants.filter((grant) => grant.principalId !== principalId);
    for (const [key, session] of Object.entries(state.sessions)) {
      if (session?.principalId === principalId) delete state.sessions[key];
    }
    write(state);
    audit("person.remove", String(actor), principalId, { role: person.role });
    return { removed: true, id: principalId, person };
  };

  /** Remember when an admin last sent this person a sign-in link (never the link itself). */
  const markInvited = (principalId, at = iso(now())) => {
    const state = read();
    const principal = state.principals.find((entry) => entry.id === principalId && entry.kind === "user");
    if (!principal) return undefined;
    principal.invitedAt = at;
    write(state);
    return principal;
  };

  const setGrant = ({ agentId, principalId, caps, grantedBy = "admin" }) => {
    const state = read();
    if (!agentId) throw new Error("an agent is required");
    if (!state.principals.some((entry) => entry.id === principalId)) throw new Error("no such principal");
    const clean = normalizeCaps(caps);
    const index = state.grants.findIndex(
      (entry) => entry.agentId === agentId && entry.principalId === principalId,
    );

    if (clean.length === 0) {
      if (index < 0) return undefined;
      state.grants.splice(index, 1);
      write(state);
      audit("grant.remove", grantedBy, agentId, { principalId });
      return undefined;
    }

    let grant;
    if (index >= 0) {
      grant = state.grants[index];
      grant.caps = clean;
      grant.grantedBy = grantedBy;
      grant.grantedAt = iso(now());
    } else {
      grant = { agentId, principalId, caps: clean, grantedAt: iso(now()), grantedBy };
      state.grants.push(grant);
    }
    write(state);
    audit("grant.set", grantedBy, agentId, { principalId, caps: clean });
    return grant;
  };

  const removeGrant = ({ agentId, principalId, grantedBy = "admin" }) => {
    const state = read();
    const index = state.grants.findIndex(
      (entry) => entry.agentId === agentId && entry.principalId === principalId,
    );
    if (index < 0) return false;
    state.grants.splice(index, 1);
    write(state);
    audit("grant.remove", grantedBy, agentId, { principalId });
    return true;
  };

  const publicRuntime = (runtime) => ({
    id: runtime.id,
    status: runtime.status,
    kind: runtime.kind,
    host: runtime.host,
    instance: runtime.instance,
    port: runtime.port,
    rpc: runtime.rpc,
    profile: runtime.profile,
    capabilities: Array.isArray(runtime.capabilities) ? runtime.capabilities : [],
    createdAt: runtime.createdAt,
    ...(runtime.acceptedAt ? { acceptedAt: runtime.acceptedAt } : {}),
    ...(runtime.requiresApproval ? { requiresApproval: true } : {}),
  });

  /** The admin creates an agent before any runtime exists; it is a principal and a tree identity too. */
  const createAgent = ({ id, name, hue, createdBy = "admin" }) => {
    const state = read();
    const agentId = String(id ?? "").trim().toLowerCase();
    const agentName = String(name ?? "").trim();
    if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(agentId)) {
      throw Object.assign(new Error("agent id must be a short slug (a-z, 0-9, . _ -)"), { status: 400 });
    }
    if (!agentName) throw Object.assign(new Error("an agent needs a name"), { status: 400 });
    if (state.principals.some((entry) => entry.id === agentId)) {
      throw Object.assign(new Error("that id is already a principal"), { status: 409 });
    }
    if (Number.isInteger(hue) && (hue < 0 || hue > 359)) {
      throw Object.assign(new Error("hue must be 0-359"), { status: 400 });
    }
    const agent = {
      id: agentId,
      name: agentName.slice(0, 200),
      ...(Number.isInteger(hue) ? { hue } : {}),
      status: "active",
      createdAt: iso(now()),
      createdBy: String(createdBy),
    };
    state.agents.push(agent);
    state.principals.push({
      id: agentId,
      kind: "agent",
      displayName: agent.name,
      role: "member",
      status: "active",
      createdAt: iso(now()),
    });
    write(state);
    audit("agent.create", String(createdBy), agentId, {});
    return agent;
  };

  /**
   * An admin agent is an agent principal holding the deployment `admin` role — the same role a human
   * administrator holds, with the same powers. Every agent can carry it: a registry agent created in
   * the console, an agent declared by the deployment roster, or a deployment admin token account. A
   * deployment agent has no registry record here, so its principal is created the first time an
   * administrator toggles the bit; the deployment roster stays untouched.
   */
  const isAgentAdmin = (state, agentId) => {
    if (state.agentStates?.[agentId]?.removed) return false;
    const principal = state.principals.find((entry) => entry.id === agentId && entry.kind === "agent");
    return agentStatusIn(state, agentId) === "active" && principal?.status === "active" && principal.role === "admin";
  };

  /** The console's admin bit, or undefined when this id has never had a principal recorded here. */
  const agentAdmin = (agentId) => {
    const state = read();
    if (state.agentStates?.[agentId]?.removed) return undefined;
    const principal = state.principals.find((entry) => entry.id === agentId && entry.kind === "agent");
    return principal
      ? agentStatusIn(state, agentId) === "active" && principal.status === "active" && principal.role === "admin"
      : undefined;
  };

  /** Grant or revoke an agent's admin role; the audit line names who decided. */
  const setAgentAdmin = ({ agentId, admin, actor = "admin", allowExternal = false, name }) => {
    const state = read();
    if (state.agentStates?.[agentId]?.removed) throw Object.assign(new Error("no such agent"), { status: 404 });
    const agent = state.agents.find((entry) => entry.id === agentId);
    if (!agent && !allowExternal) throw Object.assign(new Error("no such agent"), { status: 404 });
    let principal = state.principals.find((entry) => entry.id === agentId && entry.kind === "agent");
    const next = admin === true;
    if (!principal) {
      principal = {
        id: agentId,
        kind: "agent",
        displayName: String(name || agent?.name || agentId).slice(0, 200),
        role: next ? "admin" : "member",
        status: "active",
        createdAt: iso(now()),
      };
      state.principals.push(principal);
      write(state);
      audit(next ? "agent.admin.grant" : "agent.admin.revoke", String(actor), agentId, {});
      const summary = agent ? { ...agent, admin: next } : { id: agentId, ...(name ? { name } : {}), admin: next };
      return { agent: summary, changed: true };
    }
    const changed = (principal.role === "admin") !== next;
    if (
      changed &&
      !next &&
      principal.role === "admin" &&
      principal.status === "active" &&
      agentStatusIn(state, agentId) === "active" &&
      activeAdminCount(state) <= 1
    ) {
      throw Object.assign(new Error("this is the last active admin"), { status: 400 });
    }
    if (changed) {
      principal.role = next ? "admin" : "member";
      write(state);
      audit(next ? "agent.admin.grant" : "agent.admin.revoke", String(actor), agentId, {});
    }
    const summary = agent ? { ...agent, admin: next } : { id: agentId, ...(name ? { name } : {}), admin: next };
    return { agent: summary, changed };
  };

  /**
   * Rename an agent. Registry agents carry their own name; deployment roster agents keep a console
   * override in `agentStates` (the roster file stays deployment configuration, never edited here).
   */
  const setAgentName = ({ agentId, name, actor = "admin", allowExternal = false }) => {
    const state = read();
    const clean = String(name ?? "").trim();
    if (!clean) throw Object.assign(new Error("a name is required"), { status: 400 });
    if (clean.length > 200) throw Object.assign(new Error("the name is too long"), { status: 400 });
    if (state.agentStates?.[agentId]?.removed) throw Object.assign(new Error("no such agent"), { status: 404 });
    const agent = state.agents.find((entry) => entry.id === agentId);
    if (agent) {
      if (agent.name === clean) return { agent: { ...agent, name: clean, admin: isAgentAdmin(state, agentId) }, changed: false };
      const previous = agent.name;
      agent.name = clean;
      const principal = state.principals.find((entry) => entry.id === agentId && entry.kind === "agent");
      if (principal) principal.displayName = clean;
      write(state);
      audit("agent.rename", String(actor), agentId, { from: previous, to: clean });
      return { agent: { ...agent, admin: isAgentAdmin(state, agentId) }, changed: true };
    }
    if (!allowExternal) throw Object.assign(new Error("no such agent"), { status: 404 });
    const states = { ...(state.agentStates ?? {}) };
    const existing = states[agentId] ?? {};
    if (existing.nameOverride === clean) {
      return { agent: { id: agentId, name: clean }, changed: false };
    }
    states[agentId] = { ...existing, nameOverride: clean, nameUpdatedAt: iso(now()), nameUpdatedBy: String(actor) };
    state.agentStates = states;
    write(state);
    audit("agent.rename", String(actor), agentId, { from: existing.nameOverride ?? null, to: clean });
    return { agent: { id: agentId, name: clean, ...(existing.status ? { status: existing.status } : {}) }, changed: true };
  };

  /** Display-name overrides for deployment roster agents, keyed by agent id. */
  const agentNameOverrides = () => {
    const state = read();
    const names = {};
    for (const [id, entry] of Object.entries(state.agentStates ?? {})) {
      if (entry?.removed) continue;
      if (typeof entry?.nameOverride === "string" && entry.nameOverride.trim()) names[id] = entry.nameOverride;
    }
    return names;
  };

  /** Lifecycle status: registry rows carry it on the agent; deployment/roster ids keep an override here. */
  const agentStatusIn = (state, agentId) => {
    const agent = state.agents.find((entry) => entry.id === agentId);
    if (agent) return agent.status === "disabled" ? "disabled" : "active";
    return state.agentStates?.[agentId]?.status === "disabled" ? "disabled" : "active";
  };

  const agentStatus = (agentId) => agentStatusIn(read(), agentId);

  /** Whether a deployment-managed account was removed from the console (tombstone it cannot return from). */
  const agentRemoved = (agentId) => read().agentStates?.[agentId]?.removed === true;

  const disabledAgentIds = () => {
    const state = read();
    const ids = state.agents.filter((agent) => agent.status === "disabled").map((agent) => agent.id);
    for (const [id, entry] of Object.entries(state.agentStates ?? {})) {
      if (entry?.status === "disabled") ids.push(id);
    }
    return [...new Set(ids)];
  };

  /** Disable or re-enable an agent; disabling suspends it without deleting its identity. */
  const setAgentStatus = ({ agentId, status, actor = "admin", allowExternal = false, name }) => {
    const state = read();
    if (state.agentStates?.[agentId]?.removed) throw Object.assign(new Error("no such agent"), { status: 404 });
    const next = status === "disabled" ? "disabled" : "active";
    const agent = state.agents.find((entry) => entry.id === agentId);
    if (!agent && !allowExternal) throw Object.assign(new Error("no such agent"), { status: 404 });
    if (next === "disabled" && agentStatusIn(state, agentId) === "active") {
      const principal = state.principals.find((entry) => entry.id === agentId && entry.kind === "agent");
      if (principal?.role === "admin" && principal.status === "active" && activeAdminCount(state) <= 1) {
        throw Object.assign(new Error("this is the last active admin"), { status: 400 });
      }
    }
    if (agent) {
      const changed = agent.status !== next;
      if (changed) {
        agent.status = next;
        for (const principal of state.principals) {
          if (principal.id === agentId && principal.kind === "agent") principal.status = next;
        }
        write(state);
        audit(next === "disabled" ? "agent.disable" : "agent.enable", String(actor), agentId, {});
      }
      return { agent: { ...agent }, status: next, changed };
    }
    const previous = agentStatusIn(state, agentId);
    const changed = previous !== next;
    if (changed) {
      const states = { ...(state.agentStates ?? {}) };
      if (next === "disabled") {
        states[agentId] = {
          ...(states[agentId] ?? {}),
          status: "disabled",
          updatedAt: iso(now()),
          updatedBy: String(actor),
        };
      } else if (states[agentId]) {
        const entry = { ...states[agentId] };
        delete entry.status;
        delete entry.updatedAt;
        delete entry.updatedBy;
        if (Object.keys(entry).length > 0) states[agentId] = entry;
        else delete states[agentId];
      }
      state.agentStates = states;
      write(state);
      audit(next === "disabled" ? "agent.disable" : "agent.enable", String(actor), agentId, {});
    }
    return {
      agent: { id: agentId, ...(name ? { name } : {}), status: next },
      status: next,
      changed,
    };
  };

  /**
   * Remove a deployment admin token account from Aviary. The deployment still names its token hash in
   * the environment, so the control plane records a tombstone that hides the account everywhere and
   * refuses the token; there is no restore from the console. The registry removal path is separate.
   */
  const removeDeploymentAccount = ({ agentId, actor = "admin", name }) => {
    const state = read();
    if (state.agents.some((entry) => entry.id === agentId)) {
      throw Object.assign(new Error("this is a registry agent"), { status: 409 });
    }
    if (state.agentStates?.[agentId]?.removed) {
      throw Object.assign(new Error("no such deployment account"), { status: 404 });
    }
    const principal = state.principals.find((entry) => entry.id === agentId && entry.kind === "agent");
    if (
      principal?.role === "admin" &&
      principal.status === "active" &&
      agentStatusIn(state, agentId) === "active" &&
      activeAdminCount(state) <= 1
    ) {
      throw Object.assign(new Error("this is the last active admin"), { status: 400 });
    }
    const states = { ...(state.agentStates ?? {}) };
    states[agentId] = {
      status: "disabled",
      removed: true,
      updatedAt: iso(now()),
      updatedBy: String(actor),
      ...(name ? { name: String(name).slice(0, 200) } : {}),
    };
    state.agentStates = states;
    state.principals = state.principals.filter((entry) => !(entry.id === agentId && entry.kind === "agent"));
    state.grants = state.grants.filter((grant) => grant.agentId !== agentId);
    state.runtimes = state.runtimes.filter((runtime) => runtime.agentId !== agentId);
    state.enrollments = state.enrollments.filter((enrollment) => enrollment.agentId !== agentId);
    write(state);
    audit("agent.remove", String(actor), agentId, { ...(name ? { name } : {}), managedBy: "deployment" });
    return { removed: true, id: agentId };
  };

  /** Delete a registry agent and everything the control plane holds for it (never a deployment id). */
  const removeAgent = ({ agentId, actor = "admin" }) => {
    const state = read();
    const index = state.agents.findIndex((entry) => entry.id === agentId);
    if (index < 0) throw Object.assign(new Error("no such registry agent"), { status: 404 });
    const principal = state.principals.find((entry) => entry.id === agentId && entry.kind === "agent");
    if (
      principal?.role === "admin" &&
      principal.status === "active" &&
      activeAdminCount(state) <= 1
    ) {
      throw Object.assign(new Error("this is the last active admin"), { status: 400 });
    }
    const [agent] = state.agents.splice(index, 1);
    state.principals = state.principals.filter((entry) => !(entry.id === agentId && entry.kind === "agent"));
    state.grants = state.grants.filter((grant) => grant.agentId !== agentId);
    state.runtimes = state.runtimes.filter((runtime) => runtime.agentId !== agentId);
    state.enrollments = state.enrollments.filter((enrollment) => enrollment.agentId !== agentId);
    if (state.agentStates) delete state.agentStates[agentId];
    write(state);
    audit("agent.remove", String(actor), agentId, { name: agent.name });
    return { removed: true, id: agentId, agent };
  };

  /** The human administrator an onboarding agent should announce itself to, if one exists. */
  const announceTarget = (state, enrollment) => {
    const findHuman = (id) => state.principals.find((entry) => entry.id === id && entry.kind === "user" && entry.status === "active");
    const creator = findHuman(enrollment?.createdBy);
    if (creator) return creator.id;
    const bootstrap = state.bootstrap?.adminId ? findHuman(state.bootstrap.adminId) : undefined;
    if (bootstrap) return bootstrap.id;
    return state.principals.find((entry) => entry.kind === "user" && entry.role === "admin" && entry.status === "active")?.id;
  };

  /** The latest onboarding link's public state (never its token): waiting, used, expired or revoked. */
  const latestEnrollment = (state, agentId) => {
    const entries = state.enrollments.filter((entry) => entry.agentId === agentId);
    if (entries.length === 0) return undefined;
    const latest = entries.reduce((newest, entry) =>
      String(entry.createdAt ?? "") > String(newest.createdAt ?? "") ? entry : newest,
    );
    let status = "ready";
    if (latest.revokedAt) status = "revoked";
    else if (latest.usedAt) status = "used";
    else if (Number(latest.expiresAt) <= now()) status = "expired";
    return {
      status,
      createdAt: latest.createdAt,
      expiresAt: latest.expiresAt,
      ...(latest.usedAt ? { usedAt: latest.usedAt } : {}),
    };
  };

  /** The admin's view: registry agents and every runtime they have reported. */
  const adminAgents = () => {
    const state = read();
    return {
      agents: state.agents.map((agent) => {
        const enrollment = latestEnrollment(state, agent.id);
        return {
          id: agent.id,
          name: agent.name,
          ...(agent.hue !== undefined ? { hue: agent.hue } : {}),
          status: agent.status,
          source: "registry",
          admin: isAgentAdmin(state, agent.id),
          runtimes: state.runtimes.filter((runtime) => runtime.agentId === agent.id).map(publicRuntime),
          ...(enrollment ? { enrollment } : {}),
        };
      }),
    };
  };

  /**
   * A one-time, short-lived enrollment token; old unused links for the same agent are revoked.
   * `requiresApproval` marks links created by an external operator: the claimed runtime lands
   * pending and only a human owner can accept it, so the operator never self-admits a runtime.
   */
  const createEnrollment = ({ agentId, createdBy = "admin", ttlMs = 60 * 60 * 1000, requiresApproval = false }) => {
    const state = read();
    const agent = state.agents.find((entry) => entry.id === agentId && entry.status === "active");
    if (!agent) throw Object.assign(new Error("no such active agent"), { status: 404 });
    const ttl = Number.isFinite(ttlMs) ? Math.min(Math.max(ttlMs, 5 * 60 * 1000), 24 * 60 * 60 * 1000) : 60 * 60 * 1000;
    const at = iso(now());
    for (const entry of state.enrollments) {
      if (entry.agentId === agentId && !entry.usedAt && !entry.revokedAt && Number(entry.expiresAt) > now()) {
        entry.revokedAt = at;
      }
    }
    const token = randomBytes(32).toString("base64url");
    const enrollment = {
      id: `enr_${randomBytes(9).toString("base64url")}`,
      agentId,
      tokenHash: digest(token),
      createdAt: at,
      expiresAt: now() + ttl,
      createdBy: String(createdBy),
      ...(requiresApproval ? { requiresApproval: true } : {}),
    };
    state.enrollments.push(enrollment);
    write(state);
    audit("agent.enrollment", String(createdBy), agentId, {
      expiresAt: iso(enrollment.expiresAt),
      ...(requiresApproval ? { requiresApproval: true } : {}),
    });
    return { token, enrollment: { id: enrollment.id, agentId, expiresAt: enrollment.expiresAt } };
  };

  /** Inspect an enrollment token without consuming it (onboarding page/status; no secrets). */
  const inspectEnrollment = ({ token } = {}) => {
    const state = read();
    const hash = digest(String(token ?? ""));
    const enrollment = state.enrollments.find((entry) => entry.tokenHash === hash);
    if (!enrollment) return { valid: false, status: "invalid" };
    const agent = state.agents.find((entry) => entry.id === enrollment.agentId);
    let status = "ready";
    if (enrollment.revokedAt) status = "revoked";
    else if (enrollment.usedAt) status = "used";
    else if (Number(enrollment.expiresAt) <= now()) status = "expired";
    else if (!agent || agent.status !== "active") status = "unavailable";
    const announce = announceTarget(state, enrollment);
    return {
      valid: status === "ready",
      status,
      ...(agent ? { agent: { id: agent.id, name: agent.name } } : {}),
      ...(announce ? { announce: { kind: "human", id: announce } } : {}),
      expiresAt: enrollment.expiresAt,
    };
  };

  /**
   * The runtime consumes its link: one pending runtime (or active when the onboarding link was minted
   * by an admin as the authorization), a hashed secret, and the reported endpoint. Ports are optional
   * for channel-only runtimes (reported as 0).
   */
  const consumeEnrollment = ({ token, runtime = {}, actor = "enrollment", activate = false }) => {
    const state = read();
    const hash = digest(String(token ?? ""));
    const enrollment = state.enrollments.find((entry) => entry.tokenHash === hash);
    if (!enrollment) throw Object.assign(new Error("this enrollment link is not valid"), { status: 400 });
    if (enrollment.usedAt) throw Object.assign(new Error("this enrollment link was already used"), { status: 409 });
    if (enrollment.revokedAt) throw Object.assign(new Error("this enrollment link was revoked"), { status: 409 });
    if (Number(enrollment.expiresAt) <= now()) {
      throw Object.assign(new Error("this enrollment link expired"), { status: 410 });
    }
    const agent = state.agents.find((entry) => entry.id === enrollment.agentId);
    if (!agent || agent.status !== "active") {
      throw Object.assign(new Error("this agent is not accepting runtimes"), { status: 409 });
    }
    if (state.runtimes.some((entry) => entry.agentId === agent.id && entry.status !== "disabled")) {
      throw Object.assign(new Error("this agent already has a runtime"), { status: 409 });
    }

    const id = String(runtime.id ?? `dsh-${agent.id}`).trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) {
      throw Object.assign(new Error("the runtime id is missing or unsafe"), { status: 400 });
    }
    // the DSH plugin calls itself `dsh-<profile>`; the agent id is that profile name, so sessions map
    if (id !== `dsh-${agent.id}`) {
      throw Object.assign(
        new Error(`this enrollment link belongs to ${agent.id}; the runtime reported ${id}`),
        { status: 400 },
      );
    }
    if (state.runtimes.some((entry) => entry.id === id)) {
      throw Object.assign(new Error("that runtime id is already registered"), { status: 409 });
    }
    const port = runtime.port === undefined || runtime.port === null || runtime.port === "" ? 0 : Number(runtime.port);
    const rpc = runtime.rpc === undefined || runtime.rpc === null || runtime.rpc === "" ? 0 : Number(runtime.rpc);
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw Object.assign(new Error("the plugin port must be 0-65535 (0 for a channel-only runtime)"), { status: 400 });
    }
    if (!Number.isInteger(rpc) || rpc < 0 || rpc > 65535) {
      throw Object.assign(new Error("the DSH RPC port must be 0-65535 (0 for a channel-only runtime)"), { status: 400 });
    }

    // a disabled runtime is replaced; two live runtimes of one agent would duplicate the tree row
    state.runtimes = state.runtimes.filter((entry) => entry.agentId !== agent.id);
    const secret = randomBytes(32).toString("base64url");
    const requiresApproval = enrollment.requiresApproval === true;
    const activated = activate === true && !requiresApproval;
    const row = {
      id,
      agentId: agent.id,
      kind: "dsh",
      host: String(runtime.host ?? (activated ? "channel" : "127.0.0.1")).slice(0, 200),
      instance: String(runtime.instance ?? (activated ? agent.id : "")).slice(0, 200),
      port,
      rpc,
      profile: agent.id,
      capabilities: Array.isArray(runtime.capabilities)
        ? runtime.capabilities.filter((cap) => typeof cap === "string").slice(0, 50).map((cap) => cap.slice(0, 64))
        : [],
      status: activated ? "active" : "pending",
      secretHash: digest(secret),
      createdAt: iso(now()),
      ...(activated ? { acceptedAt: iso(now()) } : {}),
      ...(requiresApproval ? { requiresApproval: true } : {}),
      enrolledBy: String(actor).slice(0, 200),
    };
    state.runtimes.push(row);
    enrollment.usedAt = iso(now());
    write(state);
    audit("runtime.enroll", agent.id, agent.id, {
      runtimeId: id,
      host: row.host,
      port,
      rpc,
      activated,
      ...(requiresApproval ? { requiresApproval: true } : {}),
    });
    const announce = announceTarget(state, enrollment);
    return {
      agent: { id: agent.id, name: agent.name },
      runtime: publicRuntime(row),
      secret,
      ...(requiresApproval ? { requiresApproval: true } : {}),
      ...(announce ? { announce: { kind: "human", id: announce } } : {}),
    };
  };

  const acceptRuntime = (runtimeId, actor = "admin") => {
    const state = read();
    const runtime = state.runtimes.find((entry) => entry.id === runtimeId);
    if (!runtime) throw Object.assign(new Error("no such runtime"), { status: 404 });
    if (runtime.status !== "pending") throw Object.assign(new Error("this runtime is not pending"), { status: 409 });
    runtime.status = "active";
    runtime.acceptedAt = iso(now());
    write(state);
    audit("runtime.accept", String(actor), runtime.agentId, { runtimeId });
    return publicRuntime(runtime);
  };

  const dismissRuntime = (runtimeId, actor = "admin") => {
    const state = read();
    const index = state.runtimes.findIndex((entry) => entry.id === runtimeId);
    if (index < 0) throw Object.assign(new Error("no such runtime"), { status: 404 });
    const [runtime] = state.runtimes.splice(index, 1);
    write(state);
    audit("runtime.dismiss", String(actor), runtime.agentId, { runtimeId });
    return true;
  };

  const disableRuntime = (runtimeId, actor = "admin") => {
    const state = read();
    const runtime = state.runtimes.find((entry) => entry.id === runtimeId);
    if (!runtime) throw Object.assign(new Error("no such runtime"), { status: 404 });
    runtime.status = "disabled";
    runtime.disabledAt = iso(now());
    write(state);
    audit("runtime.disable", String(actor), runtime.agentId, { runtimeId });
    return publicRuntime(runtime);
  };

  /** Active registry rows, in the shape the fleet overlay needs. */
  const activeRegistry = () => {
    const state = read();
    const byId = new Map(state.agents.filter((agent) => agent.status === "active").map((agent) => [agent.id, agent]));
    return state.runtimes
      .filter((runtime) => runtime.status === "active")
      .map((runtime) => {
        const agent = byId.get(runtime.agentId);
        return agent ? { agent, runtime } : undefined;
      })
      .filter(Boolean);
  };

  const bindSubject = (principalId, { issuer, subject, displayName, avatar }) => {
    const state = read();
    const principal = state.principals.find((entry) => entry.id === principalId);
    if (!principal) return undefined;
    if (
      state.principals.some(
        (entry) => entry.id !== principalId && entry.issuer === issuer && entry.subject === subject,
      )
    ) {
      throw new Error("this identity is already bound to another principal");
    }
    principal.issuer = issuer;
    principal.subject = subject;
    // the bootstrap's name wins; an IdP display name only fills an empty one
    if (displayName && !principal.displayName) principal.displayName = String(displayName).slice(0, 200);
    if (avatar && !principal.avatar) principal.avatar = String(avatar);
    write(state);
    return principal;
  };

  const can = (principal, agentId, cap) => {
    if (!principal || principal.status !== "active") return false;
    if (!CAPABILITIES.includes(cap)) return false;
    // the deployment admin may touch every agent, including ones created after the grant snapshot
    if (principal.role === "admin") return true;
    const grant = read().grants.find(
      (entry) => entry.agentId === agentId && entry.principalId === principal.id,
    );
    return Boolean(grant && Array.isArray(grant.caps) && grant.caps.includes(cap));
  };

  const visibleAgentIds = (principal, agentIds) => {
    if (!principal) return [];
    if (principal.role === "admin") return [...agentIds];
    return agentIds.filter((agentId) => can(principal, agentId, "read"));
  };

  const pruneSessions = (state) => {
    const at = now();
    let changed = false;
    for (const [key, session] of Object.entries(state.sessions)) {
      if (!session || Number(session.expiresAt) <= at) {
        delete state.sessions[key];
        changed = true;
      }
    }
    return changed;
  };

  const createSession = (principalId, { authTime = now(), ttlMs = SESSION_TTL_MS } = {}) => {
    const principal = findById(principalId);
    if (!principal || principal.status !== "active") throw new Error("no active principal to sign in");
    const state = read();
    pruneSessions(state);
    const secret = randomBytes(32).toString("base64url");
    const expiresAt = now() + ttlMs;
    state.sessions[digest(secret)] = { principalId, authTime, expiresAt };
    write(state);
    return { secret, expiresAt };
  };

  const principalBySession = (secret) => {
    if (!secret || typeof secret !== "string") return undefined;
    const key = digest(secret);
    const state = read();
    const session = state.sessions[key];
    if (!session) return undefined;
    if (Number(session.expiresAt) <= now()) {
      delete state.sessions[key];
      write(state);
      return undefined;
    }
    const principal = state.principals.find((entry) => entry.id === session.principalId);
    if (!principal || principal.status !== "active") return undefined;
    return principal;
  };

  const destroySession = (secret) => {
    if (!secret || typeof secret !== "string") return false;
    const state = read();
    const key = digest(secret);
    if (!state.sessions[key]) return false;
    delete state.sessions[key];
    write(state);
    return true;
  };

  /** A read-only copy for tests and future admin surfaces. */
  const snapshot = () => clone(read());

  return {
    storePath,
    auditPath,
    bootstrap,
    adminPrincipal,
    findById,
    findBySubject,
    findByEmail,
    addPrincipal,
    addGrant,
    updatePrincipal,
    removePerson,
    markInvited,
    setGrant,
    removeGrant,
    createAgent,
    setAgentName,
    agentNameOverrides,
    setAgentAdmin,
    agentAdmin,
    agentStatus,
    agentRemoved,
    disabledAgentIds,
    setAgentStatus,
    removeAgent,
    removeDeploymentAccount,
    adminAgents,
    createEnrollment,
    inspectEnrollment,
    consumeEnrollment,
    acceptRuntime,
    dismissRuntime,
    disableRuntime,
    activeRegistry,
    bindSubject,
    can,
    visibleAgentIds,
    createSession,
    principalBySession,
    destroySession,
    audit,
    snapshot,
  };
}
