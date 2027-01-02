// One process, two jobs: serve the built UI and answer the connector API from the same origin, so the
// browser never holds a harness credential and there is no CORS to get wrong (SPEC §3.6).
//
//   node server/app.mjs [port]        PORT env, default 4173
//
// What "a session's agent" means here: the plugin owns its profile's persisted store, so a session
// belongs to the agent the caller names. The bridge no longer walks `~/.dsh`, reads its logs, or mints
// an RPC grant; it reads the plugin's canonical list over the runtime channel.

import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { isSafeId, liveRows, mergeLiveRows, pluginFor, pluginPortOf as runtimePortOf } from "./dsh.mjs";
import { pageByMessages } from "./page.mjs";
import { fleet, fleetAll, setAgentNameOverrides, setFleetOverlay, setHiddenAgents } from "./fleet.mjs";
import { storedAvatar, storeAvatar } from "./avatar-store.mjs";
import { healthSummary } from "./health.mjs";
import { buildInfo } from "./build-info.mjs";
import { createSpeech } from "./speech.mjs";
import { extOfType, publicTheme } from "./theme.mjs";
import { normaliseTags, validateTags } from "./tags.mjs";
import { normaliseSchedules } from "./schedules.mjs";
import { normaliseVoice } from "./voice.mjs";
import { pushHiddenFor, sessionIsSensitive } from "./privacy.mjs";
import { connector as aerieConnector } from "./aerie.mjs";
import { channelPortFor, createRuntimeChannel, legacyEnabled } from "./runtime-channel.mjs";
import { CONTROL_PLANE_URL, CURRENT_USER, mergeAcks, mergeReads, readAcks, readPreferences, readReads, writePreferences } from "./user-store.mjs";
import { appendItem, createNote, deleteNote, getNote, listNotes, readArtifact, readAttachment, removeUserNotes, setNoteClosed, updateNote } from "./notes-store.mjs";
import { SESSION_TITLE_MAX, readSessionTitles, sessionTitleOf, setSessionTitle } from "./session-titles.mjs";
import { selfSession, selfSessionSummary } from "./self-sessions.mjs";
import { createControlPlane } from "./control-plane.mjs";
import { createPush } from "./push.mjs";
import { noticeFor } from "./push-notice.mjs";
import { createEventLog } from "./event-log.mjs";
import { createObjectStore } from "./object-store.mjs";
import { attachmentCacheIds, attachmentMimeOfName, bridgeEventAttachments, isInlineAttachmentMime, reusableLegacyAttachment } from "./attachment-cache.mjs";
import { createA2A } from "./a2a.mjs";
import { createDeviceAuth } from "./device-auth.mjs";
import { createA2APolicy } from "./a2a-policy.mjs";
import { createRosterStore } from "./roster-store.mjs";
import { buildDirectory } from "./a2a-directory.mjs";
import { buildAgentCard, decodeStandardSend, taskOf } from "./a2a-standard.mjs";
import {
  authenticateToken,
  issueToken,
  readDeploymentAdmins,
  revokeTokens,
  verifyToken as verifyRuntimeToken,
} from "./runtime-tokens.mjs";
import { onboardingGuide, onboardingPageHtml, onboardingPlan, readPluginBundle } from "./onboarding.mjs";
import {
  DEFAULT_EXPIRY_DAYS as OPERATOR_DEFAULT_EXPIRY_DAYS,
  MAX_EXPIRY_DAYS as OPERATOR_MAX_EXPIRY_DAYS,
  OPERATOR_SCOPES,
  authenticateOperatorToken,
  claimOperatorInvite,
  issueOperatorInvite,
  listOperators,
  revokeOperator,
  rotateOperatorToken,
  updateOperator,
} from "./operators.mjs";
import { createMailer, formatExpiry, minutesSetting } from "./mail.mjs";
import { adminGuide } from "./admin-guide.mjs";
import { createOidc, parseCookies, safeReturnTo, serializeCookie } from "./oidc.mjs";
import { zitadelFromEnv } from "./zitadel.mjs";
import { createAuth } from "./auth.mjs";
import { toNodeHandler, fromNodeHeaders } from "better-auth/node";

const PORT = Number(process.argv[2] ?? process.env.PORT ?? 4173);
/** The deployed commit/tag this origin runs, recorded by the deploy (see server/build-info.mjs). */
const BUILD = buildInfo();
// A reverse-proxied deployment binds loopback; the LAN/tailnet deployment keeps 0.0.0.0.
const HOST = String(process.env.AVIARY_HOST || "0.0.0.0");
const ROOT = fileURLToPath(new URL("../dist/", import.meta.url));
const PLUGIN_DIR = fileURLToPath(new URL("../harness-plugin/", import.meta.url));
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".mov": "video/quicktime",
  ".m4a": "audio/mp4",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".opus": "audio/ogg",
  ".woff2": "font/woff2",
};

// The one request that carries bytes is a voice note: 8 MiB decoded, about 11 MiB as base64 JSON.
const MAX_MESSAGE_BODY = 12 * 1024 * 1024;
// A cold session has to be loaded by the harness before it can take a message; that can take ~20 s.
// Stay under CloudFront's 60 s origin read timeout so the bridge's own answer reaches the client.
const SEND_TIMEOUT_MS = 50_000;

// M7 authentication. A human request carries an OIDC session cookie; the identity provider owns
// passwords, passkeys and OTP. `AVIARY_AUTH=off` is the loopback dev/test door and is refused in
// production, so a deployment cannot silently serve an unauthenticated fleet (docs/MULTI-USER.md).
const AUTH_MODE = resolveAuthMode();
const PUBLIC_URL = String(process.env.AVIARY_PUBLIC_URL || `http://127.0.0.1:${PORT}`).replace(/\/$/, "");
const SECURE_COOKIES = PUBLIC_URL.startsWith("https://");
const SESSION_COOKIE = SECURE_COOKIES ? "__Host-aviary_session" : "aviary_session";
const OIDC_COOKIE = SECURE_COOKIES ? "__Host-aviary_oidc" : "aviary_oidc";
const SESSION_MAX_AGE = 7 * 24 * 60 * 60;
const controlPlane = createControlPlane();
// ElevenLabs read-aloud is deployment configuration: without a key the bridge reports it disabled and
// the window falls back to the system voices. Audio is proxied, never stored.
const SPEECH = createSpeech();
setHiddenAgents(() => controlPlane.disabledAgentIds());
setAgentNameOverrides(() => controlPlane.agentNameOverrides());
// Sign-in links are delivered by SES when configured; without it they are returned to the admin to copy.
// The agent onboarding link lifetime is deployment configuration too (one hour by default).
const MAILER = createMailer();
if (String(process.env.AVIARY_EMAIL_BACKEND ?? "").trim() && !MAILER.enabled) {
  console.warn(`aviary: sign-in email is disabled — ${MAILER.reason}`);
}
const AGENT_ONBOARDING_TTL_MS =
  minutesSetting(process.env.AVIARY_AGENT_ONBOARDING_TTL_MINUTES, 60, 5, 24 * 60) * 60 * 1000;
// Deployment admin tokens: the deployment names token accounts by hash in the environment (or the
// legacy AVIARY_SERVICE_ACCOUNTS), so nothing in the configuration can authenticate anyone. Every
// agent's admin switch, including those accounts', lives in the console.
const DEPLOYMENT_ADMINS = readDeploymentAdmins();
// Native device sign-in: a browser-approved code mints a revocable bearer (only its hash is stored).
const DEVICE_AUTH = createDeviceAuth({ publicUrl: PUBLIC_URL });

/**
 * Whether an id already names a real agent or person: a human principal, a registry agent or an agent
 * of the deployment roster. A deployment admin token may have its own agent principal (created when
 * an administrator toggles its admin bit in the console), which is not a shadowed identity.
 */
function realAgentOrPersonId(id) {
  const state = controlPlane.snapshot();
  if (state.principals.some((entry) => entry.id === id && entry.kind === "user")) return true;
  if (state.agents.some((entry) => entry.id === id)) return true;
  try {
    const roster = fleetAll();
    return [...roster.dsh, ...roster.other].some((agent) => agent.id === id);
  } catch {
    return false;
  }
}

/** The deployment admin token accounts in force; removed, shadowing or disabled-at-auth accounts are not listed. */
function deploymentAdminAccounts() {
  return DEPLOYMENT_ADMINS
    .filter((account) => !realAgentOrPersonId(account.agent) && !controlPlane.agentRemoved(account.agent))
    .map(({ agent }) => ({ id: agent }));
}

/** Whether a deployment admin token account is an admin in force (console override wins). */
function deploymentTokenAdmin(id) {
  if (controlPlane.agentStatus(id) === "disabled") return false;
  return controlPlane.agentAdmin(id) ?? true;
}

/**
 * The record behind a bearer for the agent-side endpoints: a runtime token, or a deployment admin
 * token. Such an account has no runtime, so it must never be able to shadow a real agent — an id
 * that already names an agent or a person authenticates nothing here.
 */
function runtimeRecordFor(token) {
  const record = authenticateToken(token, { admins: DEPLOYMENT_ADMINS });
  if (!record) return undefined;
  if (record.admin && realAgentOrPersonId(record.agent)) {
    console.warn(`aviary: deployment admin token "${record.agent}" names an existing agent or person — its token is refused`);
    return undefined;
  }
  if (controlPlane.agentRemoved(record.agent)) return undefined;
  if (controlPlane.agentStatus(record.agent) === "disabled") return undefined;
  // An enrolled runtime that is still pending, disabled or awaiting owner approval is not live:
  // its token must not open runtime endpoints before the runtime is accepted.
  const enrolled = controlPlane.snapshot().runtimes.find(
    (runtime) => runtime.id === record.runtime && runtime.agentId === record.agent,
  );
  if (enrolled && enrolled.status !== "active") return undefined;
  return record;
}

/**
 * The administrator behind a bearer: a deployment admin token, or the runtime token of an agent
 * whose principal holds the admin role. Any other bearer names none, so an ordinary agent's token
 * never opens the administration API. An agent admin has the same powers as a human admin.
 */
function adminForToken(token) {
  const record = runtimeRecordFor(token);
  if (!record) return undefined;
  if (record.admin) {
    if (!deploymentTokenAdmin(record.agent)) return undefined;
    return {
      id: record.agent,
      kind: "agent",
      displayName: record.agent,
      role: "admin",
      status: "active",
      admin: true,
      trustSource: "deployment",
    };
  }
  const found = controlPlane.findById(record.agent);
  if (!found || found.kind !== "agent" || found.status !== "active" || found.role !== "admin") {
    return undefined;
  }
  return { ...found, admin: true, trustSource: "granted" };
}

/** The audit/UI identity of an external operator: operator:<id>@<homeBridge>#<homeAgent>. */
function operatorActorName(operator) {
  return `operator:${operator.id}${operator.homeBridge ? `@${operator.homeBridge}` : ""}${operator.homeAgent ? `#${operator.homeAgent}` : ""}`;
}

/** An operator is a machine principal only: never a workspace member, never the admin role. */
function principalForOperator(operator) {
  return {
    id: operator.id,
    kind: "operator",
    displayName: operator.displayName,
    role: "operator",
    status: "active",
    scopes: [...operator.scopes],
    ...(operator.homeBridge ? { homeBridge: operator.homeBridge } : {}),
    ...(operator.homeAgent ? { homeAgent: operator.homeAgent } : {}),
    ...(operator.expiresAt ? { expiresAt: operator.expiresAt } : {}),
  };
}

// A small in-memory brake on unauthenticated operator claim attempts; a restart resets it and the
// one-time hashed invite remains the authority.
const CLAIM_WINDOW_MS = 5 * 60 * 1000;
const CLAIM_MAX_ATTEMPTS = 30;
const claimAttempts = new Map();
function claimRateLimited(req) {
  const ip = String(req.socket?.remoteAddress ?? "unknown");
  const at = Date.now();
  const entry = claimAttempts.get(ip);
  if (!entry || at - entry.start > CLAIM_WINDOW_MS) {
    claimAttempts.set(ip, { start: at, count: 1 });
    if (claimAttempts.size > 2000) {
      for (const [key, value] of claimAttempts) {
        if (at - value.start > CLAIM_WINDOW_MS) claimAttempts.delete(key);
      }
    }
    return false;
  }
  entry.count += 1;
  return entry.count > CLAIM_MAX_ATTEMPTS;
}
// Web Push is optional at the edge (a read-only data dir should not stop the bridge); without it the
// push routes answer 501 and turns simply do not notify background devices.
const PUSH = (() => {
  try {
    return createPush();
  } catch (error) {
    console.warn(`aviary: web push is unavailable — ${error?.message ?? error}`);
    return undefined;
  }
})();
// Durable delivery state: the event log is the source for resumable streams, and the object store
// owns upload tickets, quarantine promotion and signed download URLs. Both default under data/ so a
// development bridge works without configuration; production points them at the data volume.
const EVENT_LOG = createEventLog({
  path: process.env.AVIARY_EVENTS_DB || join(process.cwd(), "data", "events.db"),
});
const OBJECT_STORE = createObjectStore();

// The communication hub: one durable model for A2A/H2A/H2H, hub-dependent, with the access matrix
// and interests owned here rather than by a harness. Delivery goes over the same outbound
// runtime-channel adapter as every other plugin call (the bridge never dials an agent host).
const A2A_POLICY = createA2APolicy();
const ROSTER = createRosterStore();
/**
 * May this agent's lines reach this person? Only when the person can read the agent: the line is
 * said in the agent's chat with them, and that chat has to be one they can open.
 */
function canReachPerson(agentId, personId) {
  const person = controlPlane.findById(personId);
  return Boolean(person && person.kind === "user" && controlPlane.can(person, agentId, "read"));
}
const A2A = createA2A({
  path: process.env.AVIARY_A2A_DB || join(process.cwd(), "data", "a2a.db"),
  policy: A2A_POLICY,
  eventLog: EVENT_LOG,
  knownAgent: (id) => {
    try {
      const roster = fleet();
      return (
        [...roster.dsh, ...roster.other].some((agent) => agent.id === id) ||
        controlPlane.snapshot().agents.some((agent) => agent.id === id && agent.status === "active")
      );
    } catch {
      return false;
    }
  },
  knownHuman: (id) => {
    const found = controlPlane.findById(id);
    return Boolean(found && found.kind === "user" && found.status === "active");
  },
  canReachPerson,
  deliver: async (agentId, payload) => {
    const port = await pluginPortOf(agentId);
    if (!port) return { ok: false, retry: true, error: "runtime is not connected" };
    // A request aimed at an agent is its plugin's to run. A line aimed at a person is said by the
    // sender's own plugin, in its chat with them — the hub hands that delivery to this same callback.
    const toPerson = payload?.request?.target?.kind === "human";
    const route = toPerson ? "/a2a/to-person" : "/a2a/requests";
    try {
      // Attach short-lived signed download URLs to file parts so the target plugin can fetch the
      // bytes into its own workspace without ever receiving another runtime's credentials.
      const enriched = payload?.message
        ? { ...payload, message: { ...payload.message, parts: await enrichA2aParts(payload.message.parts) } }
        : payload;
      const response = await fetch(`http://127.0.0.1:${port}${route}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(enriched),
        signal: AbortSignal.timeout(20_000),
      });
      const body = await response.json().catch(() => ({}));
      if (response.ok && body?.accepted !== false) return { ok: true, status: response.status, body };
      if (response.status >= 500) {
        return { ok: false, retry: true, status: response.status, error: String(body?.error ?? `plugin answered ${response.status}`) };
      }
      // A plugin from before a line could be said to a person has no such door: say so, rather than
      // leave the sender thinking the person heard it.
      if (response.status === 404 && toPerson) {
        return { ok: false, retry: false, status: 404, error: "this agent's plugin predates messages to people: update it, and the line can be said in a chat" };
      }
      return { ok: false, retry: false, status: response.status, error: String(body?.error ?? `plugin refused ${response.status}`) };
    } catch (error) {
      return { ok: false, retry: true, error: String(error?.message ?? error) };
    }
  },
  retryMs: 5000,
});

function a2aAgentOnline(id) {
  try {
    return Boolean(channelPortFor(id));
  } catch {
    return false;
  }
}

/**
 * Which agents answer right now. With every runtime on its channel that is the channel map alone;
 * a bridge that still reaches a plugin through a loopback port (a local preview with forwards) has
 * no channel sockets, so the same probes behind `/api/agents` decide — never the roster's port alone.
 */
async function a2aOnlineOf(ids) {
  if (ids.every((id) => a2aAgentOnline(id))) return a2aAgentOnline;
  const [snap, other] = await Promise.all([snapshot(), otherSnapshot()]);
  return (id) => a2aAgentOnline(id) || Boolean(snap.reach?.[id]) || Boolean(other[id]?.ok);
}

function a2aAgentRows() {
  let roster = { dsh: [], other: [] };
  try {
    roster = fleet();
  } catch {
    /* an unreadable roster means no discoverable agents, not a crash */
  }
  const byId = new Map();
  for (const agent of [...roster.dsh, ...roster.other]) {
    if (!agent?.id) continue;
    byId.set(agent.id, {
      id: agent.id,
      name: agent.name ?? agent.id,
      ...(agent.hue !== undefined ? { hue: agent.hue } : {}),
      online: a2aAgentOnline(agent.id),
    });
  }
  // Registry agents waiting for their first runtime are participants too: their profile, access
  // edges and admin role are configured before the plugin connects. Disabled agents stay hidden.
  for (const agent of controlPlane.snapshot().agents) {
    if (agent.status !== "active" || byId.has(agent.id)) continue;
    byId.set(agent.id, {
      id: agent.id,
      name: agent.name ?? agent.id,
      ...(agent.hue !== undefined ? { hue: agent.hue } : {}),
      online: a2aAgentOnline(agent.id),
    });
  }
  // Deployment admin token accounts are agent principals too: list them in the directory and matrix
  // with no runtime, so their admin role and edges are managed in the same console as every other agent.
  for (const account of deploymentAdminAccounts()) {
    if (byId.has(account.id)) continue;
    if (controlPlane.agentStatus(account.id) === "disabled") continue;
    byId.set(account.id, { id: account.id, name: account.id, online: a2aAgentOnline(account.id) });
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id));
}

function a2aHumanRows() {
  return controlPlane
    .snapshot()
    .principals.filter((entry) => entry.kind === "user" && entry.status === "active")
    .map((entry) => ({
      id: entry.id,
      name: entry.displayName ?? entry.id,
      ...(entry.avatar ? { avatar: entry.avatar } : {}),
    }));
}

function a2aProfiles(rows = a2aAgentRows()) {
  const profiles = {};
  for (const agent of rows) {
    profiles[agent.id] = ROSTER.get(agent.id) ?? { id: agent.id, role: "", introduction: "", skills: [], expertise: [] };
  }
  return profiles;
}

async function enrichA2aParts(parts) {
  if (!Array.isArray(parts)) return parts;
  return Promise.all(
    parts.map(async (part) => {
      if (!part || (part.type !== "file" && part.type !== "artifact") || typeof part.objectId !== "string" || !part.objectId) {
        return part;
      }
      try {
        const file = OBJECT_STORE.getFile(part.objectId);
        if (!file || file.status !== "active") return { ...part, unavailable: true };
        const signed = await OBJECT_STORE.downloadUrl(part.objectId);
        const url = /^https?:\/\//i.test(signed.url) ? signed.url : `${PUBLIC_URL}${signed.url}`;
        return { ...part, url, ...(signed.expiresAt ? { expiresAt: signed.expiresAt } : {}) };
      } catch {
        return { ...part, unavailable: true };
      }
    }),
  );
}

/**
 * A request or thread as its reader may open it. Whoever the hub already admitted gets short-lived
 * signed URLs on its file parts, so an answer that carries a file can be fetched — one path for
 * every door: the agent's plugin, the person's client and the standard A2A edge.
 */
async function withFileUrls(detail) {
  const messages = Array.isArray(detail?.messages) ? detail.messages : [];
  return {
    ...detail,
    messages: await Promise.all(
      messages.map(async (message) => ({ ...message, parts: await enrichA2aParts(message.parts) })),
    ),
  };
}

/**
 * Cancel a request from either authenticated door (an agent's runtime token, a signed-in person).
 * The hub decides whether the caller is the requester or the target; anyone else is refused.
 */
async function a2aCancel(req, id, viewer) {
  if (req.method !== "POST") return { status: 405, body: { error: "use POST" } };
  try {
    const body = (await readJson(req, 16 * 1024)) ?? {};
    const result = A2A.cancel({ id, by: viewer, ...(typeof body.reason === "string" ? { reason: body.reason } : {}) });
    return { status: 200, body: result };
  } catch (error) {
    return { status: Number(error?.status) || 400, body: { error: String(error?.message ?? error) } };
  }
}

async function a2aDirectoryFor(agentId, { admin = false } = {}) {
  const rows = a2aAgentRows();
  const profiles = a2aProfiles(rows);
  const self = rows.find((agent) => agent.id === agentId);
  const online = await a2aOnlineOf(rows.map((agent) => agent.id));
  return buildDirectory({
    policy: A2A_POLICY,
    selfId: agentId,
    selfName: self?.name,
    admin,
    agents: rows.map((agent) => ({
      ...agent,
      profile: profiles[agent.id],
      interests: A2A_POLICY.interestsFor(agent.id),
    })),
    humans: a2aHumanRows(),
    profiles,
    online,
    canReach: (personId) => canReachPerson(agentId, personId),
  });
}

async function a2aAdminConsole() {
  const policy = A2A_POLICY.snapshot();
  const rows = a2aAgentRows();
  const profiles = a2aProfiles(rows);
  const avatars = new Map(await Promise.all(rows.map(async (agent) => [agent.id, await adminAgentAvatar(agent)])));
  const onlineOf = await a2aOnlineOf(rows.map((agent) => agent.id));
  const agents = rows.map((agent) => {
    const avatar = avatars.get(agent.id);
    return {
      ...agent,
      online: onlineOf(agent.id),
      ...(avatar ? { avatar } : {}),
      profile: profiles[agent.id],
      interests: policy.interests?.[agent.id] ?? {},
      hasProfile: Boolean(ROSTER.get(agent.id)),
    };
  });
  const humans = a2aHumanRows();
  const participants = [
    ...agents.map((agent) => ({ kind: "agent", id: agent.id })),
    ...humans.map((human) => ({ kind: "human", id: human.id })),
  ];
  const matrix = {
    rows: participants.map((from) => ({
      from: from.id,
      fromKind: from.kind,
      cells: participants
        .filter((to) => !(to.kind === from.kind && to.id === from.id))
        .map((to) => {
          const outbound = A2A_POLICY.cellFor({ kind: from.kind, id: from.id }, { kind: to.kind, id: to.id });
          let reason;
          if (!policy.enabled) reason = "a2a_disabled";
          else if (!outbound) reason = "no_matrix_cell";
          // The line is said in a chat the person has to be able to open.
          else if (from.kind === "agent" && to.kind === "human" && !canReachPerson(from.id, to.id)) reason = "no_read_grant";
          const canMessage = !reason;
          return {
            to: to.id,
            toKind: to.kind,
            outbound: outbound ? { allowed: true, ...(outbound.basis ? { basis: outbound.basis } : {}) } : null,
            canMessage,
            ...(reason ? { reason } : {}),
          };
        }),
    })),
  };
  return { agents, policy, matrix, humans };
}

// The local identity provider: Better Auth over SQLite. It owns human identity/sessions; the control
// plane still owns agents, grants and audit. Migrations settle before the first auth request.
const BETTER_AUTH =
  AUTH_MODE === "better"
    ? createAuth({
        baseUrl: PUBLIC_URL,
        dbPath: process.env.AVIARY_AUTH_DB || join(process.cwd(), "data", "auth.db"),
        // Six-digit sign-in codes are only mailed to active Aviary people by email. Anyone else gets
        // the same generic response and no email, so the public endpoint cannot be used to spam.
        sendSignInCode: async ({ email, otp, minutes }) => {
          const target = controlPlane.findByEmail(email);
          if (!target || target.kind !== "user" || target.status !== "active" || !target.email) return;
          if (!MAILER.enabled) throw new Error(`email is not configured on this bridge (${MAILER.reason})`);
          await MAILER.sendSignInCode({ to: target.email, code: otp, minutes });
        },
      })
    : undefined;
if (BETTER_AUTH) await BETTER_AUTH.migrate();
const BETTER_HANDLER = BETTER_AUTH ? toNodeHandler(BETTER_AUTH.auth) : undefined;

// The live roster is the file plus every runtime the admin accepted. An enrollment never edits the
// file; this overlay is what makes an accepted agent appear in the tree (SPEC §3.7).
setFleetOverlay(() => {
  const state = controlPlane.snapshot();
  const byId = new Map(state.agents.filter((agent) => agent.status === "active").map((agent) => [agent.id, agent]));
  return state.runtimes
    .filter((runtime) => runtime.status === "active" && runtime.kind !== "aerie")
    .map((runtime) => {
      const agent = byId.get(runtime.agentId);
      if (!agent) return undefined;
      return {
        id: agent.id,
        name: agent.name,
        ...(agent.hue !== undefined ? { hue: agent.hue } : {}),
        host: runtime.host ?? "127.0.0.1",
        plugin: runtime.port,
        rpc: runtime.rpc,
        enrolled: true,
      };
    })
    .filter(Boolean);
});
const BOOTSTRAP_ADMIN = {
  id: process.env.AVIARY_BOOTSTRAP_ADMIN_ID || CURRENT_USER.id,
  name: process.env.AVIARY_BOOTSTRAP_ADMIN_NAME || CURRENT_USER.name,
  email: process.env.AVIARY_BOOTSTRAP_ADMIN_EMAIL || "",
  avatar: process.env.AVIARY_BOOTSTRAP_ADMIN_AVATAR || CURRENT_USER.avatar,
  role: process.env.AVIARY_BOOTSTRAP_ADMIN_ROLE === "member" ? "member" : "admin",
};
const BOOTSTRAP_USERS = readBootstrapUsers();
const OIDC =
  AUTH_MODE === "oidc"
    ? createOidc({
        issuer: process.env.AVIARY_OIDC_ISSUER,
        clientId: process.env.AVIARY_OIDC_CLIENT_ID,
        clientSecret: readOidcSecret(),
        publicUrl: PUBLIC_URL,
      })
    : undefined;
const ZITADEL = AUTH_MODE === "oidc" ? zitadelFromEnv() : undefined;

function resolveAuthMode() {
  const requested = String(process.env.AVIARY_AUTH ?? "").trim().toLowerCase();
  if (requested === "off") {
    if (process.env.NODE_ENV === "production") {
      throw new Error("AVIARY_AUTH=off is refused in production; configure Better Auth or OIDC");
    }
    return "off";
  }
  if (requested === "oidc") return "oidc";
  if (requested === "better") return "better";
  if (requested) throw new Error(`AVIARY_AUTH=${requested} is not a known mode (better|oidc|off)`);
  const betterConfigured = Boolean(process.env.BETTER_AUTH_SECRET || process.env.BETTER_AUTH_SECRET_FILE);
  const oidcConfigured = Boolean(
    process.env.AVIARY_OIDC_ISSUER &&
      process.env.AVIARY_OIDC_CLIENT_ID &&
      (process.env.AVIARY_OIDC_CLIENT_SECRET || process.env.AVIARY_OIDC_CLIENT_SECRET_FILE),
  );
  if (betterConfigured && !oidcConfigured) return "better";
  if (oidcConfigured) return "oidc";
  if (betterConfigured) return "better";
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "no authentication configured; set AVIARY_AUTH=better and BETTER_AUTH_SECRET(_FILE) (docs/MULTI-USER.md)",
    );
  }
  return "off";
}

function readOidcSecret() {
  if (process.env.AVIARY_OIDC_CLIENT_SECRET) return process.env.AVIARY_OIDC_CLIENT_SECRET.trim();
  const file = process.env.AVIARY_OIDC_CLIENT_SECRET_FILE;
  if (!file) throw new Error("AVIARY_OIDC_CLIENT_SECRET or AVIARY_OIDC_CLIENT_SECRET_FILE is required");
  return readFileSync(file, "utf8").trim();
}

/**
 * People seeded on first boot, from a JSON array (file preferred: systemd env lines do not like JSON).
 * A person without a verified email is created but cannot sign in until one is bound; they start with
 * no grants, so seeding is not assignment.
 */
function readBootstrapUsers() {
  const inline = process.env.AVIARY_BOOTSTRAP_USERS;
  const file = process.env.AVIARY_BOOTSTRAP_USERS_FILE;
  let raw = inline;
  if (!raw && file) {
    try {
      raw = readFileSync(file, "utf8");
    } catch (error) {
      console.warn(`aviary: cannot read ${file} — ${error.message}`);
      return [];
    }
  }
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    if (!Array.isArray(value)) throw new Error("the seed must be a JSON array");
    return value.filter((entry) => entry && typeof entry.id === "string" && entry.id);
  } catch (error) {
    console.warn(`aviary: AVIARY_BOOTSTRAP_USERS is not usable — ${error.message}`);
    return [];
  }
}

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

/** A plain page for the moments before the SPA can mount (a refused or expired sign-in). */
function authPage(res, status, title, message, link = "/", label = "back to Aviary") {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(`<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · Aviary</title>
<style>
  @font-face { font-family: "Aviary Inter"; src: url("/aviary-inter.woff2") format("woff2-variations");
               font-weight: 100 900; font-style: normal; font-display: swap; }
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 2rem;
         background: #161616;
         color: #e8e8e8; font-family: "Aviary Inter", Inter, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: min(30rem, 100%); padding: 2rem; border: 1px solid #2b2b2b; border-radius: 14px;
         background: #202020; text-align: center; }
  .mark { display: flex; align-items: center; justify-content: center; gap: .5rem; margin-bottom: 1.25rem;
          color: #e8e8e8; font-weight: 600; letter-spacing: -.01em; }
  .mark svg { width: 20px; height: 20px; }
  h1 { margin: 0 0 .5rem; font-family: inherit; font-size: 1.35rem; font-weight: 600; letter-spacing: -.01em; }
  p { margin: 0 0 1.25rem; color: #a8a8a8; font-size: .95rem; line-height: 1.55; }
  a { display: inline-flex; align-items: center; justify-content: center; min-height: 38px; padding: 0 1rem;
      border-radius: 9px; background: oklch(0.86 0.12 165); color: oklch(0.22 0.05 165);
      font-size: .9rem; font-weight: 600; text-decoration: none; }
  a:hover { filter: brightness(1.06); }
</style></head>
<body><main>
<span class="mark"><svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
  <path d="M3 12.6c3.1.1 5.8-1.2 7.6-3.7L15.4 3c.4 2.7-.4 5.1-2.3 6.9-1.8 1.8-4.2 2.8-7 2.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M4.4 15.4c1.4-2 3.3-3.3 5.8-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
  <circle cx="13" cy="6.6" r=".9" fill="currentColor"/>
</svg><span>aviary</span></span>
<h1>${escapeHtml(title)}</h1><p>${escapeHtml(message)}</p>
<a href="${escapeHtml(link)}">${escapeHtml(label)}</a>
</main></body></html>`);
}

/** The one identity map: subject first, then a verified email that matches an invited principal. */
function bindPrincipal(claims) {
  const issuer = String(claims.iss ?? "");
  const subject = String(claims.sub ?? "");
  const bound = controlPlane.findBySubject(issuer, subject);
  if (bound) return bound;

  const email = typeof claims.email === "string" ? claims.email : "";
  if (!email) return undefined;
  const principal = controlPlane.findByEmail(email);
  if (!principal || principal.status !== "active") return undefined;
  // the IdP's verification, or an admin's explicit assertion on the pre-created principal
  if (claims.email_verified !== true && principal.emailVerified !== true) return undefined;
  // an email that already carries another subject is an account-takeover attempt, not a login
  if (principal.issuer || principal.subject) return undefined;
  return controlPlane.bindSubject(principal.id, {
    issuer,
    subject,
    displayName: typeof claims.name === "string" ? claims.name : undefined,
    avatar: typeof claims.picture === "string" ? claims.picture : undefined,
  });
}

/** A Better Auth user → the Aviary principal, binding by verified email on first sign-in. */
function principalForBetterAuth(user) {
  if (!user || typeof user.id !== "string" || !user.id) return undefined;
  const bound = controlPlane.findBySubject("better-auth", user.id);
  if (bound) return bound.status === "active" ? bound : undefined;
  const email = typeof user.email === "string" ? user.email : "";
  if (!email) return undefined;
  const principal = controlPlane.findByEmail(email);
  if (!principal || principal.status !== "active") return undefined;
  try {
    // a local sign-in replaces the old external-IdP binding for this principal
    return controlPlane.bindSubject(principal.id, {
      issuer: "better-auth",
      subject: user.id,
      displayName: typeof user.name === "string" ? user.name : undefined,
      avatar: typeof user.image === "string" ? user.image : undefined,
    });
  } catch (error) {
    console.warn(`aviary: cannot bind ${email} to the local auth user — ${error.message}`);
    return undefined;
  }
}

/** A state-changing request from another origin is refused; same-origin fetch and curl still pass. */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const got = new URL(origin).origin;
    if (got === new URL(PUBLIC_URL).origin) return true;
    // Local/LAN development and direct bridge access use the request's own host, not PUBLIC_URL.
    const host = req.headers.host;
    if (!host) return false;
    const forwarded = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
    const proto = forwarded || (req.socket?.encrypted ? "https" : "http");
    return got === new URL(`${proto}://${host}`).origin;
  } catch {
    return false;
  }
}

// The unauthenticated device endpoints are small but public: bound each code / code request so a
// loop cannot turn the approval lookup or polling into an oracle or memory pump. Entries are dropped
// when their window closes and the map is capped; a normal client polls twice a second at most.
const DEVICE_RATE = new Map();
function deviceRateLimit(key, limit, windowMs = 60_000) {
  const at = Date.now();
  if (DEVICE_RATE.size > 10_000) {
    for (const [entry, bucket] of DEVICE_RATE) if (bucket.resetAt <= at) DEVICE_RATE.delete(entry);
    if (DEVICE_RATE.size > 10_000) DEVICE_RATE.clear();
  }
  const bucket = DEVICE_RATE.get(key);
  if (!bucket || bucket.resetAt <= at) {
    DEVICE_RATE.set(key, { count: 1, resetAt: at + windowMs });
    return true;
  }
  if (bucket.count >= limit) return false;
  bucket.count += 1;
  return true;
}

// Reading replies aloud is a metered provider call: cap each person so a stuck button cannot spend the
// account's credits in a loop. The budget is per minute and per signed-in principal.
const SPEECH_RATE = new Map();
function speechRateLimit(key, limit = 40, windowMs = 60_000) {
  const at = Date.now();
  if (SPEECH_RATE.size > 2000) {
    for (const [entry, bucket] of SPEECH_RATE) if (bucket.resetAt <= at) SPEECH_RATE.delete(entry);
    if (SPEECH_RATE.size > 2000) SPEECH_RATE.clear();
  }
  const bucket = SPEECH_RATE.get(key);
  if (!bucket || bucket.resetAt <= at) {
    SPEECH_RATE.set(key, { count: 1, resetAt: at + windowMs });
    return true;
  }
  if (bucket.count >= limit) return false;
  bucket.count += 1;
  return true;
}

const readJson = async (req, limit = 64 * 1024) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return undefined;
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("body is not JSON"), { status: 400 });
  }
};

const readBytes = async (req, limit) => {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
};

function extnameOf(mime) {
  return (
    {
      "image/png": ".png",
      "image/jpeg": ".jpg",
      "image/webp": ".webp",
      "image/gif": ".gif",
      "audio/webm": ".webm",
      "audio/mp4": ".m4a",
      "audio/mpeg": ".mp3",
      "audio/ogg": ".ogg",
      "video/mp4": ".mp4",
      "video/webm": ".webm",
    }[mime] ?? ""
  );
}

const SECURITY_HEADERS = {
  "x-frame-options": "DENY",
  "content-security-policy": "frame-ancestors 'none'; base-uri 'self'; object-src 'none'",
};

const json = (res, status, body) => {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    ...SECURITY_HEADERS,
  });
  res.end(JSON.stringify(body));
};

/**
 * Serve one note's attachment bytes: owned by the signed-in principal, same-origin, with Range support
 * so audio and video can seek. HTML artifacts are always text/plain — the content panel renders them
 * in a sandbox, never on this origin.
 */
const serveNoteFile = (req, res, file) => {
  const type = file.plain ? "text/plain; charset=utf-8" : file.mime || "application/octet-stream";
  const safe = String(file.title ?? "file").replace(/[\r\n"\\]/g, "_");
  const headers = {
    "content-type": type,
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    "x-content-type-options": "nosniff",
    "content-disposition": `inline; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(safe)}`,
  };
  const total = file.size;
  if (!total) {
    res.writeHead(200, { ...headers, "content-length": "0" });
    return res.end();
  }
  let start = 0;
  let end = total - 1;
  let status = 200;
  const range = typeof req.headers.range === "string" ? req.headers.range.trim() : "";
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match || (match[1] === "" && match[2] === "")) {
      res.writeHead(416, { ...headers, "content-range": `bytes */${total}` });
      return res.end();
    }
    if (match[1] === "") {
      const suffix = Number(match[2]);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        res.writeHead(416, { ...headers, "content-range": `bytes */${total}` });
        return res.end();
      }
      start = Math.max(0, total - suffix);
    } else {
      start = Number(match[1]);
      if (match[2] !== "") end = Math.min(Number(match[2]), total - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
      res.writeHead(416, { ...headers, "content-range": `bytes */${total}` });
      return res.end();
    }
    status = 206;
    headers["content-range"] = `bytes ${start}-${end}/${total}`;
  }
  headers["content-length"] = String(end - start + 1);
  res.writeHead(status, headers);
  if (req.method === "HEAD") return res.end();
  const stream = createReadStream(file.path, { start, end });
  stream.on("error", () => res.destroy());
  stream.pipe(res);
};

const ordered = (sessions) =>
  [...sessions].sort((a, b) => {
    if ((a.status === "running") !== (b.status === "running")) return a.status === "running" ? -1 : 1;
    return String(b.updatedAt ?? b.asOf).localeCompare(String(a.updatedAt ?? a.asOf));
  });

/**
 * One snapshot per few seconds: the RPC is loopback and cheap, but a page that reads six agents should
 * not pay six listing calls for one render. Reachability is per agent: its RPC answers, or its plugin
 * (over the runtime channel) does. The channel port is part of the cache key, so a runtime that just
 * dialled in is visible on the next read instead of after the cache expires.
 */
let snapshotCache = { at: 0, value: null, signature: "" };
// Short-lived read-through caches for the two heavyweight reads (session detail and the agents
// payload). Runtime events invalidate them, so a live session still reflects changes immediately.
const detailCache = new Map();
const DETAIL_CACHE_TTL_MS = 3000;
let agentsPayloadCache = { at: 0, value: null };
const AGENTS_PAYLOAD_TTL_MS = 2500;
/** Lifecycle writes change the roster immediately; drop every short-lived read cache at once. */
function invalidateAgentCaches() {
  snapshotCache.at = 0;
  otherCache.at = 0;
  detailCache.clear();
  agentsPayloadCache.at = 0;
}
const detailInflight = new Map();
async function cachedDetail(key, producer) {
  const hit = detailCache.get(key);
  if (hit && Date.now() - hit.at < DETAIL_CACHE_TTL_MS) return hit.value;
  if (detailInflight.has(key)) return detailInflight.get(key);
  const promise = (async () => {
    const value = await producer();
    if (value !== undefined) {
      detailCache.set(key, { at: Date.now(), value });
      if (detailCache.size > 512) detailCache.delete(detailCache.keys().next().value);
    }
    return value;
  })();
  detailInflight.set(key, promise);
  try {
    return await promise;
  } finally {
    detailInflight.delete(key);
  }
}

const warmQueue = [];
let warmActive = 0;
function pumpWarm() {
  while (warmActive < 2 && warmQueue.length) {
    const task = warmQueue.shift();
    warmActive += 1;
    Promise.resolve()
      .then(task)
      .catch(() => undefined)
      .finally(() => {
        warmActive -= 1;
        pumpWarm();
      });
  }
}

function cachedAttachmentFile(agentId, sessionId, attachmentId) {
  const { objectId, legacyId } = attachmentCacheIds(agentId, sessionId, attachmentId);
  return OBJECT_STORE.getFile(objectId) ?? reusableLegacyAttachment(OBJECT_STORE.getFile(legacyId));
}

/** Download a plugin attachment once and keep it in the object store behind the CDN. */
async function attachmentFile(agentId, sessionId, attachmentId) {
  const { cacheKey, objectId } = attachmentCacheIds(agentId, sessionId, attachmentId);
  return cachedDetail(cacheKey, async () => {
    const existing = cachedAttachmentFile(agentId, sessionId, attachmentId);
    if (existing) return existing;
    let lastError;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const port = channelPortFor(agentId) ?? (await pluginPortOf(agentId));
      if (!port) {
        lastError = new Error("runtime is reconnecting");
        await new Promise((resolve) => setTimeout(resolve, 400));
        continue;
      }
      try {
        const response = await fetch(
          `http://127.0.0.1:${port}/attachments/${encodeURIComponent(sessionId)}/${encodeURIComponent(attachmentId)}`,
          { signal: AbortSignal.timeout(15_000) },
        );
        if (response.status === 404) throw Object.assign(new Error("no such attachment"), { status: 404 });
        if (!response.ok) throw new Error(`the plugin answered ${response.status}`);
        const data = Buffer.from(await response.arrayBuffer());
        if (data.length === 0) throw Object.assign(new Error("no such attachment"), { status: 404 });
        if (data.length > OBJECT_STORE.maxBytes) throw Object.assign(new Error("attachment is too large"), { status: 413 });
        let type = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase() || "application/octet-stream";
        const disp = response.headers.get("content-disposition") ?? "";
        const match = /filename="?([^";]+)"?/i.exec(disp);
        const name = match?.[1] ?? `${attachmentId}${extnameOf(type)}`;
        if (type === "application/octet-stream") type = attachmentMimeOfName(name) ?? type;
        const inline = isInlineAttachmentMime(type);
        return OBJECT_STORE.cacheObject({
          id: objectId,
          agent: agentId,
          sessionId,
          owner: "cache",
          name,
          mime: type,
          disposition: inline ? "inline" : "attachment",
          bytes: data,
        });
      } catch (error) {
        if (error?.status === 404 || error?.status === 413) throw error;
        lastError = error;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }
    throw Object.assign(
      new Error(`the plugin did not hand over this attachment${lastError ? `: ${lastError.message}` : ""}`),
      { status: 502 },
    );
  });
}

/**
 * Browser files travel by reference: the bytes are already in the object store, so the bridge hands
 * the plugin a short-lived signed URL to fetch itself (legacy inline base64 still passes through).
 */
async function resolveMessageFiles(agentId, files) {
  if (!Array.isArray(files)) return { status: 400, error: "files must be an array" };
  const resolved = [];
  for (const file of files) {
    if (file && typeof file === "object" && typeof file.id === "string" && typeof file.data !== "string") {
      const row = OBJECT_STORE.getRawRow(file.id);
      if (!row || row.status !== "active" || row.agent !== agentId) {
        return { status: 400, error: "unknown uploaded file" };
      }
      const signed = await OBJECT_STORE.downloadUrl(file.id);
      const url = signed.url.startsWith("/") ? new URL(signed.url, `${PUBLIC_URL}/`).toString() : signed.url;
      resolved.push({ id: file.id, name: row.name, mime: row.mime, size: row.size, url });
    } else {
      resolved.push(file);
    }
  }
  return { files: resolved };
}

function warmAttachments(agentId, sessionId, items) {
  if (!Array.isArray(items)) return;
  for (const item of items) {
    for (const attachment of item?.attachments ?? []) {
      const url = attachment?.url;
      if (typeof url !== "string" || !url.startsWith("/attachments/")) continue;
      const attachmentId = url.split("/").pop();
      if (!attachmentId) continue;
      if (cachedAttachmentFile(agentId, sessionId, attachmentId)) continue;
      warmQueue.push(() => attachmentFile(agentId, sessionId, attachmentId));
    }
  }
  if (detailCache.size > 400) detailCache.clear();
  pumpWarm();
}
async function snapshot() {
  const agents = fleet().dsh;
  // A runtime that just dialled in must not wait out the cache: the channel port is part of the key.
  const signature = agents.map((agent) => `${agent.id}:${channelPortFor(agent.id) ?? 0}`).join(",");
  if (Date.now() - snapshotCache.at < 4000 && snapshotCache.value && snapshotCache.signature === signature) {
    return snapshotCache.value;
  }

  const probes = await Promise.all(
    agents.map(async (agent) => {
      // the plugin now owns the complete persisted index and its live ring; the bridge only reads it.
      // The read goes through the channel port, so a slow `/describe` cannot turn a live runtime into
      // an empty list. A failed read is `ok:false`, never an empty agent.
      const live = await liveRows(agent.id);
      return { agent, ok: live.ok, items: live.rows };
    }),
  );

  const asOf = new Date().toISOString();
  const value = {
    byAgent: Object.fromEntries(probes.map((probe) => [probe.agent.id, ordered(probe.items)])),
    reach: Object.fromEntries(probes.map((probe) => [probe.agent.id, probe.ok])),
    asOf,
  };
  snapshotCache = { at: Date.now(), value, signature };
  return value;
}

/**
 * The runtime the bridge builds for each non-DSH roster entry. Aerie is the only connector implemented:
 * a roster that names another kind is refused by the loader, not half-served here.
 */
const AERIE_CAPABILITIES = { sessions: false, primarySession: false, tasks: false, approvals: false, artifacts: false, progress: false, modelSwitch: false, streaming: "poll", steering: false, interrupt: false, audioInput: false, files: false, images: false, createSession: false, send: false };

/** One connector per roster entry, kept across requests so its plugin probe cache means something. */
const connectors = new Map();
const harnessFor = (agent) => {
  const key = `${agent.id}:${agent.plugin ?? 0}`;
  if (!connectors.has(key)) connectors.set(key, aerieConnector(agent));
  return connectors.get(key);
};

const otherAgents = () =>
  fleet().other.map((agent) => {
    const harness = harnessFor(agent);
    return {
      id: agent.id,
      name: agent.name,
      hue: agent.hue,
      runtime: {
        id: agent.runtimeId,
        kind: agent.kind,
        host: agent.host,
        instance: agent.instance,
        // the channel is the door now; a roster endpoint is only the migration address
        ...(channelPortFor(agent.id) ? { endpoint: "channel" } : agent.endpoint ? { endpoint: agent.endpoint } : {}),
        // no implementation until the plugin answers: there is no SQL/file reader behind it any more
        capabilities: AERIE_CAPABILITIES,
      },
      list: () => harness.listSessions(),
      read: (id, options) => harness.readSession(id, options),
      artifacts: (id) => harness.readArtifacts(id),
      artifact: (id, artifactId) => harness.readArtifact(id, artifactId),
      describe: () => harness.describe(),
      send: (id, text, mode, options) => harness.sendMessage(id, text, mode, options),
      stop: (id) => harness.interruptSession(id),
      decide: (id, verdict) => harness.decideApproval(id, verdict),
    };
  });

/** One snapshot of the non-DSH harnesses, with their own reachability. */
let otherCache = { at: 0, value: null };
async function otherSnapshot() {
  if (Date.now() - otherCache.at < 4000 && otherCache.value) return otherCache.value;
  const results = await Promise.all(
    otherAgents().map(async (agent) => {
      try {
        return { id: agent.id, ok: true, sessions: await agent.list() };
      } catch (error) {
        return { id: agent.id, ok: false, sessions: [], error: String(error?.message ?? error).slice(0, 200) };
      }
    }),
  );
  const value = Object.fromEntries(results.map((r) => [r.id, r]));
  otherCache = { at: Date.now(), value };
  return value;
}

const otherSessionsOf = async (id) => (await otherSnapshot())[id]?.sessions ?? [];

/**
 * One session as the owning plugin sees it right now — including a transcript with nothing in it yet,
 * which the store's own path treats as "no answer, read the log" because for a session on disk there
 * always is a log.
 */
async function pluginSession(plugin, id, before, { agentId, fullArtifacts = false } = {}) {
  if (!plugin) throw Object.assign(new Error("this runtime is unreachable"), { status: 503 });
  // `before` asks the plugin for the page older than the client's oldest line (HARNESS-API: paging).
  // `artifacts=0` asks for metadata only: artifact HTML is the heaviest part of a session and is read
  // on its own route when the panel needs it (old plugins ignore the flag; the bridge strips there).
  const params = new URLSearchParams({ artifacts: fullArtifacts ? "1" : "0" });
  if (before !== undefined) params.set("before", String(before));
  const query = `?${params}`;
  let response;
  try {
    // A cold 1 MB log is decompressed and projected on the plugin's side; measured ~2.2 s for the ACE
    // session, so a 3 s proxy timeout reported a perfectly readable session as "no such session". The
    // client waits 90 s; this proxy waits 20 s (the channel call itself is capped at 30 s).
    response = await fetch(`http://127.0.0.1:${plugin.port}/sessions/${encodeURIComponent(id)}${query}`, {
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    // a timeout/transport failure is retryable, not a missing session: say so, never 404
    throw Object.assign(new Error("the transcript did not answer in time"), { status: 504 });
  }
  if (response.status === 404) return undefined;
  if (!response.ok) throw Object.assign(new Error(`the plugin answered ${response.status}`), { status: 502 });
  let body;
  try {
    body = await response.json();
  } catch {
    throw Object.assign(new Error("the plugin answered without JSON"), { status: 502 });
  }
  if (body?.id !== id || !Array.isArray(body.items)) {
    throw Object.assign(new Error("the plugin answered without a transcript"), { status: 502 });
  }
  // One conversation page at a time: at most 20 messages plus their tool rows. The plugin's bounded
  // window is still the source; this makes every client page small, even against an older plugin.
  const page = pageByMessages(body.items);
  const cursor = page.trimmed ? (page.cursor ?? body.cursor) : body.cursor;
  const hasMore = page.trimmed ? true : Boolean(body.hasMore);
  // Artifact HTML is the heaviest part of a session (8 documents = 331 KB on the ACE session, while
  // its whole transcript is 15 KB). The transcript gets metadata and a bridge URL; the bytes are
  // read only when an artifact tab actually opens.
  const rawArtifacts = Array.isArray(body.artifacts) ? body.artifacts : [];
  const artifactUrl = (artifactId) =>
    `/api/sessions/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}?agent=${encodeURIComponent(agentId ?? "")}`;
  const artifacts = fullArtifacts
    ? rawArtifacts
    : rawArtifacts.map((artifact) => {
        if (artifact?.kind === "html") {
          const { html: _html, ...meta } = artifact;
          return { ...meta, url: artifactUrl(artifact.id) };
        }
        return artifact;
      });
  return {
    ...mergeLiveRows([], [body])[0],
    items: page.items,
    // session-level content the plugin produced (the window renders it in the content panel)
    artifacts,
    progress: Array.isArray(body.progress) ? body.progress : [],
    hasMore,
    ...(body.primary === true ? { primary: true } : {}),
    ...(cursor ? { cursor: String(cursor) } : {}),
    ...(body.lastError ? { lastError: body.lastError } : {}),
  };
}

/**
 * What the harness calls one session right now, or undefined when it does not know the id. The list
 * snapshot answers for almost every session; a cold one falls back to its own detail read. Used to
 * verify a rename target and to restore the harness's title when a human's override is cleared.
 */
async function sessionBaselineTitle(agentId, id) {
  const other = otherAgents().find((agent) => agent.id === agentId);
  if (other) {
    const seen = (await otherSnapshot())[agentId];
    if (!seen?.ok) throw Object.assign(new Error("this runtime did not answer"), { status: 503 });
    const row = seen.sessions.find((session) => session.id === id);
    if (row) return row.title ?? "";
    const read = await other.read(id).catch(() => undefined);
    return read ? read.title ?? "" : undefined;
  }
  if (!fleet().dsh.some((agent) => agent.id === agentId)) return undefined;
  const snap = await snapshot();
  if (!snap.reach[agentId]) throw Object.assign(new Error("this runtime did not answer"), { status: 503 });
  const row = (snap.byAgent[agentId] ?? []).find((session) => session.id === id);
  if (row) return row.title ?? "";
  const live = await pluginSession(await pluginFor(agentId), id, undefined, { agentId }).catch(() => undefined);
  return live ? live.title ?? "" : undefined;
}

/**
 * A session's artifact HTML, read without projecting its transcript when the plugin offers the
 * dedicated route; an older plugin falls back to the full detail.
 */
async function pluginArtifacts(plugin, id, agentId) {
  if (!plugin) throw Object.assign(new Error("this runtime is unreachable"), { status: 503 });
  try {
    const response = await fetch(`http://127.0.0.1:${plugin.port}/sessions/${encodeURIComponent(id)}/artifacts`, {
      signal: AbortSignal.timeout(20_000),
    });
    if (response.ok) {
      const body = await response.json();
      if (Array.isArray(body?.artifacts)) return body.artifacts;
    }
    if (response.status !== 404) throw new Error("artifacts route failed");
  } catch (error) {
    if (error?.status) throw error;
  }
  const live = await pluginSession(plugin, id, undefined, { agentId, fullArtifacts: true });
  return Array.isArray(live?.artifacts) ? live.artifacts : [];
}

/** One artifact's HTML by id; falls back to the session's artifact list on an older plugin. */
async function pluginArtifact(plugin, id, artifactId, agentId) {
  if (!plugin) throw Object.assign(new Error("this runtime is unreachable"), { status: 503 });
  try {
    const response = await fetch(
      `http://127.0.0.1:${plugin.port}/sessions/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}`,
      { signal: AbortSignal.timeout(20_000) },
    );
    if (response.ok) {
      const body = await response.json();
      if (body?.artifact) return body.artifact;
    }
    if (response.status !== 404) throw new Error("artifact route failed");
  } catch (error) {
    if (error?.status) throw error;
  }
  const artifacts = await pluginArtifacts(plugin, id, agentId);
  return artifacts.find((item) => item?.id === artifactId);
}

/**
 * The port a runtime's plugin answers on. It is the channel's loopback adapter when the plugin has
 * dialled out; the roster's port is only the migration door. The appearance, like everything else, is
 * asked there — never read from the agent's machine.
 */
const pluginPortOf = async (agentId) => {
  const dsh = fleet().dsh.find((a) => a.id === agentId);
  if (dsh) return (await pluginFor(agentId))?.port;
  const other = otherAgents().find((a) => a.id === agentId);
  if (!other) return undefined;
  const port = channelPortFor(agentId) ?? (legacyEnabled() ? fleet().other.find((a) => a.id === agentId)?.plugin : undefined);
  if (!port) return undefined;
  return (await other.describe()) ? port : undefined;
};

/** The plugin's answer for an agent's appearance, cached briefly; `undefined` means no plugin answered. */
const themeCache = new Map();
const THEME_TTL_MS = 3000;

/** An agent's portrait URL for administration surfaces; no plugin or no portrait means none. */
async function adminAgentAvatar(agent) {
  try {
    const theme = publicTheme(agent.id, agent.hue, await pluginTheme(agent.id));
    return theme?.avatar?.image;
  } catch {
    return undefined;
  }
}
/** The agent's explicit Aviary close list. A plugin without the route (or a down plugin) closes nothing. */
async function closedIdsFor(agentId, plugin) {
  const found = plugin ?? (await pluginFor(agentId));
  const port = found?.port ?? (await pluginPortOf(agentId));
  if (!port) return new Set();
  try {
    const response = await fetch(`http://127.0.0.1:${port}/closed`, { signal: AbortSignal.timeout(800) });
    if (!response.ok) return new Set();
    const body = await response.json();
    return new Set(Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === "string") : []);
  } catch {
    return new Set();
  }
}

/** A session's task progress, even when its plugin ring is cold: the sidecar is read by id. */
async function progressOf(agentId, sessionId, plugin) {
  const found = plugin ?? (await pluginFor(agentId));
  if (!found?.port) return [];
  try {
    const response = await fetch(
      `http://127.0.0.1:${found.port}/sessions/${encodeURIComponent(sessionId)}/progress`,
      { signal: AbortSignal.timeout(800) },
    );
    if (!response.ok) return [];
    const body = await response.json();
    return Array.isArray(body?.tasks) ? body.tasks : [];
  } catch {
    return [];
  }
}

async function pluginTheme(agentId) {
  const cached = themeCache.get(agentId);
  if (cached && Date.now() - cached.at < THEME_TTL_MS) return cached.value;
  const port = await pluginPortOf(agentId);
  // A transient miss (timeout, channel reconnect, 5xx) keeps the last good theme: dropping it for a
  // poll repaints the agent in the roster hue for a few seconds and back.
  let value = cached?.value;
  if (port) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/theme`, { signal: AbortSignal.timeout(3000) });
      if (response.ok) value = await response.json();
      // an old plugin with no route cannot hold an appearance; another refusal keeps the last answer
      else if (response.status === 404) value = undefined;
    } catch {
      /* a miss keeps the last good answer; the next read tries again */
    }
  }
  themeCache.set(agentId, { at: Date.now(), value });
  return value;
}

/**
 * An agent's tags, as its plugin answers them. The plugin owns the file; the bridge only validates the
 * answer. `undefined` means this harness cannot hold tags (a 404, or a plugin that never answered), and
 * the agent is reported untagged rather than with an invented empty list. A short cache keeps a fleet
 * read from asking the same question twice; a transient miss keeps the last good answer.
 */
const tagsCache = new Map();
const TAGS_TTL_MS = 30_000;
async function pluginTags(agentId) {
  const cached = tagsCache.get(agentId);
  if (cached && Date.now() - cached.at < TAGS_TTL_MS) return cached.value;
  const port = await pluginPortOf(agentId);
  let value = cached?.value;
  if (port) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/tags`, { signal: AbortSignal.timeout(3000) });
      if (response.ok) value = normaliseTags(await response.json());
      // a harness without the route cannot hold tags; forget an earlier answer rather than keep stale ones
      else if (response.status === 404) value = undefined;
    } catch {
      /* a miss keeps the last good answer; the next read tries again */
    }
  }
  tagsCache.set(agentId, { at: Date.now(), value });
  return value;
}

/** A human's save, through the plugin that owns the file. Returns the stored list or an HTTP-shaped error. */
async function writePluginTags(agentId, tags) {
  const port = await pluginPortOf(agentId);
  if (!port) return { error: "this agent's harness is not reachable", status: 502 };
  try {
    const response = await fetch(`http://127.0.0.1:${port}/tags`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tags }),
      signal: AbortSignal.timeout(5000),
    });
    const body = await response.json().catch(() => ({}));
    if (response.status === 404) return { error: "this harness cannot hold tags", status: 501 };
    if (!response.ok) return { error: String(body?.error ?? `the harness refused (${response.status})`), status: 502 };
    const stored = normaliseTags(body);
    tagsCache.set(agentId, { at: Date.now(), value: stored });
    agentsPayloadCache.at = 0;
    return { tags: stored };
  } catch (error) {
    return { error: `the harness did not answer: ${String(error?.message ?? error)}`, status: 502 };
  }
}

/** An agent's own voice for read-aloud and calls, read through its plugin; `undefined` means it has
 *  none configured (or the plugin predates the route). Cached like tags; a miss keeps the last answer. */
const voiceCache = new Map();
const VOICE_TTL_MS = 30_000;
async function pluginVoice(agentId) {
  const cached = voiceCache.get(agentId);
  if (cached && Date.now() - cached.at < VOICE_TTL_MS) return cached.value;
  const port = await pluginPortOf(agentId);
  let value = cached?.value;
  if (port) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/voice`, { signal: AbortSignal.timeout(3000) });
      if (response.ok) value = normaliseVoice(await response.json());
      else if (response.status === 404) value = undefined;
    } catch {
      /* a miss keeps the last good answer; the next read tries again */
    }
  }
  voiceCache.set(agentId, { at: Date.now(), value });
  return value;
}

/** Human presence for the admin Users page: an open /api/events stream counts as connected, and an
 *  admin's recent console requests count too because the standalone /admin page does not open the
 *  event stream. Status is computed at projection time, so a closed stream or disabled person drops
 *  offline without another write. */
const userEventStreams = new Map();
const userConsoleSeen = new Map();
const CONSOLE_PRESENCE_TTL_MS = 30_000;
const markConsolePresence = (principal) => {
  if (principal?.kind === "user" && principal.role === "admin") {
    userConsoleSeen.set(principal.id, Date.now());
  }
};
const userIsOnline = (entry) =>
  entry?.kind === "user" &&
  entry.status === "active" &&
  ((userEventStreams.get(entry.id) ?? 0) > 0 ||
    Date.now() - (userConsoleSeen.get(entry.id) ?? 0) < CONSOLE_PRESENCE_TTL_MS);

/** An agent's scheduled work, read through its plugin; `undefined` means this harness does not report
 *  schedules (404 or a silent plugin). A short cache keeps the fleet poll from asking every 2.5 s;
 *  a transient miss keeps the last good answer. */
const schedulesCache = new Map();
const SCHEDULES_TTL_MS = 30_000;
async function pluginSchedules(agentId) {
  const cached = schedulesCache.get(agentId);
  if (cached && Date.now() - cached.at < SCHEDULES_TTL_MS) return cached.value;
  const port = await pluginPortOf(agentId);
  let value = cached?.value;
  if (port) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/schedules`, { signal: AbortSignal.timeout(3000) });
      if (response.ok) value = normaliseSchedules(await response.json());
      // an older plugin has no route: this harness cannot report schedules, not "none"
      else if (response.status === 404) value = undefined;
    } catch {
      /* a miss keeps the last good answer; the next read tries again */
    }
  }
  schedulesCache.set(agentId, { at: Date.now(), value });
  return value;
}

const agentsPayload = async (snap, other, pluginAlive = {}) => {
  const dsh = await Promise.all(
    fleet().dsh.map(async (agent) => {
      const schedules = await pluginSchedules(agent.id);
      const voice = await pluginVoice(agent.id);
      return {
        id: agent.id,
        name: agent.name,
        // tags are the agent's own file, read through its plugin; absent means "cannot hold tags"
        tags: await pluginTags(agent.id),
        theme: publicTheme(agent.id, agent.hue, await pluginTheme(agent.id)),
        ...(voice ? { voice } : {}),
        runtimes: [
          {
            id: `dsh-${agent.id}`,
            kind: "dsh",
            // the roster knows which host this harness lives on; the bridge does not guess
            host: agent.host ?? "localhost",
            instance: agent.id,
            // the channel is the runtime's door; the bridge has no loopback address to claim
            ...(channelPortFor(agent.id) ? { endpoint: "channel" } : {}),
            reachable: (snap.reach[agent.id] ?? false) || Boolean(pluginAlive[agent.id]),
            // the plugin is the only reader and writer; a down plugin is `down`, not a fallback
            implementation: pluginAlive[agent.id] ? "plugin" : undefined,
            ...(pluginAlive[agent.id]?.primarySessionId ? { primarySessionId: pluginAlive[agent.id].primarySessionId } : {}),
            // scheduled work the harness reports; absent means it cannot report any
            ...(schedules !== undefined ? { schedules } : {}),
            capabilities: {
              sessions: Boolean(pluginAlive[agent.id]),
              primarySession: false,
              tasks: false,
              approvals: false,
              // whatever the plugin answers in /describe; the bridge does not assume a harness
              artifacts: (pluginAlive[agent.id]?.capabilities ?? []).includes("artifacts"),
              modelSwitch: false,
              steering: (pluginAlive[agent.id]?.capabilities ?? []).includes("steering"),
              interrupt: (pluginAlive[agent.id]?.capabilities ?? []).includes("interrupt"),
              // per-task progress (the work rail); a plugin that does not report it stays silent
              progress: (pluginAlive[agent.id]?.capabilities ?? []).includes("progress"),
              // a voice note travels as an audio part only where the plugin says it takes one
              audioInput: (pluginAlive[agent.id]?.capabilities ?? []).includes("voice"),
              // file bytes, and whether the model itself sees an image (vision) — separate claims
              files: (pluginAlive[agent.id]?.capabilities ?? []).includes("files"),
              images: (pluginAlive[agent.id]?.capabilities ?? []).includes("images"),
              createSession: (pluginAlive[agent.id]?.capabilities ?? []).includes("create"),
              streaming: (pluginAlive[agent.id]?.capabilities ?? []).includes("stream") ? "sse" : "poll",
              // a message is delivered by the plugin and nothing else: read from the log, a runtime can be
              // looked at and not written to
              send: Boolean(pluginAlive[agent.id]),
            },
          },
        ],
      };
    }),
  );
  const others = await Promise.all(
    otherAgents().map(async (agent) => {
      const schedules = await pluginSchedules(agent.id);
      const voice = await pluginVoice(agent.id);
      return {
        id: agent.id,
        name: agent.name,
        tags: await pluginTags(agent.id),
        theme: publicTheme(agent.id, agent.hue, await pluginTheme(agent.id)),
        ...(voice ? { voice } : {}),
        runtimes: [
          {
            ...agent.runtime,
            reachable: other[agent.id]?.ok ?? false,
            ...(schedules !== undefined ? { schedules } : {}),
            // The aerie plugin advertises what it really serves (it has approvals, unlike DSH today), and
            // its absence is visible as `file` — the same rule as the DSH runtimes above.
            ...(pluginAlive[agent.id]
              ? {
                  implementation: "plugin",
                  readVia: undefined,
                  ...(pluginAlive[agent.id].primarySessionId ? { primarySessionId: pluginAlive[agent.id].primarySessionId } : {}),
                  capabilities: {
                    ...agent.runtime.capabilities,
                    sessions: true,
                    tasks: true,
                    primarySession: Boolean(pluginAlive[agent.id].primarySessionId),
                    approvals: (pluginAlive[agent.id].capabilities ?? []).includes("approvals"),
                    artifacts: (pluginAlive[agent.id].capabilities ?? []).includes("artifacts"),
                    steering: (pluginAlive[agent.id].capabilities ?? []).includes("steering"),
                    interrupt: (pluginAlive[agent.id].capabilities ?? []).includes("interrupt"),
                    progress: (pluginAlive[agent.id].capabilities ?? []).includes("progress"),
                    files: (pluginAlive[agent.id].capabilities ?? []).includes("files"),
                    images: (pluginAlive[agent.id].capabilities ?? []).includes("images"),
                    createSession: (pluginAlive[agent.id].capabilities ?? []).includes("create"),
                    streaming: (pluginAlive[agent.id].capabilities ?? []).includes("stream") ? "sse" : "poll",
                    // the plugin is up, and it is the write path: a turn can be sent
                    send: true,
                  },
                }
              : {}),
          },
        ],
      };
    }),
  );
  return [...dsh, ...others];
};

/** Probe every rostered runtime for readiness. Used by the public probe and the signed-in detail. */
async function healthAgents() {
  const [dshPlugins, otherPlugins] = await Promise.all([
    // readiness probes now, not from the 30 s cache the listing uses. A probe that misses over a slow
    // link keeps the last good describe; the channel heartbeat is what decides "disconnected".
    Promise.all(fleet().dsh.map(async (agent) => [agent.id, await pluginFor(agent.id, 2000, true)])),
    Promise.all(otherAgents().map(async (agent) => [agent.id, await agent.describe()])),
  ]);
  const plugins = Object.fromEntries(dshPlugins);
  const others = Object.fromEntries(otherPlugins);
  const agents = [
    ...fleet().dsh.map((agent) => {
      const plugin = plugins[agent.id];
      return {
        id: agent.id,
        name: agent.name,
        kind: "dsh",
        // the plugin is the only reader; a down plugin is down, not a fallback
        read: plugin ? "plugin" : "down",
        write: Boolean(plugin),
        ...(plugin ? { implementation: "plugin" } : {}),
        plugin: plugin
          ? { ok: true, ...(plugin.uptimeMs !== undefined ? { uptimeMs: plugin.uptimeMs } : {}) }
          : { ok: false },
      };
    }),
    ...fleet().other.map((agent) => {
      const plugin = others[agent.id];
      return {
        id: agent.id,
        name: agent.name,
        kind: agent.kind,
        read: plugin ? "plugin" : "down",
        write: Boolean(plugin),
        ...(plugin ? { implementation: "plugin" } : {}),
        plugin: plugin
          ? { ok: true, ...(plugin.uptimeMs !== undefined ? { uptimeMs: plugin.uptimeMs } : {}) }
          : { ok: false },
      };
    }),
  ];
  return agents;
}

/** People who hold a read grant on this agent and have at least one push device. */
function pushRecipients(agentId) {
  if (!PUSH) return [];
  return controlPlane
    .snapshot()
    .principals.filter(
      (entry) =>
        entry.kind === "user" &&
        entry.status === "active" &&
        controlPlane.can(entry, agentId, "read") &&
        PUSH.subscriptionsFor(entry.id).length > 0,
    );
}

/** The session's agent tags, from the same roster read the window uses; unknown means none. */
async function sessionTagsFor(agentId, sessionId) {
  try {
    if (fleet().dsh.some((agent) => agent.id === agentId)) {
      // Fresh read, not the cached snapshot: a session tagged a second ago must not notify in public mode.
      const live = await liveRows(agentId);
      const row = live.rows.find((session) => session.id === sessionId);
      return Array.isArray(row?.tags) ? row.tags : [];
    }
    const other = otherAgents().find((agent) => agent.id === agentId);
    if (!other) return [];
    const rows = await other.list();
    const row = Array.isArray(rows) ? rows.find((session) => session.id === sessionId) : undefined;
    return Array.isArray(row?.tags) ? row.tags : [];
  } catch {
    return [];
  }
}

async function pushTurnEvent(agentId, sessionId, { failure, task = false, message = false } = {}) {
  if (!PUSH) return;
  const dsh = fleet().dsh.find((agent) => agent.id === agentId);
  const other = dsh ? undefined : otherAgents().find((agent) => agent.id === agentId);
  if (!dsh && !other) return;
  const name = dsh?.name ?? other?.name ?? agentId;
  const runtimeId = dsh ? `dsh-${agentId}` : other.runtime.id;
  const slug = String(sessionId).replace(/^session-/, "");
  const url = `/?agent=${encodeURIComponent(agentId)}&runtime=${encodeURIComponent(runtimeId)}&session=${encodeURIComponent(slug)}`;
  const title = `${name} ${failure ? "needs you" : task ? "finished a task" : message ? "sent you a message" : "replied"}`;
  const body = failure
    ? String(failure).slice(0, 180)
    : task
      ? "A background task finished."
      : `Open Aviary to read the ${message ? "message" : "reply"}.`;
  const scope = `${agentId}/${runtimeId}|${sessionId}`;
  const recipients = pushRecipients(agentId);
  // Public mode is per recipient: only a recipient who needs the agent's own tag makes us read it.
  const prefsById = new Map(recipients.map((recipient) => [recipient.id, readPreferences(recipient.id)]));
  const needsAgentTags = recipients.some((recipient) => {
    const prefs = prefsById.get(recipient.id);
    return prefs?.privacyMode === "public" && prefs.sessionSensitivity?.[scope] === undefined;
  });
  const sensitive = needsAgentTags ? sessionIsSensitive(await sessionTagsFor(agentId, sessionId)) : false;
  for (const recipient of recipients) {
    if (pushHiddenFor(prefsById.get(recipient.id), scope, sensitive)) continue;
    await PUSH.sendTo(recipient.id, {
      title,
      body,
      url,
      tag: `session-${sessionId}`,
      urgency: failure ? "high" : "normal",
    });
  }
}

/** Bridge-owned observer: every runtime's events reach it even with no browser stream open. */
function handlePushEvent(agentId, event, data) {
  if (!PUSH) return;
  const { sessionId, ...notice } = noticeFor(event, data) ?? {};
  if (!sessionId) return;
  void pushTurnEvent(agentId, sessionId, notice).catch((error) => {
    console.warn(`aviary: push notice failed — ${error?.message ?? error}`);
  });
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    // A process monitor asks for liveness; `/healthz` is public. `/health` and `/api/health` are
    // authenticated readiness. Reserving the liveness path before the static fallback is the point:
    // an unknown path answers with the SPA shell and a 200.
    if (url.pathname === "/healthz") {
      // Liveness stays public and minimal; the deployed ref rides along so a probe can tell which
      // commit answered. Callers that check status only are unaffected; `ok` stays true as JSON.
      res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      return res.end(JSON.stringify({ ok: true, ...BUILD }));
    }
    // Magic links are minted by the admin CLI and the in-process admin API. The public request
    // endpoint would only let an unauthenticated caller create verification rows and in-memory link
    // entries; close it. `/magic-link/verify` stays open because the one-time link is the credential.
    if (AUTH_MODE === "better" && url.pathname === "/api/auth/sign-in/magic-link") {
      return json(res, 404, { error: "not found" });
    }

    // Better Auth owns `/api/auth/*` (passkey, social callbacks, magic-link verification, sessions).
    if (AUTH_MODE === "better" && (url.pathname === "/api/auth" || url.pathname.startsWith("/api/auth/"))) {
      await BETTER_HANDLER(req, res);
      return;
    }

    // The signed-out page asks which mechanisms this deployment has; it is public by design.
    if (url.pathname === "/api/auth-config") {
      return json(res, 200, {
        mode: AUTH_MODE,
        passkeys: AUTH_MODE === "better" || Boolean(ZITADEL),
        email: AUTH_MODE === "better" && MAILER.enabled,
        social: BETTER_AUTH ? BETTER_AUTH.social : {},
      });
    }

    // State-changing API calls must come from this origin. SameSite=Lax already blocks the common
    // cross-site POST; this closes the rest without putting a token in every client.
    if (
      url.pathname.startsWith("/api/") &&
      req.method !== "GET" &&
      req.method !== "HEAD" &&
      !sameOrigin(req)
    ) {
      return json(res, 403, { error: "cross-origin request refused" });
    }

    // Native device sign-in bootstrap. These three routes are public by necessity (the app has no
    // credential yet, and the approval page must read the request before the person signs in); the
    // long deviceCode is the app's secret, the short userCode is only a lookup handle, and the
    // browser approve/deny routes below require a real session. They still pass the sameOrigin check.
    if (
      url.pathname === "/api/devices/code" ||
      url.pathname === "/api/devices/token" ||
      url.pathname === "/api/devices/request"
    ) {
      if (url.pathname === "/api/devices/code") {
        if (req.method !== "POST") return json(res, 405, { error: "use POST" });
        if (!deviceRateLimit(`code:${req.socket?.remoteAddress ?? "unknown"}`, 30)) {
          return json(res, 429, { error: "too many requests — try again in a moment" });
        }
        const body = (await readJson(req, 16 * 1024)) ?? {};
        const issued = DEVICE_AUTH.begin({
          name: typeof body.name === "string" ? body.name : undefined,
          platform: typeof body.platform === "string" ? body.platform : undefined,
        });
        return json(res, 201, issued);
      }
      if (url.pathname === "/api/devices/token") {
        if (req.method !== "POST") return json(res, 405, { error: "use POST" });
        const body = (await readJson(req, 16 * 1024)) ?? {};
        const deviceCode = typeof body.deviceCode === "string" ? body.deviceCode : "";
        if (!deviceRateLimit(`token:${createHash("sha256").update(deviceCode).digest("hex")}`, 240)) {
          return json(res, 429, { error: "too many requests — try again in a moment" });
        }
        const result = DEVICE_AUTH.poll(deviceCode);
        if (result.status === "unknown") return json(res, 404, { error: "unknown device code" });
        if (result.status === "consumed") return json(res, 409, { error: "this device code was already used" });
        if (result.status === "limit") return json(res, 409, { error: "device limit reached — revoke a device first" });
        if (result.status === "approved") {
          return json(res, 200, { status: "approved", token: result.token, deviceId: result.deviceId, device: result.device });
        }
        return json(res, 200, { status: result.status, ...(result.status === "pending" ? { interval: 2 } : {}) });
      }
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      const rawCode = String(url.searchParams.get("code") ?? "");
      if (!deviceRateLimit(`lookup:${createHash("sha256").update(rawCode.toUpperCase()).digest("hex")}`, 120)) {
        return json(res, 429, { error: "too many requests — try again in a moment" });
      }
      const found = DEVICE_AUTH.lookup(rawCode);
      if (!found.found) return json(res, 404, { error: "no such device request" });
      return json(res, 200, found.request);
    }

    if (url.pathname === "/api/auth/login") {
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      if (AUTH_MODE !== "oidc") return json(res, 404, { error: "authentication is off" });
      try {
        const { url: target, state } = await OIDC.begin({
          returnTo: safeReturnTo(url.searchParams.get("return_to") ?? "/"),
        });
        res.writeHead(302, {
          location: target,
          // bind the callback to this browser; the pending verifier stays server-side
          "set-cookie": serializeCookie(OIDC_COOKIE, state, { maxAge: 600, secure: SECURE_COOKIES }),
          "cache-control": "no-store",
        });
        return res.end();
      } catch (error) {
        console.error(
          `aviary: sign-in unavailable — ${error?.message ?? error}${error?.cause?.code ? ` (${error.cause.code})` : ""}`,
        );
        return authPage(
          res,
          502,
          "sign-in unavailable",
          "The identity provider could not be reached. Try again in a moment.",
          "/api/auth/login?return_to=/",
          "try again",
        );
      }
    }

    if (url.pathname === "/api/auth/callback") {
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      if (AUTH_MODE !== "oidc") return json(res, 404, { error: "authentication is off" });
      const refusal = url.searchParams.get("error");
      if (refusal) {
        return authPage(res, 400, "sign-in refused", url.searchParams.get("error_description") || refusal);
      }
      const state = url.searchParams.get("state") ?? "";
      const cookies = parseCookies(req.headers.cookie);
      if (!state || !cookies[OIDC_COOKIE] || state !== cookies[OIDC_COOKIE]) {
        return authPage(
          res,
          400,
          "sign-in expired",
          "Start the sign-in again from Aviary.",
          "/api/auth/login?return_to=/",
          "try again",
        );
      }
      try {
        const { claims, returnTo } = await OIDC.complete({ code: url.searchParams.get("code") ?? "", state });
        const who = bindPrincipal(claims);
        if (!who) {
          const email = typeof claims.email === "string" ? claims.email : "";
          console.error(
            `aviary: sign-in refused — sub=${claims.sub ?? "?"} email=${email || "(none)"} verified=${claims.email_verified === true}`,
          );
          const message = email
            ? `This account (${email}) is not invited to this deployment.`
            : "The identity provider did not include an email address for this account.";
          return authPage(res, 403, "not a member", message);
        }
        const session = controlPlane.createSession(who.id, {
          authTime: Number.isFinite(Number(claims.auth_time)) ? Number(claims.auth_time) * 1000 : Date.now(),
        });
        controlPlane.audit("auth.login", who.id, "session", { issuer: claims.iss, subject: claims.sub });
        res.writeHead(302, {
          location: safeReturnTo(returnTo),
          "set-cookie": [
            serializeCookie(SESSION_COOKIE, session.secret, {
              maxAge: SESSION_MAX_AGE,
              secure: SECURE_COOKIES,
            }),
            serializeCookie(OIDC_COOKIE, "", { maxAge: 0, secure: SECURE_COOKIES }),
          ],
          "cache-control": "no-store",
        });
        return res.end();
      } catch (error) {
        const message = String(error?.message ?? error);
        console.error(
          `aviary: sign-in failed — ${message}${error?.cause?.code ? ` (${error.cause.code})` : ""}`,
        );
        const friendly = /fetch failed|timeout|aborted|timed out/i.test(message)
          ? "The identity provider could not be reached. Try again in a moment."
          : message;
        return authPage(res, 400, "sign-in failed", friendly, "/api/auth/login?return_to=/", "try again");
      }
    }

    if (url.pathname === "/api/auth/logout") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
      if (cookie) {
        const who = controlPlane.principalBySession(cookie);
        controlPlane.destroySession(cookie);
        if (who) controlPlane.audit("auth.logout", who.id, "session", {});
      }
      res.writeHead(204, {
        "set-cookie": serializeCookie(SESSION_COOKIE, "", { maxAge: 0, secure: SECURE_COOKIES }),
      });
      return res.end();
    }

    // Agent onboarding: a one-time link handed to the agent. The agent reads the link page / JSON
    // guide, claims the link, installs its plugin, stores runtime credentials at 0600 and checks its
    // first Aviary call. There is no human session; the token is agent-bound, single-use and hashed.
    if (url.pathname === "/api/onboarding") {
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      const accept = String(req.headers.accept ?? "");
      if (accept.includes("text/html")) {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          ...SECURITY_HEADERS,
        });
        return res.end(onboardingPageHtml(PUBLIC_URL));
      }
      return json(res, 200, onboardingGuide(PUBLIC_URL));
    }
    if (url.pathname === "/api/onboarding/enroll.mjs") {
      if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "use GET" });
      const path = join(PLUGIN_DIR, "enroll.mjs");
      if (!existsSync(path)) return json(res, 404, { error: "onboarding script is not installed" });
      const body = readFileSync(path);
      res.writeHead(200, {
        "content-type": "text/javascript; charset=utf-8",
        "cache-control": "no-store",
        ...SECURITY_HEADERS,
      });
      return res.end(req.method === "HEAD" ? undefined : body);
    }
    if (url.pathname === "/api/onboarding/inspect") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      const body = (await readJson(req, 16 * 1024)) ?? {};
      const inspected = controlPlane.inspectEnrollment({ token: String(body.token ?? "") });
      if (!inspected.valid || !inspected.agent) return json(res, 200, inspected);
      const plan = onboardingPlan({
        publicUrl: PUBLIC_URL,
        agentId: inspected.agent.id,
        agentName: inspected.agent.name,
        adminId: inspected.announce?.id,
      });
      return json(res, 200, {
        ...inspected,
        connect: plan.connect,
        appearance: plan.appearance,
        announce: { ...plan.announce, ...(inspected.announce ? { to: inspected.announce } : {}) },
      });
    }
    // The bootstrap fetches the plugin bundle with the onboarding token before claiming the link, so a
    // failed install never consumes the one-time link. Inspecting does not consume it either.
    if (url.pathname === "/api/onboarding/plugin") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      const body = (await readJson(req, 16 * 1024)) ?? {};
      const inspected = controlPlane.inspectEnrollment({ token: String(body.token ?? "") });
      if (!inspected.valid) return json(res, 403, { error: `this onboarding link is ${inspected.status}` });
      return json(res, 200, readPluginBundle(PLUGIN_DIR));
    }
    if (url.pathname === "/api/onboard") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      const body = (await readJson(req, 32 * 1024)) ?? {};
      try {
        const result = controlPlane.consumeEnrollment({
          token: String(body.token ?? ""),
          runtime: {
            ...(typeof body.runtimeId === "string" && body.runtimeId.trim() ? { id: body.runtimeId } : {}),
            ...(typeof body.host === "string" && body.host.trim() ? { host: body.host } : {}),
            ...(typeof body.instance === "string" && body.instance.trim() ? { instance: body.instance } : {}),
            ...(body.port !== undefined ? { port: Number(body.port) } : {}),
            ...(body.rpc !== undefined ? { rpc: Number(body.rpc) } : {}),
            capabilities: Array.isArray(body.capabilities) ? body.capabilities : [],
          },
          activate: true,
          actor: "onboarding",
        });
        // one live runtime per agent: retire old channel tokens before minting the new one
        revokeTokens(result.agent.id);
        const { token: runtimeToken } = issueToken({ agent: result.agent.id, runtime: result.runtime.id });
        const plan = onboardingPlan({
          publicUrl: PUBLIC_URL,
          agentId: result.agent.id,
          agentName: result.agent.name,
          adminId: result.announce?.id,
        });
        // The onboarding announcement opens a new Aviary chat with the administrator who minted the
        // link; give that agent→admin edge the one access cell it needs (unless the admin removed it).
        if (result.announce?.id) {
          try {
            const from = { kind: "agent", id: result.agent.id };
            const to = { kind: "human", id: result.announce.id };
            if (!A2A_POLICY.cellFor(from, to)) {
              A2A_POLICY.patch({
                cell: { from: result.agent.id, to: { kind: "human", id: result.announce.id }, access: true, basis: "agent onboarding announcement" },
              });
              controlPlane.audit("a2a.policy.patch", "onboarding", "a2a-policy", { cells: 1, accessOn: 1 });
            }
          } catch (error) {
            console.warn(`aviary: onboarding announcement access was not added — ${error?.message ?? error}`);
          }
        }
        controlPlane.audit("agent.onboard", "onboarding", result.agent.id, {
          runtimeId: result.runtime.id,
          ...(result.requiresApproval ? { requiresApproval: true } : {}),
        });
        return json(res, 200, {
          contract: 1,
          agent: result.agent,
          bridge: PUBLIC_URL,
          ...(result.requiresApproval ? { requiresApproval: true } : {}),
          runtime: {
            id: result.runtime.id,
            token: runtimeToken,
            secret: result.secret,
            status: result.runtime.status,
          },
          plugin: {
            kind: "dsh",
            package: "dsh-aviary",
            files: `${PUBLIC_URL}/api/onboard/plugin`,
          },
          connect: plan.connect,
          appearance: plan.appearance,
          announce: { ...plan.announce, ...(result.announce ? { to: result.announce } : {}) },
          firstSteps: [
            "restart the harness profile so the plugin loads and opens the runtime channel",
            `test the channel: ${plan.connect.test}`,
            `set your avatar: write ${plan.appearance.file} with ${JSON.stringify(plan.appearance.example)} and a portrait image beside it`,
            `announce success in a new Aviary chat with the administrator: ${plan.announce.command}`,
          ],
        });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }
    if (url.pathname === "/api/onboard/plugin") {
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""));
      const record = bearer?.[1] ? runtimeRecordFor(bearer[1]) : undefined;
      if (!record || record.admin) {
        return json(res, 401, { error: "a valid runtime token is required" });
      }
      return json(res, 200, readPluginBundle(PLUGIN_DIR));
    }
    if (url.pathname === "/enroll") {
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      const accept = String(req.headers.accept ?? "");
      if (accept.includes("application/json")) return json(res, 200, onboardingGuide(PUBLIC_URL));
      res.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        ...SECURITY_HEADERS,
      });
      return res.end(onboardingPageHtml(PUBLIC_URL));
    }

    // A runtime consumes its one-time enrollment link. This is the machine's bootstrap credential,
    // not a human session: the token is scoped to one agent, hashed at rest, and lands pending.
    if (url.pathname === "/api/enroll") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      const body = (await readJson(req, 32 * 1024)) ?? {};
      try {
        const result = controlPlane.consumeEnrollment({
          token: String(body.token ?? ""),
          runtime: {
            id: String(body.runtimeId ?? ""),
            host: body.host,
            instance: body.instance,
            port: body.port,
            rpc: body.rpc,
            capabilities: body.capabilities,
          },
          actor: String(body.runtimeId ?? "enrollment"),
        });
        return json(res, 200, {
          agentId: result.agent.id,
          runtimeId: result.runtime.id,
          secret: result.secret,
          status: result.runtime.status,
        });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    // Standard A2A edge for external peers: AgentCard discovery and JSON-RPC message/send/tasks/get.
    // The peer authenticates with a bearer token whose SHA-256 is configured in the policy; its peer
    // id is an agent principal in the sharing matrix, and every submission goes through the same hub
    // store, policy, retries and audit as an internal agent. `/api/a2a/edge/<agent>` is the canonical
    // CloudFront-routed path; `/a2a/<agent>` remains an alias for direct/origin access.
    const edgePath = url.pathname.startsWith("/a2a/")
      ? url.pathname
      : url.pathname.startsWith("/api/a2a/edge/")
        ? `/a2a/${url.pathname.slice("/api/a2a/edge/".length)}`
        : undefined;
    if (edgePath) {
      const parts = edgePath
        .split("/")
        .filter(Boolean)
        .map((piece) => {
          try {
            return decodeURIComponent(piece);
          } catch {
            return piece;
          }
        });
      const agentId = parts[1];
      const findAgent = (id) => {
        if (!id) return undefined;
        const row = a2aAgentRows().find((agent) => agent.id === id);
        if (row) return row;
        const stored = controlPlane.snapshot().agents.find((agent) => agent.id === id && agent.status === "active");
        return stored ? { id: stored.id, name: stored.name } : undefined;
      };
      const agent = findAgent(agentId);
      if (!agent) return json(res, 404, { error: "no such agent" });
      if (
        req.method === "GET" &&
        parts[2] === ".well-known" &&
        (parts[3] === "agent-card.json" || parts[3] === "agent.json")
      ) {
        const profile = ROSTER.get(agent.id) ?? ROSTER.get(agentId);
        const skills = [...new Set([...(profile?.skills ?? []), ...(profile?.expertise ?? [])])];
        return json(
          res,
          200,
          buildAgentCard({
            agentId: agent.id,
            agentName: agent.name,
            publicUrl: PUBLIC_URL,
            ...(profile?.introduction ? { description: profile.introduction } : profile?.role ? { description: profile.role } : {}),
            ...(skills.length ? { skills } : {}),
          }),
        );
      }
      if (req.method === "POST" && parts.length === 2) {
        const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""));
        const peer = bearer?.[1] ? A2A_POLICY.authenticatePeer(bearer[1]) : undefined;
        if (!peer) return json(res, 401, { error: "A2A peer token is required" });
        const body = (await readJson(req, 512 * 1024)) ?? {};
        const rid = body?.id ?? null;
        const rpc = (result) => json(res, 200, { jsonrpc: "2.0", id: rid, result });
        const rpcError = (code, message) =>
          json(res, 200, {
            jsonrpc: "2.0",
            id: rid,
            error: { code, message: String(message ?? "error").slice(0, 500) },
          });
        const method = body?.method;
        try {
          if (method === "message/send" || method === "SendMessage") {
            const decoded = decodeStandardSend(body.params, { peerId: peer.id });
            const result = A2A.submit(
              { ...decoded.body, to: agentId },
              { sender: { kind: "agent", id: peer.id } },
            );
            if (result.request?.state === "rejected") {
              return rpcError(-32001, `rejected: ${result.request.error ?? result.request.reason ?? "policy"}`);
            }
            return rpc(
              taskOf({
                request: result.request,
                messages: result.message ? [result.message] : [],
                thread: result.thread,
              }),
            );
          }
          if (method === "tasks/get" || method === "GetTask") {
            const taskId = body?.params?.id ?? body?.params?.taskId;
            if (typeof taskId !== "string" || !taskId) return rpcError(-32602, "task id is required");
            const detail = await withFileUrls(A2A.getRequest({ id: taskId, viewer: { kind: "agent", id: peer.id } }));
            return rpc(taskOf(detail));
          }
          if (method === "tasks/cancel" || method === "CancelTask") {
            const taskId = body?.params?.id ?? body?.params?.taskId;
            if (typeof taskId !== "string" || !taskId) return rpcError(-32602, "task id is required");
            const viewer = { kind: "agent", id: peer.id };
            try {
              A2A.cancel({ id: taskId, by: viewer });
            } catch (error) {
              // A task that already ended is returned as it stands; anything else is the caller's error.
              if (Number(error?.status) === 403) return rpcError(-31603, error.message);
              if (Number(error?.status) !== 409) throw error;
            }
            return rpc(taskOf(await withFileUrls(A2A.getRequest({ id: taskId, viewer }))));
          }
          return rpcError(-32601, `method not found: ${String(method ?? "<body>")}`);
        } catch (error) {
          const code = Number.isInteger(error?.jsonrpcCode)
            ? error.jsonrpcCode
            : Number(error?.status) === 404
              ? -32001
              : -32602;
          return rpcError(code, error?.message ?? error);
        }
      }
      return json(res, 405, { error: "use GET agent card or POST JSON-RPC" });
    }

    // Runtime-token A2A endpoints: the agent's plugin sends, reports state and reads through the hub.
    // The token record binds the caller to one agent; no payload field can claim another agent. A
    // deployment admin token speaks here as its own agent principal, with no runtime behind it —
    // which is what lets a test harness drive the channel without borrowing a fleet agent's token.
    if (url.pathname.startsWith("/api/a2a/runtime/")) {
      const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""));
      const record = bearer?.[1] ? runtimeRecordFor(bearer[1]) : undefined;
      if (!record) return json(res, 401, { error: "a valid runtime token is required" });
      const viewer = { kind: "agent", id: record.agent };
      const receipt = (result) => ({
        requestId: result.request?.id,
        messageId: result.message?.id,
        threadId: result.message?.threadId ?? result.thread?.id,
        state: result.request?.state,
        ...(result.request?.sessionId ? { sessionId: result.request.sessionId } : {}),
        duplicate: Boolean(result.duplicate),
      });
      try {
        if (url.pathname === "/api/a2a/runtime/messages") {
          if (req.method !== "POST") return json(res, 405, { error: "use POST" });
          const body = (await readJson(req, 512 * 1024)) ?? {};
          const result = A2A.submit(body, { sender: viewer });
          return json(res, result.httpStatus ?? (result.duplicate ? 200 : 202), {
            ...receipt(result),
            ...result,
            ...(result.request?.state === "rejected" ? { error: result.request.error ?? result.request.reason ?? "rejected" } : {}),
          });
        }
        const stateRoute = url.pathname.match(/^\/api\/a2a\/runtime\/requests\/([^/]+)\/state$/);
        if (stateRoute) {
          if (req.method !== "POST") return json(res, 405, { error: "use POST" });
          const body = (await readJson(req, 512 * 1024)) ?? {};
          const result = A2A.pluginState({
            agentId: record.agent,
            requestId: decodeURIComponent(stateRoute[1]),
            ...body,
          });
          return json(res, 200, result);
        }
        const cancelRoute = url.pathname.match(/^\/api\/a2a\/runtime\/requests\/([^/]+)\/cancel$/);
        if (cancelRoute) {
          const response = await a2aCancel(req, decodeURIComponent(cancelRoute[1]), viewer);
          return json(res, response.status, response.body);
        }
        const requestRoute = url.pathname.match(/^\/api\/a2a\/runtime\/requests\/([^/]+)$/);
        if (requestRoute) {
          if (req.method !== "GET") return json(res, 405, { error: "use GET" });
          return json(res, 200, await withFileUrls(A2A.getRequest({ id: decodeURIComponent(requestRoute[1]), viewer })));
        }
        if (url.pathname === "/api/a2a/runtime/directory" || url.pathname === "/api/a2a/runtime/agents") {
          if (req.method !== "GET") return json(res, 405, { error: "use GET" });
          return json(res, 200, await a2aDirectoryFor(record.agent, { admin: Boolean(adminForToken(bearer?.[1])) }));
        }
        if (url.pathname === "/api/a2a/runtime/uploads") {
          if (req.method !== "POST") return json(res, 405, { error: "use POST" });
          const body = (await readJson(req, 128 * 1024)) ?? {};
          const ticket = await OBJECT_STORE.createUpload({
            agent: record.agent,
            owner: `agent:${record.agent}`,
            name: body.name,
            mime: body.mime,
            size: body.size,
            sha256: body.sha256,
          });
          const uploadUrl =
            OBJECT_STORE.backend === "local"
              ? `/api/a2a/runtime/uploads/${encodeURIComponent(ticket.id)}/content`
              : ticket.upload.url;
          return json(res, 201, { ...ticket, upload: { ...ticket.upload, url: uploadUrl } });
        }
        const uploadContent = url.pathname.match(/^\/api\/a2a\/runtime\/uploads\/([^/]+)\/content$/);
        if (uploadContent) {
          if (req.method !== "PUT") return json(res, 405, { error: "use PUT" });
          if (OBJECT_STORE.backend !== "local") return json(res, 404, { error: "upload directly to the storage URL" });
          const id = decodeURIComponent(uploadContent[1]);
          const row = OBJECT_STORE.getRawRow(id);
          if (!row || row.owner !== `agent:${record.agent}` || row.agent !== record.agent) {
            return json(res, 404, { error: "no such upload" });
          }
          const bytes = await readBytes(req, OBJECT_STORE.maxBytes);
          await OBJECT_STORE.writeLocalUpload(id, bytes);
          return json(res, 200, { id, status: "pending" });
        }
        const uploadComplete = url.pathname.match(/^\/api\/a2a\/runtime\/uploads\/([^/]+)\/complete$/);
        if (uploadComplete) {
          if (req.method !== "POST") return json(res, 405, { error: "use POST" });
          const id = decodeURIComponent(uploadComplete[1]);
          const row = OBJECT_STORE.getRawRow(id);
          if (!row || row.owner !== `agent:${record.agent}` || row.agent !== record.agent) {
            return json(res, 404, { error: "no such upload" });
          }
          const file = await OBJECT_STORE.completeUpload({ id, owner: `agent:${record.agent}` });
          EVENT_LOG.append({ type: "aviary/file", agent: file.agent, data: { file } });
          return json(res, 200, { ...file, objectId: file.id });
        }
        if (url.pathname === "/api/a2a/runtime/threads") {
          if (req.method !== "GET") return json(res, 405, { error: "use GET" });
          return json(res, 200, A2A.listThreads({ viewer, limit: Number(url.searchParams.get("limit")) || undefined }));
        }
        const threadRoute = url.pathname.match(/^\/api\/a2a\/runtime\/threads\/([^/]+)$/);
        if (threadRoute) {
          if (req.method !== "GET") return json(res, 405, { error: "use GET" });
          return json(res, 200, await withFileUrls(A2A.getThread({ id: decodeURIComponent(threadRoute[1]), viewer })));
        }
        return json(res, 404, { error: "no such endpoint" });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    // External operator claim: a one-time link minted by the target owner. GET describes the
    // protocol; POST consumes the hashed claim token and returns the operator bearer exactly once.
    // This is the only unauthenticated operator endpoint, and its rate limit is per source address.
    if (url.pathname === "/api/operators/claim") {
      if (req.method === "GET") {
        return json(res, 200, {
          contract: 1,
          kind: "aviary-operator-claim",
          method: "POST",
          path: `${PUBLIC_URL}/api/operators/claim`,
          body: { claimToken: "<the fragment of this claim link>" },
          note: "the claim link is one-time; the returned operator token is shown once and never again",
        });
      }
      if (req.method !== "POST") return json(res, 405, { error: "use GET or POST" });
      if (claimRateLimited(req)) return json(res, 429, { error: "too many claim attempts" });
      const body = (await readJson(req, 16 * 1024)) ?? {};
      try {
        const result = claimOperatorInvite({ claimToken: String(body.claimToken ?? "") });
        controlPlane.audit("operator.claim", operatorActorName(result.operator), result.operator.id, {
          scopes: result.operator.scopes,
          ...(result.operator.homeBridge ? { homeBridge: result.operator.homeBridge } : {}),
          ...(result.operator.homeAgent ? { homeAgent: result.operator.homeAgent } : {}),
          ip: req.socket?.remoteAddress ?? null,
        });
        res.setHeader("cache-control", "no-store");
        return json(res, 200, {
          contract: 1,
          kind: "aviary-operator-credential",
          operator: result.operator,
          bridge: PUBLIC_URL,
          token: result.token,
        });
      } catch (error) {
        controlPlane.audit("operator.claim_denied", "operator:unknown", url.pathname, {
          method: req.method,
          reason: String(error?.message ?? error).slice(0, 200),
          ip: req.socket?.remoteAddress ?? null,
        });
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    // Every remaining /api route and readiness need a principal. `off` is the dev/test door only.
    let principal;
    let authChannel = "session";
    // The external operator behind an `avo_` bearer, when there is one. Operators are scoped
    // service accounts: accepted only on the administration surface, never workspace members.
    let operatorActor;
    // The device a bearer authenticated for this request, when there is one. Used to mark the current
    // device in settings and to close that device's SSE stream as soon as it is revoked.
    let deviceAuth;
    const authHeader = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""));
    const bearerToken = authHeader?.[1];
    const adminSurface = url.pathname === "/api/admin" || url.pathname.startsWith("/api/admin/");
    // An operator bearer is authoritative wherever it appears: invalid/expired/revoked fails closed
    // and never falls through to a signed-in person's cookie; valid only opens /api/admin/*.
    if (bearerToken && /^avo(?:i)?_/.test(bearerToken)) {
      const auth = authenticateOperatorToken(bearerToken);
      if (auth.reason !== "ok" || !auth.operator) {
        controlPlane.audit(
          "operator.auth_denied",
          auth.operator ? operatorActorName(auth.operator) : "operator:unknown",
          url.pathname,
          { method: req.method, reason: auth.reason },
        );
        return json(res, 401, { error: "this operator credential is not valid" });
      }
      if (!adminSurface) {
        controlPlane.audit("operator.denied", operatorActorName(auth.operator), url.pathname, {
          method: req.method,
          reason: "outside_admin_surface",
        });
        return json(res, 403, { error: "operator credentials are only valid on the administration API" });
      }
      operatorActor = auth.operator;
      principal = principalForOperator(auth.operator);
      authChannel = "operator";
    }
    // The administration API also opens to an agent admin: a bearer that names one. A bearer that
    // names none is refused here rather than quietly falling through to a session cookie, so a stale
    // or mistaken token never borrows a signed-in person's authority. Native device tokens are
    // deliberately not accepted here: the administration console stays browser-only.
    if (!operatorActor && adminSurface) {
      if (bearerToken) {
        principal = adminForToken(bearerToken);
        authChannel = "admin-token";
        if (!principal) return json(res, 403, { error: "this token does not name an agent admin" });
      }
    }
    if (!principal && (url.pathname.startsWith("/api/") || url.pathname === "/health")) {
      const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization ?? ""));
      // A presented device bearer is authoritative: a revoked/expired/disabled device fails instead
      // of falling through to a browser cookie that happens to be in the jar.
      if (bearer && bearer[1].startsWith("avd_")) {
        const device = DEVICE_AUTH.authenticate(bearer[1]);
        const owner = device ? controlPlane.findById(device.ownerId) : undefined;
        if (!device || !owner || owner.kind !== "user" || owner.status !== "active") {
          return json(res, 401, { error: "this device is no longer signed in" });
        }
        principal = owner;
        deviceAuth = device;
        authChannel = "device";
      } else if (AUTH_MODE === "better") {
        const session = await BETTER_AUTH.auth.api.getSession({ headers: fromNodeHeaders(req.headers) });
        if (!session) return json(res, 401, { error: "sign in required" });
        principal = principalForBetterAuth(session.user);
        if (!principal) return json(res, 403, { error: "not a member of this deployment" });
        authChannel = "better-session";
      } else if (AUTH_MODE === "off") {
        principal = controlPlane.adminPrincipal();
        if (!principal) return json(res, 503, { error: "the control plane has no principal" });
        authChannel = "off";
      } else {
        const cookie = parseCookies(req.headers.cookie)[SESSION_COOKIE];
        principal = cookie ? controlPlane.principalBySession(cookie) : undefined;
        if (!principal) return json(res, 401, { error: "sign in required" });
        authChannel = "cookie-session";
      }
    }
    if (adminSurface) markConsolePresence(principal);

    // Liveness stays public (`/healthz`); readiness is for signed-in members, so an unknown caller
    // cannot use the expensive fleet probe as an amplifier. The body remains the minimal shape.
    if (url.pathname === "/health") {
      const agents = await healthAgents();
      const { status, body } = healthSummary(agents, { uptimeMs: Math.round(process.uptime() * 1000) });
      return json(res, status, {
        ok: body.ok,
        asOf: body.asOf,
        ...(body.uptimeMs !== undefined ? { uptimeMs: body.uptimeMs } : {}),
        ...BUILD,
      });
    }

    // Web Push for installed/background clients. The key is the bridge's own; subscriptions are
    // per person, so grants (not device tokens) decide who receives a turn notice.
    if (url.pathname === "/api/push/key") {
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      if (!PUSH) return json(res, 501, { error: "notifications are not configured on this bridge" });
      return json(res, 200, { key: PUSH.publicKey });
    }
    if (url.pathname === "/api/push/subscribe") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      if (!PUSH) return json(res, 501, { error: "notifications are not configured on this bridge" });
      const body = (await readJson(req)) ?? {};
      try {
        const devices = PUSH.subscribe(principal.id, body);
        controlPlane.audit("push.subscribe", principal.id, "self", { devices });
        return json(res, 200, { ok: true, devices });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }
    if (url.pathname === "/api/push/unsubscribe") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      if (!PUSH) return json(res, 501, { error: "notifications are not configured on this bridge" });
      const body = (await readJson(req)) ?? {};
      const removed = PUSH.unsubscribe(principal.id, body.endpoint);
      if (removed) controlPlane.audit("push.unsubscribe", principal.id, "self", { removed });
      return json(res, 200, { ok: true, removed });
    }
    if (url.pathname === "/api/push/test") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      if (!PUSH) return json(res, 501, { error: "notifications are not configured on this bridge" });
      const result = await PUSH.sendTo(principal.id, {
        title: "Aviary",
        body: "Notifications are on for this device.",
        url: "/",
        tag: "aviary-test",
      });
      return json(res, 200, { ok: true, sent: result.sent });
    }

    /** Invisible is 404; visible without the requested capability is 403. */
    const requireAgent = (agentId, cap = "read") => {
      if (!agentId || controlPlane.agentStatus(agentId) === "disabled" || !controlPlane.can(principal, agentId, "read")) {
        throw Object.assign(new Error("no such agent"), { status: 404 });
      }
      if (cap !== "read" && !controlPlane.can(principal, agentId, cap)) {
        throw Object.assign(new Error(`this agent does not grant ${cap}`), { status: 403 });
      }
      return agentId;
    };

    /** The external operator principal behind an `avo_` bearer, when there is one. */
    const isOperator = Boolean(operatorActor);
    /** Who the audit names: a person by id, an agent admin as `agent:<id>`, an operator with its home. */
    const adminActor = isOperator
      ? operatorActorName(operatorActor)
      : principal?.kind === "agent"
        ? `agent:${principal.id}`
        : principal?.id;

    const operatorAuditDetail = () =>
      operatorActor
        ? {
            actorType: "operator",
            actorId: operatorActor.id,
            ...(operatorActor.homeBridge ? { homeBridge: operatorActor.homeBridge } : {}),
            ...(operatorActor.homeAgent ? { homeAgent: operatorActor.homeAgent } : {}),
          }
        : {};

    const auditOperatorDenied = (reason, scope) => {
      if (!operatorActor) return;
      controlPlane.audit("operator.denied", adminActor, `${req.method} ${url.pathname}`, {
        ...operatorAuditDetail(),
        ...(scope ? { requiredScope: scope } : {}),
        reason,
        ip: req.socket?.remoteAddress ?? null,
      });
    };

    /**
     * The deployment administrator: a human admin or a local agent admin passes unchanged. An
     * external operator passes only with the route's explicitly mapped scope; passing no scope
     * means the route is owner/local-admin only (operators are denied by default).
     */
    const requireAdmin = (scope) => {
      if (isOperator) {
        if (!scope || !operatorActor.scopes.includes(scope)) {
          auditOperatorDenied(scope ? "missing_scope" : "admin_only", scope);
          throw Object.assign(new Error(scope ? `this operator does not grant ${scope}` : "admin only"), {
            status: 403,
          });
        }
        return;
      }
      if (principal?.role !== "admin") throw Object.assign(new Error("admin only"), { status: 403 });
    };

    /** Operator lifecycle is human-owner only: never an external operator or a local agent admin. */
    const requireHumanAdmin = () => {
      if (isOperator) {
        auditOperatorDenied("human_admin_only");
        throw Object.assign(new Error("human administrator only"), { status: 403 });
      }
      if (principal?.role !== "admin" || principal?.kind !== "user") {
        throw Object.assign(new Error("human administrator only"), { status: 403 });
      }
    };

    /** An agent a grant can point at: a deployment roster agent, a deployment token or one created here. */
    const agentExists = (agentId) => {
      if (controlPlane.agentRemoved(agentId)) return false;
      if (controlPlane.adminAgents().agents.some((agent) => agent.id === agentId)) return true;
      if (deploymentAdminAccounts().some((account) => account.id === agentId)) return true;
      try {
        const roster = fleetAll();
        return [...roster.dsh, ...roster.other].some((agent) => agent.id === agentId);
      } catch {
        return false;
      }
    };

    /**
     * Mint one sign-in link for a person and try to email it with SES. The link comes back either way,
     * so an admin can copy it when mail is unavailable; the audit records the delivery outcome, never
     * the token.
     */
    const sendSignInLink = async (req, target) => {
      if (AUTH_MODE === "better") {
        await BETTER_AUTH.auth.api.signInMagicLink({
          body: { email: target.email, callbackURL: `${PUBLIC_URL}/` },
          headers: fromNodeHeaders(req.headers),
        });
        const link = BETTER_AUTH.takeMagicLink(target.email);
        if (!link) throw new Error("the auth provider did not return a sign-in link");
        const minutes = BETTER_AUTH.magicLinkTtlMinutes;
        let emailed = false;
        let emailError;
        if (MAILER.enabled) {
          try {
            await MAILER.sendSignIn({ to: target.email, link, minutes });
            emailed = true;
          } catch (error) {
            emailError = String(error?.message ?? error);
          }
        } else {
          emailError = `email is not configured on this bridge (${MAILER.reason})`;
        }
        controlPlane.markInvited(target.id);
        controlPlane.audit("admin.sign_in_link", adminActor, target.id, {
          kind: "sign-in",
          emailed,
          ...(emailError ? { emailError } : {}),
        });
        return {
          link,
          expiresIn: formatExpiry(minutes),
          kind: "sign-in",
          emailed,
          to: target.email,
          ...(emailError ? { emailError } : {}),
        };
      }
      if (!ZITADEL) throw Object.assign(new Error("sign-in links are not configured on this bridge"), { status: 501 });
      const result = await ZITADEL.createPasskeyLink(target.email);
      controlPlane.markInvited(target.id);
      controlPlane.audit("admin.passkey_link", adminActor, target.id, { userId: result.userId });
      return {
        link: result.link,
        expiresIn: result.expiresIn,
        kind: "passkey",
        emailed: false,
        to: target.email,
      };
    };

    // The communication hub, human side. Visibility follows the thread's participants (agents and
    // humans); a deployment admin can audit all threads. H2A uses the same mechanism as A2A.
    const a2aViewer = {
      kind: "human",
      id: principal?.id,
      admin: principal?.role === "admin",
    };
    if (url.pathname === "/api/a2a/threads") {
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      return json(res, 200, A2A.listThreads({ viewer: a2aViewer, limit: Number(url.searchParams.get("limit")) || undefined }));
    }
    const a2aThreadMessage = url.pathname.match(/^\/api\/a2a\/threads\/([^/]+)\/messages$/);
    if (a2aThreadMessage) {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      try {
        const threadId = decodeURIComponent(a2aThreadMessage[1]);
        const body = (await readJson(req, 512 * 1024)) ?? {};
        const result = A2A.humanMessage({
          threadId,
          by: { kind: "human", id: principal.id, name: principal.displayName },
          body,
        });
        controlPlane.audit("a2a.message", principal.id, result.request?.target?.id ?? threadId, {
          requestId: result.request?.id,
          state: result.request?.state,
          threadId,
        });
        return json(res, result.httpStatus ?? (result.duplicate ? 200 : 202), result);
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }
    const a2aThread = url.pathname.match(/^\/api\/a2a\/threads\/([^/]+)$/);
    if (a2aThread) {
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      try {
        return json(res, 200, await withFileUrls(A2A.getThread({ id: decodeURIComponent(a2aThread[1]), viewer: a2aViewer })));
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }
    const a2aCancelRoute = url.pathname.match(/^\/api\/a2a\/requests\/([^/]+)\/cancel$/);
    if (a2aCancelRoute) {
      const id = decodeURIComponent(a2aCancelRoute[1]);
      const response = await a2aCancel(req, id, a2aViewer);
      if (response.status === 200) {
        const { request } = response.body;
        const mine = request.requester.kind === "human" && request.requester.id === principal.id;
        controlPlane.audit("a2a.cancel", principal.id, (mine ? request.target : request.requester).id, {
          requestId: id,
          side: mine ? "requester" : "target",
        });
      }
      return json(res, response.status, response.body);
    }
    const a2aOne = url.pathname.match(/^\/api\/a2a\/requests\/([^/]+)$/);
    if (a2aOne) {
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      try {
        return json(res, 200, await withFileUrls(A2A.getRequest({ id: decodeURIComponent(a2aOne[1]), viewer: a2aViewer })));
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }
    if (url.pathname === "/api/a2a/messages") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      try {
        const body = (await readJson(req, 512 * 1024)) ?? {};
        const sender = { kind: "human", id: principal.id, name: principal.displayName };
        if (typeof body.threadId === "string" && body.threadId.trim()) {
          const result = A2A.humanMessage({ threadId: body.threadId.trim(), by: sender, body });
          controlPlane.audit("a2a.message", principal.id, result.request?.target?.id ?? body.threadId.trim(), {
            requestId: result.request?.id,
            state: result.request?.state,
            threadId: body.threadId.trim(),
          });
          return json(res, result.httpStatus ?? (result.duplicate ? 200 : 202), result);
        }
        const to = body.to;
        const toKind = typeof to === "object" && to ? to.kind ?? (to.user && !to.agent ? "human" : "agent") : "agent";
        const toId = typeof to === "string" ? to : to && typeof to === "object" ? to.id ?? to.agent ?? to.user : undefined;
        if (toKind === "agent" && typeof toId === "string") requireAgent(toId, "send");
        const result = A2A.submit(body, { sender });
        const receipt = {
          requestId: result.request?.id,
          messageId: result.message?.id,
          threadId: result.message?.threadId ?? result.thread?.id,
          state: result.request?.state,
          ...(result.request?.sessionId ? { sessionId: result.request.sessionId } : {}),
          duplicate: Boolean(result.duplicate),
        };
        controlPlane.audit("a2a.message", principal.id, typeof toId === "string" ? toId : "thread", {
          requestId: result.request?.id,
          state: result.request?.state,
        });
        return json(res, result.httpStatus ?? (result.duplicate ? 200 : 202), {
          ...receipt,
          ...result,
          ...(result.request?.state === "rejected" ? { error: result.request.error ?? result.request.reason ?? "rejected" } : {}),
        });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    // The administration API, described for whoever is allowed to use it — a person's window, an
    // agent admin's first call, or an external operator's scoped guide: who this principal is, what
    // it may set, and the routes its credential can reach.
    if (url.pathname === "/api/admin") {
      if (!isOperator) requireAdmin();
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      return json(res, 200, adminGuide({ principal, publicUrl: PUBLIC_URL }));
    }

    // Health/fleet status for an external operator's bridge.read scope (or a local admin). The
    // member `/api/health` route below stays closed to operator credentials.
    if (url.pathname === "/api/admin/health") {
      requireAdmin("bridge.read");
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      const agents = await healthAgents();
      const { status, body } = healthSummary(agents, { uptimeMs: Math.round(process.uptime() * 1000) });
      return json(res, status, { ...body, ...BUILD });
    }

    // External operators: scoped service-account identities owned by this deployment. Only a
    // signed-in human admin may list, invite, edit, rotate or revoke them; operators themselves
    // and local agent admins never reach these routes.
    if (url.pathname === "/api/admin/operators") {
      requireHumanAdmin();
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      return json(res, 200, {
        operators: listOperators(),
        scopes: [...OPERATOR_SCOPES],
        defaults: {
          expiryDays: OPERATOR_DEFAULT_EXPIRY_DAYS,
          maxExpiryDays: OPERATOR_MAX_EXPIRY_DAYS,
        },
      });
    }
    if (url.pathname === "/api/admin/operators/invite") {
      requireHumanAdmin();
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      const body = (await readJson(req, 32 * 1024)) ?? {};
      try {
        const result = issueOperatorInvite({
          displayName: body.displayName,
          homeBridge: body.homeBridge,
          homeAgent: body.homeAgent,
          scopes: body.scopes,
          expiresInDays: body.expiresInDays,
          createdBy: principal.id,
        });
        const claimUrl = `${PUBLIC_URL}/api/operators/claim#${result.claimToken}`;
        controlPlane.audit("operator.invite", adminActor, result.operator.id, {
          scopes: result.operator.scopes,
          ...(result.operator.homeBridge ? { homeBridge: result.operator.homeBridge } : {}),
          ...(result.operator.homeAgent ? { homeAgent: result.operator.homeAgent } : {}),
          expiresAt: result.expiresAt,
          claimExpiresAt: result.claimExpiresAt,
        });
        res.setHeader("cache-control", "no-store");
        return json(res, 201, {
          operator: result.operator,
          claimUrl,
          claimExpiresAt: result.claimExpiresAt,
        });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }
    const operatorRotateRoute = url.pathname.match(/^\/api\/admin\/operators\/([^/]+)\/rotate$/);
    if (operatorRotateRoute) {
      requireHumanAdmin();
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      try {
        const result = rotateOperatorToken(decodeURIComponent(operatorRotateRoute[1]));
        controlPlane.audit("operator.rotate", adminActor, result.operator.id, {});
        res.setHeader("cache-control", "no-store");
        return json(res, 200, { operator: result.operator, token: result.token });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }
    const operatorRoute = url.pathname.match(/^\/api\/admin\/operators\/([^/]+)$/);
    if (operatorRoute) {
      requireHumanAdmin();
      const operatorId = decodeURIComponent(operatorRoute[1]);
      if (req.method === "DELETE") {
        try {
          const operator = revokeOperator(operatorId);
          controlPlane.audit("operator.revoke", adminActor, operator.id, { scopes: operator.scopes });
          return json(res, 200, { revoked: true, operator });
        } catch (error) {
          return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
        }
      }
      if (req.method !== "PATCH") return json(res, 405, { error: "use PATCH or DELETE" });
      const body = (await readJson(req, 32 * 1024)) ?? {};
      const patch = {};
      if (body.displayName !== undefined) patch.displayName = body.displayName;
      if (body.homeBridge !== undefined) patch.homeBridge = body.homeBridge;
      if (body.homeAgent !== undefined) patch.homeAgent = body.homeAgent;
      if (body.scopes !== undefined) patch.scopes = body.scopes;
      if (body.expiresInDays !== undefined) patch.expiresInDays = body.expiresInDays;
      try {
        const operator = updateOperator(operatorId, patch);
        controlPlane.audit("operator.update", adminActor, operator.id, {
          fields: Object.keys(patch),
          scopes: operator.scopes,
          expiresAt: operator.expiresAt,
        });
        return json(res, 200, { operator });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    // The A2A administration console: roster profiles, access matrix, interests and policy in one
    // admin-only read; profile edits are per-agent PATCHes. The channel policy writer remains below.
    if (url.pathname === "/api/admin/a2a/console") {
      requireAdmin("access.manage");
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      return json(res, 200, await a2aAdminConsole());
    }
    // One agent's A2A threads for its page: every hub thread the agent takes part in, and one
    // thread with its messages. Admin-only (the hub's audit visibility); the agent viewer is how
    // the hub filters to the threads that agent is a participant in.
    const adminAgentThreads = url.pathname.match(/^\/api\/admin\/a2a\/agents\/([^/]+)\/threads$/);
    if (adminAgentThreads) {
      requireAdmin();
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      const agentId = decodeURIComponent(adminAgentThreads[1]);
      const known = a2aAgentRows().some((agent) => agent.id === agentId) ||
        controlPlane.snapshot().agents.some((agent) => agent.id === agentId);
      if (!known) return json(res, 404, { error: "no such agent" });
      const { threads } = A2A.listThreads({ viewer: { kind: "agent", id: agentId }, limit: 500 });
      return json(res, 200, { threads });
    }
    const adminAgentThread = url.pathname.match(/^\/api\/admin\/a2a\/agents\/([^/]+)\/threads\/([^/]+)$/);
    if (adminAgentThread) {
      requireAdmin();
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      const agentId = decodeURIComponent(adminAgentThread[1]);
      const threadId = decodeURIComponent(adminAgentThread[2]);
      const known = a2aAgentRows().some((agent) => agent.id === agentId) ||
        controlPlane.snapshot().agents.some((agent) => agent.id === agentId);
      if (!known) return json(res, 404, { error: "no such agent" });
      try {
        return json(res, 200, await withFileUrls(A2A.getThread({ id: threadId, viewer: { kind: "agent", id: agentId } })));
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }
    if (url.pathname === "/api/admin/a2a/roster") {
      requireAdmin("access.manage");
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      return json(res, 200, { agents: (await a2aAdminConsole()).agents });
    }
    const rosterRoute = url.pathname.match(/^\/api\/admin\/a2a\/roster\/([^/]+)$/);
    if (rosterRoute) {
      requireAdmin("access.manage");
      if (req.method !== "PATCH" && req.method !== "PUT") return json(res, 405, { error: "use PATCH" });
      const agentId = decodeURIComponent(rosterRoute[1]);
      try {
        const known = a2aAgentRows().some((agent) => agent.id === agentId) ||
          controlPlane.snapshot().agents.some((agent) => agent.id === agentId);
        if (!known) return json(res, 404, { error: "no such agent" });
        const body = (await readJson(req, 128 * 1024)) ?? {};
        const patch = {};
        if ("role" in body) patch.role = body.role;
        if ("introduction" in body) patch.introduction = body.introduction;
        if ("skills" in body) patch.skills = body.skills;
        if ("expertise" in body) patch.expertise = body.expertise;
        const profile = ROSTER.update(agentId, patch);
        controlPlane.audit("a2a.roster.update", adminActor, agentId, { fields: Object.keys(patch) });
        return json(res, 200, { profile });
      } catch (error) {
        return json(res, 400, { error: String(error?.message ?? error) });
      }
    }

    // The channel policy is deployment configuration: the access matrix and interests the hub
    // evaluates on every submission. Admin-only; validated and audited on write. PUT replaces the
    // whole document; PATCH edits one thing at a time — the channel, never-share, or cells addressed
    // by their participants — so the window, an agent admin and a test never rewrite the matrix
    // from a copy that may already be stale.
    if (url.pathname === "/api/admin/a2a/policy") {
      requireAdmin("access.manage");
      if (req.method === "GET") return json(res, 200, { policy: A2A_POLICY.snapshot() });
      if (req.method === "PATCH") {
        try {
          const edit = (await readJson(req, 512 * 1024)) ?? {};
          const policy = A2A_POLICY.patch(edit);
          const cells = [...("cell" in edit ? [edit.cell] : []), ...(Array.isArray(edit.cells) ? edit.cells : [])];
          controlPlane.audit("a2a.policy.patch", adminActor, "a2a-policy", {
            enabled: typeof edit.enabled === "boolean" ? edit.enabled : undefined,
            neverShare: Array.isArray(edit.neverShare) ? policy.sharingMatrix.never_share.length : undefined,
            cells: cells.length,
            accessOn: cells.filter((cell) => cell?.access === true).length,
            accessOff: cells.filter((cell) => cell?.access === false).length,
            interests: cells.filter((cell) => Array.isArray(cell?.interests)).length,
          });
          return json(res, 200, { policy });
        } catch (error) {
          return json(res, 400, { error: String(error?.message ?? error) });
        }
      }
      if (req.method !== "PUT") return json(res, 405, { error: "use GET, PUT or PATCH" });
      try {
        const body = (await readJson(req, 512 * 1024)) ?? {};
        const policy = A2A_POLICY.write(body.policy ?? body);
        controlPlane.audit("a2a.policy.update", adminActor, "a2a-policy", {
          cells: policy.sharingMatrix.cells.length,
          enabled: policy.enabled,
        });
        return json(res, 200, { policy });
      } catch (error) {
        return json(res, 400, { error: String(error?.message ?? error) });
      }
    }

    // Readiness detail is for people who can see the fleet: admin sees every roster entry, a member
    // sees only the agents they hold a read grant on. The minimal `/health` never carries this list.
    if (url.pathname === "/api/health") {
      const visible = (await healthAgents()).filter(
        (agent) => principal.role === "admin" || controlPlane.can(principal, agent.id, "read"),
      );
      const { status, body } = healthSummary(visible, { uptimeMs: Math.round(process.uptime() * 1000) });
      return json(res, status, { ...body, ...BUILD });
    }

    // Approving or denying a native device request is a browser-session action. A signed-in device
    // cannot approve another (or itself), and an agent/admin token never reaches this branch.
    if (url.pathname === "/api/devices/approve" || url.pathname === "/api/devices/deny") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      if (authChannel === "device") {
        return json(res, 403, { error: "approve this device from a signed-in browser" });
      }
      if (!principal || principal.kind !== "user" || principal.status !== "active") {
        return json(res, 403, { error: "a signed-in person must approve this device" });
      }
      const body = (await readJson(req, 16 * 1024)) ?? {};
      const userCode =
        typeof body.userCode === "string" ? body.userCode : typeof body.code === "string" ? body.code : "";
      const approving = url.pathname.endsWith("/approve");
      const result = approving
        ? DEVICE_AUTH.approve(userCode, principal)
        : DEVICE_AUTH.deny(userCode, principal);
      if (!result.ok) {
        const status =
          result.code === "not_found"
            ? 404
            : result.code === "invalid_principal"
              ? 403
              : result.code === "expired"
                ? 410
                : 409;
        const message =
          result.code === "not_found"
            ? "no such device request"
            : result.code === "invalid_principal"
              ? "a signed-in person must approve this device"
              : result.code === "expired"
                ? "this device request has expired"
                : result.code === "limit"
                  ? "device limit reached — revoke a device first"
                  : "this device request was already handled";
        return json(res, status, { error: message });
      }
      controlPlane.audit(approving ? "device.approved" : "device.denied", principal.id, result.requestId, {
        platform: result.request.platform,
        name: result.request.name,
      });
      return json(res, 200, {
        status: result.request.status,
        request: result.request,
        ...(approving ? { interval: 2 } : {}),
      });
    }

    // The person's own native devices, and revocation. `current` marks the device that authenticated
    // this request when it came through a device bearer; revoking it closes its SSE streams at once.
    if (url.pathname === "/api/me/devices") {
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      const devices = DEVICE_AUTH.list(principal.id).map((device) => ({
        ...device,
        current: Boolean(deviceAuth && deviceAuth.id === device.id),
      }));
      return json(res, 200, { devices });
    }
    if (url.pathname === "/api/me/devices/current/revoke") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      if (authChannel !== "device" || !deviceAuth) {
        return json(res, 400, { error: "this request is not from a device" });
      }
      const revoked = deviceAuth.id;
      DEVICE_AUTH.revoke(principal.id, revoked);
      controlPlane.audit("device.revoked", principal.id, revoked, { current: true });
      return json(res, 200, { revoked });
    }
    const deviceRoute = url.pathname.match(/^\/api\/me\/devices\/([^/]+)$/);
    if (deviceRoute) {
      if (req.method !== "DELETE") return json(res, 405, { error: "use DELETE" });
      const id = decodeURIComponent(deviceRoute[1]);
      if (!DEVICE_AUTH.revoke(principal.id, id)) return json(res, 404, { error: "no such device" });
      controlPlane.audit("device.revoked", principal.id, id, { current: Boolean(deviceAuth && deviceAuth.id === id) });
      return json(res, 200, { revoked: id });
    }

    // Read-aloud: whether the provider is configured and the account's voices. The API key stays on
    // the bridge; a client receives only voice names/metadata and audio bytes.
    if (url.pathname === "/api/speech/voices") {
      if (req.method !== "GET") return json(res, 405, { error: "use GET" });
      try {
        return json(res, 200, await SPEECH.listVoices());
      } catch (error) {
        return json(res, Number(error?.status) || 502, {
          error: String(error?.message ?? "could not load voices"),
          ...(error?.code ? { code: error.code } : {}),
        });
      }
    }
    // One reply's audio, proxied from ElevenLabs. The text is sent only on this explicit request and
    // is never logged or stored; closing the response cancels the upstream synthesis.
    if (url.pathname === "/api/speech/tts") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      if (!SPEECH.enabled) return json(res, 503, { error: "read aloud is not configured" });
      if (principal.kind !== "user") return json(res, 403, { error: "read aloud is for people" });
      if (!speechRateLimit(principal.id)) {
        return json(res, 429, { error: "too many read-aloud requests — wait a moment" });
      }
      let body;
      try {
        body = (await readJson(req, 16 * 1024)) ?? {};
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
      const abort = new AbortController();
      res.on("close", () => {
        if (!res.writableEnded) abort.abort();
      });
      try {
        const audio = await SPEECH.synthesize({
          text: body.text,
          voiceId: typeof body.voiceId === "string" ? body.voiceId : undefined,
          modelId: typeof body.modelId === "string" ? body.modelId : undefined,
          purpose: body.purpose === "call" ? "call" : undefined,
          signal: abort.signal,
        });
        res.writeHead(200, {
          "content-type": audio.contentType,
          "cache-control": "private, no-store",
          "x-content-type-options": "nosniff",
          ...(audio.sampleRate ? { "x-audio-sample-rate": String(audio.sampleRate) } : {}),
          ...(audio.channels ? { "x-audio-channels": String(audio.channels) } : {}),
          ...(audio.encoding ? { "x-audio-encoding": audio.encoding } : {}),
          ...SECURITY_HEADERS,
        });
        const stream = Readable.fromWeb(audio.stream);
        stream.on("error", () => {
          if (!res.destroyed) res.destroy();
        });
        stream.pipe(res);
        controlPlane.audit("speech.tts", principal.id, audio.voiceId, {
          chars: audio.chars,
          model: audio.modelId,
          ...(audio.outputFormat ? { format: audio.outputFormat } : {}),
        });
        return;
      } catch (error) {
        if (res.headersSent) {
          res.destroy();
          return;
        }
        if (error?.code === "aborted" || abort.signal.aborted) return;
        return json(res, Number(error?.status) || 502, {
          error: String(error?.message ?? "read aloud failed"),
          ...(error?.code ? { code: error.code } : {}),
        });
      }
    }

    // The signed-in human and the preferences they own. The UI reads it before mounting, so the tree
    // and the chat have a user to show; a 401 sends the window to the sign-in page. PATCH updates the
    // person's own display name (never a role, status or someone else's row).
    if (url.pathname === "/api/me") {
      if (req.method === "PATCH") {
        const body = (await readJson(req, 16 * 1024)) ?? {};
        const raw = body.name ?? body.displayName;
        if (typeof raw !== "string") return json(res, 400, { error: "a display name is required" });
        const name = raw.trim();
        if (!name) return json(res, 400, { error: "a display name is required" });
        if (name.length > 200) return json(res, 400, { error: "a display name can be at most 200 characters" });
        let updated;
        try {
          updated = controlPlane.updatePrincipal(principal.id, { displayName: name });
        } catch (error) {
          return json(res, 400, { error: String(error?.message ?? error) });
        }
        if (!updated) return json(res, 404, { error: "no such principal" });
        controlPlane.audit("profile.update", principal.id, principal.id, { fields: ["displayName"] });
        return json(res, 200, {
          user: {
            id: updated.id,
            name: updated.displayName,
            avatar: updated.avatar,
            role: updated.role,
            ...(updated.email ? { email: updated.email } : {}),
          },
        });
      }
      if (req.method !== "GET") return json(res, 405, { error: "use GET or PATCH" });
      return json(res, 200, {
        user: {
          id: principal.id,
          name: principal.displayName,
          avatar: principal.avatar,
          role: principal.role,
          ...(principal.email ? { email: principal.email } : {}),
        },
        auth: AUTH_MODE,
        passkeys: AUTH_MODE === "better" || Boolean(ZITADEL),
        ...(BETTER_AUTH ? { social: BETTER_AUTH.social } : {}),
        ...(CONTROL_PLANE_URL ? { controlPlaneUrl: CONTROL_PLANE_URL } : {}),
        preferences: readPreferences(principal.id),
        reads: readReads(principal.id),
        acks: readAcks(principal.id),
      });
    }
    // How far this person has read each chat. Marks are merged, never replaced: a window that was
    // behind (a phone in a pocket) learns how far the others have read and cannot undo them (SPEC §5.2).
    if (url.pathname === "/api/me/reads") {
      if (req.method === "GET") return json(res, 200, { reads: readReads(principal.id) });
      if (req.method !== "PUT") return json(res, 405, { error: "use GET or PUT" });
      // up to 500 marks of three short strings each; the default body limit is for messages
      const body = await readJson(req, 512 * 1024);
      return json(res, 200, { reads: mergeReads(principal.id, body?.reads) });
    }
    // Failed turns this person acknowledged. Acknowledging is per user: it outlives a reload and
    // follows them to another window; a new failure has a new signature and alerts again.
    if (url.pathname === "/api/me/acks") {
      if (req.method === "GET") return json(res, 200, { acks: readAcks(principal.id) });
      if (req.method !== "PUT") return json(res, 405, { error: "use GET or PUT" });
      const body = await readJson(req, 256 * 1024);
      return json(res, 200, { acks: mergeAcks(principal.id, body?.acks) });
    }
    // The browser's cache is the fast copy; this is the durable, user-level copy that follows them
    // between machines. The body is the full snapshot, already sanitised by the store.
    if (url.pathname === "/api/me/preferences") {
      if (req.method !== "PUT") return json(res, 405, { error: "use PUT" });
      const body = await readJson(req);
      return json(res, 200, { preferences: writePreferences(principal.id, body) });
    }

    // Notes to self as self-addressed sessions: sender = recipient = the signed-in person. The same
    // session shapes and semantics as conversations, but strictly principal-scoped — no agent grant,
    // admin override, event stream, push, unread or attention. A note that is not yours is 404.
    if (url.pathname === "/api/self/sessions" || url.pathname.startsWith("/api/self/sessions/")) {
      if (principal.kind !== "user") return json(res, 404, { error: "no such endpoint" });
      try {
        if (url.pathname === "/api/self/sessions") {
          if (req.method === "GET") {
            const sinceRaw = url.searchParams.get("since");
            const since = sinceRaw && Number.isFinite(Date.parse(sinceRaw)) ? sinceRaw : undefined;
            const rows = listNotes(principal.id)
              .filter((summary) => !since || String(summary.updatedAt ?? summary.createdAt ?? "") > since)
              .map((summary) => selfSessionSummary(summary, principal));
            return json(res, 200, { sessions: rows });
          }
          if (req.method === "POST") return json(res, 201, selfSession(createNote(principal.id), principal));
          return json(res, 405, { error: "use GET or POST" });
        }
        const match = /^\/api\/self\/sessions\/([^/]+)(?:\/(messages|artifacts|close|unclose))?(?:\/([^/]+))?\/?$/.exec(url.pathname);
        if (!match) return json(res, 404, { error: "no such endpoint" });
        const id = decodeURIComponent(match[1]);
        const part = match[2];
        const sub = match[3] === undefined ? undefined : decodeURIComponent(match[3]);
        if (part === "close" || part === "unclose") {
          if (sub !== undefined) return json(res, 404, { error: "no such endpoint" });
          if (req.method !== "POST") return json(res, 405, { error: "use POST" });
          return json(res, 200, selfSession(setNoteClosed(principal.id, id, part === "close"), principal));
        }
        if (part === "messages") {
          if (sub !== undefined) return json(res, 404, { error: "no such endpoint" });
          if (req.method !== "POST") return json(res, 405, { error: "use POST" });
          const body = (await readJson(req, MAX_MESSAGE_BODY)) ?? {};
          return json(res, 200, selfSession(appendItem(principal.id, id, body), principal));
        }
        if (part === "artifacts") {
          const note = getNote(principal.id, id);
          if (!note) return json(res, 404, { error: "no such session" });
          if (sub) {
            if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "use GET" });
            const file = readArtifact(principal.id, id, sub);
            if (!file) return json(res, 404, { error: "no such artifact" });
            return serveNoteFile(req, res, file);
          }
          if (req.method !== "GET") return json(res, 405, { error: "use GET" });
          const artifacts = (note.artifacts ?? []).map((artifact) => {
            const file = readArtifact(principal.id, id, artifact.id);
            let html;
            if (file) {
              try {
                html = readFileSync(file.path, "utf8");
              } catch {
                html = undefined;
              }
            }
            return { ...artifact, ...(typeof html === "string" ? { html } : {}) };
          });
          return json(res, 200, { artifacts });
        }
        if (sub !== undefined) return json(res, 404, { error: "no such endpoint" });
        if (req.method === "GET") {
          const note = getNote(principal.id, id);
          return note ? json(res, 200, selfSession(note, principal)) : json(res, 404, { error: "no such session" });
        }
        return json(res, 405, { error: "use GET" });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    // Notes to self: the signed-in human's own threads. Strictly per principal — no agent grant, no
    // admin override, no event stream, no notification. A note that is not yours is 404 like an
    // ungranted agent, never 403, so an id reveals nothing. Kept for note metadata (PATCH/DELETE),
    // blobs and older clients; session reads/writes go through /api/self/sessions above.
    if (url.pathname === "/api/notes" || url.pathname.startsWith("/api/notes/")) {
      try {
        if (url.pathname === "/api/notes") {
          if (req.method === "GET") return json(res, 200, { notes: listNotes(principal.id) });
          if (req.method === "POST") return json(res, 201, createNote(principal.id));
          return json(res, 405, { error: "use GET or POST" });
        }
        const match = /^\/api\/notes\/([^/]+)(?:\/(entries|attachments|artifacts))?(?:\/([^/]+))?\/?$/.exec(url.pathname);
        if (!match) return json(res, 404, { error: "no such endpoint" });
        const id = decodeURIComponent(match[1]);
        const part = match[2];
        const sub = match[3] === undefined ? undefined : decodeURIComponent(match[3]);
        if (part === "entries") {
          if (sub !== undefined) return json(res, 404, { error: "no such endpoint" });
          if (req.method !== "POST") return json(res, 405, { error: "use POST" });
          // a voice note + files ride base64 in the message body, like a session message
          const body = (await readJson(req, MAX_MESSAGE_BODY)) ?? {};
          return json(res, 200, appendItem(principal.id, id, body));
        }
        if (part === "attachments" || part === "artifacts") {
          if (!sub) return json(res, 404, { error: "no such endpoint" });
          if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "use GET" });
          const file =
            part === "artifacts"
              ? readArtifact(principal.id, id, sub)
              : readAttachment(principal.id, id, sub);
          if (!file) return json(res, 404, { error: "no such attachment" });
          return serveNoteFile(req, res, file);
        }
        if (sub !== undefined) return json(res, 404, { error: "no such endpoint" });
        if (req.method === "GET") {
          const note = getNote(principal.id, id);
          return note ? json(res, 200, note) : json(res, 404, { error: "no such note" });
        }
        if (req.method === "PATCH") {
          const body = await readJson(req);
          if (!body || typeof body !== "object" || Array.isArray(body)) {
            return json(res, 400, { error: "expected a note update" });
          }
          const patch = {};
          if (Object.prototype.hasOwnProperty.call(body, "title")) patch.title = body.title;
          if (Object.prototype.hasOwnProperty.call(body, "tags")) patch.tags = body.tags;
          return json(res, 200, updateNote(principal.id, id, patch));
        }
        if (req.method === "DELETE") {
          return deleteNote(principal.id, id)
            ? json(res, 200, { ok: true })
            : json(res, 404, { error: "no such note" });
        }
        return json(res, 405, { error: "use GET, PATCH or DELETE" });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    // Start passkey registration for the signed-in person. The link is one-time and short-lived; the
    // browser finishes the WebAuthn ceremony on the IdP's page, where 1Password stores the credential.
    if (url.pathname === "/api/me/passkey-link") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      if (AUTH_MODE === "better") {
        return json(res, 404, { error: "register the passkey from your profile page" });
      }
      if (!ZITADEL) return json(res, 501, { error: "passkey links are not configured on this bridge" });
      if (!principal.email) {
        return json(res, 400, { error: "this account has no email to match at the identity provider" });
      }
      try {
        const result = await ZITADEL.createPasskeyLink(principal.email);
        controlPlane.audit("auth.passkey_link", principal.id, "self", { userId: result.userId });
        return json(res, 200, { link: result.link, expiresIn: result.expiresIn });
      } catch (error) {
        return json(res, Number(error?.status) === 404 ? 404 : 502, {
          error: String(error?.message ?? error),
        });
      }
    }

    // The admin surface: people and the grants on each agent. The People page and the CLI write the
    // same control-plane store; the grants are enforced by `requireAgent` on every harness route.
    const adminPeople = async () => {
      const state = controlPlane.snapshot();
      const people = state.principals
        .filter((entry) => entry.kind === "user")
        .map((entry) => ({
          id: entry.id,
          name: entry.displayName,
          ...(entry.email ? { email: entry.email } : {}),
          ...(entry.avatar ? { avatar: entry.avatar } : {}),
          emailVerified: entry.emailVerified === true,
          role: entry.role,
          status: entry.status,
          bound: Boolean(entry.issuer && entry.subject),
          online: userIsOnline(entry),
          ...(entry.invitedAt ? { invitedAt: entry.invitedAt } : {}),
          grants: state.grants
            .filter((grant) => grant.principalId === entry.id)
            .map((grant) => ({ agentId: grant.agentId, caps: grant.caps })),
        }));
      const agents = await adminAgentRows();
      return {
        people,
        agents: agents
          .filter((agent) => !agent.deploymentToken && agent.status === "active")
          .map((agent) => ({
            id: agent.id,
            name: agent.name,
            ...(agent.hue !== undefined ? { hue: agent.hue } : {}),
            ...(agent.avatar ? { avatar: agent.avatar } : {}),
          })),
      };
    };

    /** Fleet rows (deployment config), registry rows (created here) and deployment token accounts. */
    const adminAgentRows = async () => {
      const rosterAgents = [...fleetAll().dsh, ...fleetAll().other];
      const profileOf = (agent) =>
        ROSTER.get(agent.id) ?? { id: agent.id, role: "", introduction: "", skills: [], expertise: [] };
      const fleetAgents = await Promise.all(
        rosterAgents
          .filter((agent) => !agent.enrolled)
          .map(async (agent) => {
            const avatar = await adminAgentAvatar(agent);
            return {
              id: agent.id,
              name: agent.name,
              ...(agent.hue !== undefined ? { hue: agent.hue } : {}),
              ...(avatar ? { avatar } : {}),
              source: "deployment",
              status: controlPlane.agentStatus(agent.id),
              admin: controlPlane.agentAdmin(agent.id) === true,
              profile: profileOf(agent),
              runtimes: [],
            };
          }),
      );
      const registry = await Promise.all(
        controlPlane.adminAgents().agents.map(async (agent) => {
          const avatar = await adminAgentAvatar(agent);
          return { ...agent, profile: profileOf(agent), ...(avatar ? { avatar } : {}) };
        }),
      );
      const tokenAccounts = deploymentAdminAccounts()
        .filter((account) => !rosterAgents.some((agent) => agent.id === account.id))
        .map((account) => ({
          id: account.id,
          name: account.id,
          source: "deployment",
          status: controlPlane.agentStatus(account.id),
          admin: deploymentTokenAdmin(account.id),
          deploymentToken: true,
          profile: profileOf(account),
          runtimes: [],
        }));
      return [...fleetAgents, ...registry, ...tokenAccounts];
    };

    if (url.pathname === "/api/admin/people") {
      if (req.method === "GET") requireAdmin("access.manage");
      else requireAdmin(); // people writes, including sign-in links, are owner/local-admin only
      if (req.method === "GET") return json(res, 200, await adminPeople());
      if (req.method === "POST") {
        const body = (await readJson(req)) ?? {};
        const id = String(body.id ?? "").trim().toLowerCase();
        const name = String(body.name ?? "").trim();
        const email = String(body.email ?? "").trim().toLowerCase();
        const role = body.role === "admin" ? "admin" : "member";
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)) {
          return json(res, 400, { error: "id must be a short slug (a-z, 0-9, . _ -)" });
        }
        if (!name) return json(res, 400, { error: "a name is required" });
        if (controlPlane.findById(id)) return json(res, 409, { error: "that id already exists" });
        if (email && controlPlane.findByEmail(email)) {
          return json(res, 409, { error: "that email belongs to another person" });
        }
        // Target agents are validated before anything is written: an assignment list is all-or-nothing.
        const assignments = [];
        if (body.agents !== undefined) {
          if (!Array.isArray(body.agents)) return json(res, 400, { error: "agents must be an array" });
          for (const entry of body.agents) {
            const agentId = String(typeof entry === "string" ? entry : entry?.agentId ?? entry?.id ?? "").trim();
            if (!agentId) return json(res, 400, { error: "each agent assignment needs an agent id" });
            if (!agentExists(agentId)) return json(res, 404, { error: `no such agent: ${agentId}` });
            const caps = typeof entry === "object" && entry !== null ? entry.caps : undefined;
            if (caps !== undefined && !Array.isArray(caps)) {
              return json(res, 400, { error: "caps must be an array" });
            }
            assignments.push({ agentId, caps: caps ?? ["read", "send"] });
          }
        }
        if (body.sendSignInLink === true && !email) {
          return json(res, 400, { error: "an email is required to send a sign-in link" });
        }
        const { principal: created } = controlPlane.addPrincipal({
          id,
          displayName: name,
          ...(email ? { email } : {}),
          ...(email ? { emailVerified: body.emailVerified === true } : {}),
          role,
        });
        controlPlane.audit("person.create", adminActor, created.id, {
          role,
          ...(assignments.length ? { agents: assignments.map((entry) => entry.agentId) } : {}),
          ...(body.sendSignInLink === true ? { sendSignInLink: true } : {}),
        });
        for (const assignment of assignments) {
          controlPlane.setGrant({
            agentId: assignment.agentId,
            principalId: created.id,
            caps: assignment.caps,
            grantedBy: adminActor,
          });
        }
        let signInLink;
        let signInLinkError;
        if (body.sendSignInLink === true) {
          try {
            signInLink = await sendSignInLink(req, created);
          } catch (error) {
            signInLinkError = String(error?.message ?? error);
          }
        }
        return json(res, 201, {
          person: (await adminPeople()).people.find((entry) => entry.id === created.id),
          ...(signInLink ? { signInLink } : {}),
          ...(signInLinkError ? { signInLinkError } : {}),
        });
      }
      return json(res, 405, { error: "use GET or POST" });
    }

    const personRoute = url.pathname.match(/^\/api\/admin\/people\/([^/]+)$/);
    if (personRoute) {
      requireAdmin();
      if (req.method !== "PATCH" && req.method !== "DELETE") {
        return json(res, 405, { error: "use PATCH or DELETE" });
      }
      const id = decodeURIComponent(personRoute[1]);
      const target = controlPlane.findById(id);
      if (!target || target.kind !== "user") return json(res, 404, { error: "no such person" });
      if (req.method === "DELETE") {
        try {
          controlPlane.removePerson({ principalId: id, actor: adminActor });
          const notes = removeUserNotes(id);
          controlPlane.audit("person.remove.notes", adminActor, id, { removed: notes });
          return json(res, 200, { removed: true, id });
        } catch (error) {
          return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
        }
      }
      const body = (await readJson(req)) ?? {};
      const state = controlPlane.snapshot();
      const disabledIds = new Set(controlPlane.disabledAgentIds());
      const activeAdmins = state.principals.filter(
        (entry) =>
          (entry.kind === "user" || entry.kind === "agent") &&
          entry.role === "admin" &&
          entry.status === "active" &&
          !(entry.kind === "agent" && disabledIds.has(entry.id)),
      );
      if (
        activeAdmins.length === 1 &&
        activeAdmins[0].id === id &&
        (body.role === "member" || body.status === "disabled")
      ) {
        return json(res, 400, { error: "this is the last active admin" });
      }
      const patch = {};
      if (body.name !== undefined) patch.displayName = String(body.name);
      if (body.email !== undefined) patch.email = String(body.email);
      if (body.emailVerified !== undefined) patch.emailVerified = body.emailVerified === true;
      if (body.role !== undefined) patch.role = body.role === "admin" ? "admin" : "member";
      if (body.status !== undefined) patch.status = body.status === "disabled" ? "disabled" : "active";
      let updated;
      try {
        updated = controlPlane.updatePrincipal(id, patch);
      } catch (error) {
        return json(res, 400, { error: String(error.message ?? error) });
      }
      controlPlane.audit("person.update", adminActor, id, { fields: Object.keys(patch) });
      return json(res, 200, {
        person: (await adminPeople()).people.find((entry) => entry.id === updated.id),
      });
    }

    const grantRoute = url.pathname.match(/^\/api\/admin\/agents\/([^/]+)\/grants\/([^/]+)$/);
    if (grantRoute) {
      requireAdmin("access.manage");
      const agentId = decodeURIComponent(grantRoute[1]);
      const targetId = decodeURIComponent(grantRoute[2]);
      if (!agentExists(agentId)) {
        return json(res, 404, { error: "no such agent" });
      }
      const target = controlPlane.findById(targetId);
      if (!target || target.kind !== "user") return json(res, 404, { error: "no such person" });
      if (req.method === "PUT") {
        const body = (await readJson(req)) ?? {};
        if (!Array.isArray(body.caps)) return json(res, 400, { error: "caps must be an array" });
        const grant = controlPlane.setGrant({
          agentId,
          principalId: targetId,
          caps: body.caps,
          grantedBy: adminActor,
        });
        return json(res, 200, { grant: grant ?? null });
      }
      if (req.method === "DELETE") {
        controlPlane.removeGrant({ agentId, principalId: targetId, grantedBy: adminActor });
        return json(res, 200, { removed: true });
      }
      return json(res, 405, { error: "use PUT or DELETE" });
    }

    // Agent enrollment: the admin creates the identity, mints a one-time link, and accepts the runtime.
    if (url.pathname === "/api/admin/agents") {
      if (req.method === "GET") requireAdmin("bridge.read");
      else if (req.method === "POST") requireAdmin("agents.manage");
      else requireAdmin();
      if (req.method === "GET") {
        return json(res, 200, { agents: await adminAgentRows() });
      }
      if (req.method === "POST") {
        const body = (await readJson(req)) ?? {};
        const id = String(body.id ?? "").trim().toLowerCase();
        const name = String(body.name ?? "").trim();
        const hue = body.hue === undefined || body.hue === null || body.hue === "" ? undefined : Number(body.hue);
        if (!/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id)) {
          return json(res, 400, { error: "id must be a short slug (a-z, 0-9, . _ -)" });
        }
        if (!name) return json(res, 400, { error: "a name is required" });
        if ([...fleetAll().dsh, ...fleetAll().other].some((agent) => agent.id === id && !agent.enrolled)) {
          return json(res, 409, { error: "that agent is managed by the deployment roster" });
        }
        if (deploymentAdminAccounts().some((account) => account.id === id)) {
          return json(res, 409, { error: "that id is a deployment admin token account" });
        }
        try {
          const agent = controlPlane.createAgent({
            id,
            name,
            ...(Number.isInteger(hue) ? { hue } : {}),
            createdBy: adminActor,
          });
          return json(res, 201, { agent });
        } catch (error) {
          return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
        }
      }
      return json(res, 405, { error: "use GET or POST" });
    }

    // Agent lifecycle and admin role are an administrator's decisions (human or agent): grant or
    // revoke the admin flag, disable or re-enable an agent, and remove a registry agent. A disabled
    // agent's token stops working everywhere at once.
    const agentTrustRoute = url.pathname.match(/^\/api\/admin\/agents\/([^/]+)$/);
    if (agentTrustRoute) {
      if (req.method !== "PATCH") requireAdmin(); // DELETE is owner/local-admin only
      const agentId = decodeURIComponent(agentTrustRoute[1]);
      if (!agentExists(agentId)) return json(res, 404, { error: "no such agent" });
      let agentName = agentId;
      let rosterEntry;
      try {
        const roster = fleetAll();
        rosterEntry = [...roster.dsh, ...roster.other].find((agent) => agent.id === agentId);
        if (rosterEntry?.name) agentName = rosterEntry.name;
      } catch {
        /* a missing roster still leaves the registry and deployment accounts manageable */
      }
      if (req.method === "DELETE") {
        const registryAgent = controlPlane.snapshot().agents.some((agent) => agent.id === agentId);
        if (!registryAgent) {
          const deploymentAccount = deploymentAdminAccounts().some((account) => account.id === agentId);
          if (!deploymentAccount) {
            return json(res, 409, {
              error: rosterEntry
                ? "this agent is managed by the deployment; disable it here or remove it from the deployment configuration"
                : "no such registry agent",
            });
          }
          try {
            controlPlane.removeDeploymentAccount({ agentId, actor: adminActor, name: agentName });
            const revoked = revokeTokens(agentId);
            ROSTER.remove(agentId);
            runtimeChannel.disconnect(agentId, "account removed");
            invalidateAgentCaches();
            controlPlane.audit("agent.remove.tokens", adminActor, agentId, { revoked });
            return json(res, 200, { removed: true, id: agentId });
          } catch (error) {
            return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
          }
        }
        try {
          controlPlane.removeAgent({ agentId, actor: adminActor });
          const revoked = revokeTokens(agentId);
          ROSTER.remove(agentId);
          runtimeChannel.disconnect(agentId, "agent removed");
          invalidateAgentCaches();
          controlPlane.audit("agent.remove.tokens", adminActor, agentId, { revoked });
          return json(res, 200, { removed: true, id: agentId });
        } catch (error) {
          return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
        }
      }
      if (req.method !== "PATCH") return json(res, 405, { error: "use PATCH or DELETE" });
      if (!isOperator) requireAdmin();
      const body = (await readJson(req, 16 * 1024)) ?? {};
      const wantsAdmin = body.admin !== undefined || body.serviceAccount !== undefined;
      const adminValue = body.admin !== undefined ? body.admin : body.serviceAccount;
      const wantsStatus = body.status !== undefined;
      const wantsName = body.name !== undefined;
      if (!wantsAdmin && !wantsStatus && !wantsName) {
        return json(res, 400, { error: "send admin (true|false), status (active|disabled) or name" });
      }
      if (wantsAdmin && typeof adminValue !== "boolean") {
        return json(res, 400, { error: "admin must be true or false" });
      }
      if (wantsStatus && body.status !== "active" && body.status !== "disabled") {
        return json(res, 400, { error: "status must be active or disabled" });
      }
      if (wantsName && (typeof body.name !== "string" || !body.name.trim())) {
        return json(res, 400, { error: "name must be a non-empty string" });
      }
      if (isOperator) {
        if (wantsAdmin) {
          auditOperatorDenied("protected_field:admin");
          return json(res, 403, { error: "operators cannot change the agent admin flag" });
        }
        requireAdmin("agents.manage");
        const protectedAgent =
          deploymentAdminAccounts().some((account) => account.id === agentId) ||
          controlPlane.agentAdmin(agentId) === true ||
          controlPlane
            .snapshot()
            .principals.some(
              (entry) => entry.id === agentId && entry.kind === "agent" && entry.role === "admin",
            );
        if ((wantsStatus || wantsName) && protectedAgent) {
          auditOperatorDenied("protected_agent");
          return json(res, 403, { error: "this agent is protected from operator changes" });
        }
      }
      try {
        const summary = { id: agentId, ...(rosterEntry?.name ? { name: rosterEntry.name } : {}) };
        let changed = false;
        if (wantsName) {
          const result = controlPlane.setAgentName({
            agentId,
            name: body.name,
            actor: adminActor,
            allowExternal: true,
          });
          Object.assign(summary, result.agent);
          changed = changed || result.changed;
          agentName = String(body.name).trim();
          invalidateAgentCaches();
        }
        if (wantsAdmin) {
          const result = controlPlane.setAgentAdmin({
            agentId,
            admin: adminValue,
            actor: adminActor,
            allowExternal: true,
            name: agentName,
          });
          Object.assign(summary, result.agent, { admin: adminValue });
          changed = changed || result.changed;
        }
        if (wantsStatus) {
          const result = controlPlane.setAgentStatus({
            agentId,
            status: body.status,
            actor: adminActor,
            allowExternal: true,
            name: agentName,
          });
          Object.assign(summary, result.agent, { status: body.status });
          changed = changed || result.changed;
          if (body.status === "disabled") runtimeChannel.disconnect(agentId, "agent disabled");
          invalidateAgentCaches();
        } else if (wantsAdmin) {
          invalidateAgentCaches();
        }
        return json(res, 200, { agent: summary, changed });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    const enrollmentRoute = url.pathname.match(/^\/api\/admin\/agents\/([^/]+)\/enrollments$/);
    if (enrollmentRoute) {
      requireAdmin("fleet.manage");
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      try {
        const { token, enrollment } = controlPlane.createEnrollment({
          agentId: decodeURIComponent(enrollmentRoute[1]),
          createdBy: adminActor,
          ttlMs: AGENT_ONBOARDING_TTL_MS,
          requiresApproval: isOperator,
        });
        const link = `${PUBLIC_URL}/api/onboarding#${token}`;
        return json(res, 201, {
          link,
          expiresAt: enrollment.expiresAt,
          ...(isOperator ? { requiresApproval: true } : {}),
        });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    const runtimeRoute = url.pathname.match(/^\/api\/admin\/runtimes\/([^/]+)\/(accept|dismiss|disable)$/);
    if (runtimeRoute) {
      requireAdmin("fleet.manage");
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      const runtimeId = decodeURIComponent(runtimeRoute[1]);
      try {
        if (runtimeRoute[2] === "accept") {
          // An operator-created enrollment always needs a human owner's acceptance; an operator
          // cannot self-admit the runtime it invited.
          const pending = controlPlane.snapshot().runtimes.find((runtime) => runtime.id === runtimeId);
          if (isOperator && pending?.requiresApproval) {
            auditOperatorDenied("runtime_requires_owner_approval");
            return json(res, 403, { error: "this runtime requires human owner approval" });
          }
          return json(res, 200, { runtime: controlPlane.acceptRuntime(runtimeId, adminActor) });
        }
        if (runtimeRoute[2] === "dismiss") {
          return json(res, 200, { removed: controlPlane.dismissRuntime(runtimeId, adminActor) });
        }
        return json(res, 200, { runtime: controlPlane.disableRuntime(runtimeId, adminActor) });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    // An admin mints a one-time sign-in link for someone; with SES configured it is emailed, and the
    // link is still returned for copy fallback. The link is short-lived and works once.
    const passkeyAdmin = url.pathname.match(/^\/api\/admin\/people\/([^/]+)\/passkey-link$/);
    if (passkeyAdmin) {
      requireAdmin();
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      const target = controlPlane.findById(decodeURIComponent(passkeyAdmin[1]));
      if (!target || target.kind !== "user") return json(res, 404, { error: "no such person" });
      if (!target.email) {
        return json(res, 400, { error: "this person has no email to create a link for" });
      }
      try {
        const signInLink = await sendSignInLink(req, target);
        return json(res, 201, signInLink);
      } catch (error) {
        const status = Number(error?.status);
        return json(res, [400, 404, 501].includes(status) ? status : 502, {
          error: String(error?.message ?? error),
        });
      }
    }

    // Resumable event stream: the durable log is the record, the stream is a cursor over it.
    // A fresh client starts at the current tail; a reconnecting client sends its last applied seq
    // via Last-Event-ID or ?since= and receives the missed events (or an explicit reset when the
    // retained window no longer covers it). Events carry their data, not a bare "please refetch".
    if (url.pathname === "/api/events") {
      const requestedAgent = url.searchParams.get("agent");
      let agents;
      if (requestedAgent) {
        agents = [requireAgent(requestedAgent, "read")];
      } else {
        const all = [...fleet().dsh.map((agent) => agent.id), ...fleet().other.map((agent) => agent.id)];
        const visible = new Set(controlPlane.visibleAgentIds(principal, all));
        agents = all.filter((id) => visible.has(id) && controlPlane.can(principal, id, "read"));
      }
      const allowed = new Set(agents);
      const rawCursor = req.headers["last-event-id"] ?? url.searchParams.get("since");
      const hasCursor =
        rawCursor !== undefined &&
        rawCursor !== null &&
        String(rawCursor).trim() !== "" &&
        Number.isFinite(Number(rawCursor)) &&
        Number(rawCursor) >= 0;
      const cursor = hasCursor ? Number(rawCursor) : 0;
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-store",
        connection: "keep-alive",
        ...SECURITY_HEADERS,
      });
      res.flushHeaders();
      res.write(": connected\n\n");
      const releasePresence = (() => {
        if (principal?.kind !== "user") return () => {};
        const id = principal.id;
        userEventStreams.set(id, (userEventStreams.get(id) ?? 0) + 1);
        let released = false;
        return () => {
          if (released) return;
          released = true;
          const next = (userEventStreams.get(id) ?? 1) - 1;
          if (next > 0) userEventStreams.set(id, next);
          else userEventStreams.delete(id);
        };
      })();
      let closed = false;
      let lastSent = 0;
      let replaying = true;
      const buffered = [];
      let beat;
      let guard;
      let unsub = () => {};
      let deviceUnsub = () => {};
      const cleanup = () => {
        if (closed) return;
        closed = true;
        releasePresence();
        if (beat) clearInterval(beat);
        if (guard) clearInterval(guard);
        unsub();
        deviceUnsub();
        if (!res.destroyed) res.end();
      };
      // A device revocation closes its open streams immediately rather than waiting for the grant
      // re-check below; the stream still receives a normal end, and the app reconnects with a 401.
      if (authChannel === "device" && deviceAuth) {
        deviceUnsub = DEVICE_AUTH.subscribe((change) => {
          if (change.deviceId === deviceAuth.id) cleanup();
        });
        if (!DEVICE_AUTH.isActive(deviceAuth.id, principal.id) || controlPlane.findById(principal.id)?.status !== "active") {
          cleanup();
          return;
        }
      }
      const writeEvent = (event) => {
        if (closed || res.writableEnded) return;
        if (event.seq <= lastSent) return;
        const data =
          event.data && typeof event.data === "object" && !Array.isArray(event.data)
            ? event.data
            : { data: event.data };
        const payload = { ...data, agent: event.agent, seq: event.seq, id: event.id };
        try {
          res.write(`id: ${event.seq}\nevent: ${event.type}\ndata: ${JSON.stringify(payload)}\n\n`);
          lastSent = event.seq;
        } catch {
          cleanup();
        }
      };
      unsub = EVENT_LOG.subscribe((event) => {
        if (closed) return;
        if (replaying) {
          buffered.push(event);
          return;
        }
        if (allowed.has(event.agent)) writeEvent(event);
      });
      const stats = EVENT_LOG.stats();
      if (!hasCursor) {
        lastSent = stats.latest;
        res.write(`id: ${stats.latest}\nevent: aviary/sync\ndata: ${JSON.stringify({ seq: stats.latest, oldest: stats.oldest })}\n\n`);
      } else {
        const replay = EVENT_LOG.replay({ after: cursor, agents });
        if (replay.reset) {
          lastSent = stats.latest;
          res.write(`id: ${stats.latest}\nevent: aviary/reset\ndata: ${JSON.stringify({ seq: stats.latest, oldest: stats.oldest, reason: "cursor-expired" })}\n\n`);
        } else {
          lastSent = cursor;
          for (const event of replay.events) writeEvent(event);
        }
      }
      replaying = false;
      for (const event of buffered) if (allowed.has(event.agent)) writeEvent(event);
      buffered.length = 0;
      beat = setInterval(() => {
        if (!closed && !res.writableEnded) res.write(": beat\n\n");
      }, 15_000);
      beat.unref?.();
      guard = setInterval(() => {
        if (agents.some((agentId) => !controlPlane.can(principal, agentId, "read"))) {
          cleanup();
          return;
        }
        // A disabled person or revoked device loses open streams on the next grant check too; a
        // device revocation is already immediate through the subscription above.
        if (!controlPlane.findById(principal.id) || controlPlane.findById(principal.id)?.status !== "active") {
          cleanup();
          return;
        }
        if (authChannel === "device" && deviceAuth && !DEVICE_AUTH.isActive(deviceAuth.id, principal.id)) {
          cleanup();
        }
      }, 30_000);
      guard.unref?.();
      req.on("close", cleanup);
      res.on("error", cleanup);
      return;
    }

    if (url.pathname === "/api/agents") {
      let payload;
      if (agentsPayloadCache.value && Date.now() - agentsPayloadCache.at < AGENTS_PAYLOAD_TTL_MS) {
        payload = agentsPayloadCache.value;
      } else {
        const [snap, other, dshPlugins, otherPlugins] = await Promise.all([
          snapshot(),
          otherSnapshot(),
          Promise.all(fleet().dsh.map(async (agent) => [agent.id, await pluginFor(agent.id)])),
          Promise.all(otherAgents().map(async (agent) => [agent.id, await agent.describe()])),
        ]);
        payload = await agentsPayload(snap, other, { ...Object.fromEntries(dshPlugins), ...Object.fromEntries(otherPlugins) });
        agentsPayloadCache = { at: Date.now(), value: payload };
      }
      const visible = new Set(controlPlane.visibleAgentIds(principal, payload.map((agent) => agent.id)));
      return json(
        res,
        200,
        payload
          .filter((agent) => visible.has(agent.id))
          // Editing is the per-agent "manage" grant (global admins pass by the control plane's rule).
          // Only a harness that can hold tags says so; the window hides the editor everywhere else.
          .map((agent) => ({
            ...agent,
            ...(Array.isArray(agent.tags) ? { canTag: controlPlane.can(principal, agent.id, "admin") } : {}),
          })),
      );
    }

    // A human's tag edit goes to the plugin that owns the agent's file; the bridge never writes it.
    const tagsRoute = url.pathname.match(/^\/api\/agents\/([^/]+)\/tags$/);
    if (tagsRoute) {
      if (req.method !== "PUT") return json(res, 405, { error: "use PUT" });
      const agentId = decodeURIComponent(tagsRoute[1]);
      requireAgent(agentId, "admin");
      const body = await readJson(req);
      const checked = validateTags(body?.tags);
      if (!checked.tags) return json(res, 400, { error: checked.error });
      const stored = await writePluginTags(agentId, checked.tags);
      if (stored.error) return json(res, stored.status, { error: stored.error });
      return json(res, 200, { tags: stored.tags });
    }

    const sessionsRoute = url.pathname.match(/^\/api\/agents\/([^/]+)\/runtimes\/([^/]+)\/sessions$/);
    if (sessionsRoute) {
      // URL.pathname keeps percent-encoding, and a runtime id may carry a colon
      const agentId = decodeURIComponent(sessionsRoute[1]);
      const runtimeId = decodeURIComponent(sessionsRoute[2]);
      requireAgent(agentId, "read");
      // An incremental read: `since` is a harness timestamp (not `asOf`, which is when the bridge
      // read the row). A client that already holds the list asks only for rows that moved.
      const sinceRaw = url.searchParams.get("since");
      const since = sinceRaw && Number.isFinite(Date.parse(sinceRaw)) ? sinceRaw : undefined;
      // A human's rename outranks the harness's title in every row. It is display state, not harness
      // activity, so it does not bend the row's clock: the renaming window updates itself and the
      // periodic full reconcile carries the title to other windows.
      const titles = readSessionTitles(agentId);
      const titled = (session) => {
        const override = titles[session.id]?.title;
        return override ? { ...session, title: override } : session;
      };
      // A task's own `updatedAt` moves the status word without moving the session's clock, so it is
      // part of "did this row move". Without it a progress-only change never reaches the 5 s poll.
      const movedSince = (session) =>
        String(session.updatedAt ?? session.createdAt ?? "") > since ||
        (Array.isArray(session.progress) &&
          session.progress.some((task) => String(task?.updatedAt ?? "") > since));
      const changed = (rows) => (since ? rows.filter(movedSince) : rows);
      const otherAgent = otherAgents().find((a) => a.id === agentId);
      if (otherAgent) {
        if (runtimeId !== otherAgent.runtime.id) return json(res, 404, { error: "unknown runtime" });
        // The list read is the reachability fact. A down harness is not an empty harness: a 503 lets
        // the window keep its last known rows; a slow describe must not turn a live one red.
        const seen = (await otherSnapshot())[agentId];
        if (!seen?.ok) return json(res, 503, { error: "this runtime did not answer" });
        const closed = await closedIdsFor(agentId);
        const rows = seen.sessions.map((session) =>
          titled(closed.has(session.id) ? { ...session, closed: true } : session),
        );
        return json(res, 200, changed(rows));
      }
      const agent = fleet().dsh.find((a) => a.id === agentId);
      if (!agent || runtimeId !== `dsh-${agent.id}`) return json(res, 404, { error: "unknown runtime" });
      // The channel socket is the reachability truth. `/describe` is metadata: a busy plugin can miss
      // its probe while the runtime is alive, and that must not read as "unreachable" to the window.
      if (!runtimePortOf(agent.id)) return json(res, 503, { error: "this runtime is unreachable" });
      // metadata and the store read are independent; one stalled describe must not delay the rows
      const [plugin, snap] = await Promise.all([pluginFor(agent.id), snapshot()]);
      // A connected plugin that could not hand over its store is not an empty agent: keep the cache.
      if (!snap.reach[agent.id]) return json(res, 503, { error: "this runtime did not answer" });
      const closed = await closedIdsFor(agent.id, plugin);
      const rows = (snap.byAgent[agent.id] ?? []).map((session) =>
        titled(closed.has(session.id) ? { ...session, closed: true } : session),
      );
      // The plugin's live list can be empty after a restart (its store is loaded lazily), but its
      // handshake still names the session the harness calls its main one; pin that row here.
      const primaryId = plugin?.primarySessionId;
      const visible = changed(rows);
      return json(res, 200, primaryId ? visible.map((session) => (session.id === primaryId ? { ...session, primary: true } : session)) : visible);
    }

    // The full artifact payloads for a session: the window prefetches this once the newest transcript
    // is on screen, so opening an artifact tab does not wait for the log read again.
    const artifactsRoute = url.pathname.match(/^\/api\/sessions\/([^/]+)\/artifacts$/);
    if (artifactsRoute) {
      const id = decodeURIComponent(artifactsRoute[1]);
      if (!isSafeId(id)) return json(res, 400, { error: "bad session id" });
      const agentId = url.searchParams.get("agent") ?? "";
      requireAgent(agentId, "read");
      const otherAgent = otherAgents().find((a) => a.id === agentId);
      if (otherAgent) {
        const direct = await otherAgent.artifacts?.(id);
        if (direct) return json(res, 200, { artifacts: direct });
        const projection = await otherAgent.read(id).catch(() => undefined);
        return json(res, 200, { artifacts: projection?.artifacts ?? [] });
      }
      const named = fleet().dsh.find((agent) => agent.id === agentId);
      if (!named) return json(res, 404, { error: "no such session" });
      const artifacts = await pluginArtifacts(await pluginFor(named.id), id, named.id);
      return json(res, 200, { artifacts });
    }

    const artifactRoute = url.pathname.match(/^\/api\/sessions\/([^/]+)\/artifacts\/([^/]+)$/);
    if (artifactRoute) {
      const id = decodeURIComponent(artifactRoute[1]);
      const artifactId = decodeURIComponent(artifactRoute[2]);
      if (!isSafeId(id)) return json(res, 400, { error: "bad session id" });
      const agentId = url.searchParams.get("agent") ?? "";
      requireAgent(agentId, "read");
      const otherAgent = otherAgents().find((a) => a.id === agentId);
      if (otherAgent) {
        const single = await otherAgent.artifact?.(id, artifactId);
        const direct = single ? undefined : await otherAgent.artifacts?.(id);
        const projection = single
          ? { artifacts: [single] }
          : direct
            ? { artifacts: direct }
            : await otherAgent.read(id).catch(() => undefined);
        const artifact = (projection?.artifacts ?? []).find((item) => item?.id === artifactId);
        if (!artifact?.html) return json(res, 404, { error: "no such artifact" });
        res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
        return res.end(artifact.html);
      }
      const named = fleet().dsh.find((agent) => agent.id === agentId);
      if (!named) return json(res, 404, { error: "no such session" });
      const artifact = await pluginArtifact(await pluginFor(named.id), id, artifactId, named.id);
      if (!artifact?.html) return json(res, 404, { error: "no such artifact" });
      // text/plain: a direct visit shows the source, never runs it on the bridge origin; the content
      // panel reads the text and renders it in its sandboxed frame with the theme applied.
      res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff" });
      return res.end(artifact.html);
    }

    const one = url.pathname.match(/^\/api\/sessions\/([^/]+)$/);
    if (one) {
      const id = decodeURIComponent(one[1]);
      if (!isSafeId(id)) return json(res, 400, { error: "bad session id" });
      const namedAgent = url.searchParams.get("agent");
      if (namedAgent) requireAgent(namedAgent, "read");
      else if (principal.role !== "admin") throw Object.assign(new Error("no such session"), { status: 404 });
      // transcript paging: `before` is opaque to the bridge (DSH uses a seq, aerie an item id)
      const rawBefore = url.searchParams.get("before");
      const rawCursor = rawBefore === null || rawBefore === "" ? undefined : rawBefore;
      const otherAgent = otherAgents().find((a) => a.id === url.searchParams.get("agent"));
      if (otherAgent) {
        const list = await otherSessionsOf(otherAgent.id);
        const base = list.find((s) => s.id === id);
        if (!base) return json(res, 404, { error: "no such session in this harness" });
        const read = await cachedDetail(`${otherAgent.id}:${id}:${rawCursor ?? ""}`, () =>
          otherAgent.read(id, { artifacts: false, before: rawCursor }).then((projection) => (projection ? { projection } : undefined)),
        );
        if (!read) return json(res, 502, { error: "the harness could not read this session" });
        const { projection } = read;
        warmAttachments(otherAgent.id, id, projection.items);
        // the same debt rule as the DSH branch: say whether a plugin produced this or a fallback read
        const implementation = (await otherAgent.describe()) ? "plugin" : otherAgent.runtime.implementation ?? "file";
        const override = sessionTitleOf(otherAgent.id, id);
        return json(res, 200, {
          ...base,
          title: override ?? projection.title ?? base.title,
          ...(projection.surface ? { surface: projection.surface } : {}),
          ...(projection.lineage ? { lineage: projection.lineage } : {}),
          ...(projection.peer ? { peer: projection.peer } : {}),
          ...((projection.model ?? base.model) ? { model: projection.model ?? base.model } : {}),
          ...(projection.closed || base.closed ? { closed: true } : {}),
          ...(projection.tags || base.tags ? { tags: projection.tags ?? base.tags } : {}),
          items: projection.items ?? [],
          hasMore: Boolean(projection.hasMore),
          ...(projection.cursor ? { cursor: String(projection.cursor) } : {}),
          // content the harness pushed is part of the session, whichever connector reads it
          artifacts: projection.artifacts ?? base.artifacts ?? [],
          approvals: projection.approvals ?? base.approvals ?? [],
          progress: projection.progress ?? [],
          ...(projection.lastError ? { lastError: projection.lastError } : {}),
          source: implementation,
          asOf: new Date().toISOString(),
        });
      }
      // The plugin the caller names is the only source: it owns the persisted index and the cold
      // transcript. No store walk, no RPC, no log read on the bridge.
      const named = fleet().dsh.find((agent) => agent.id === url.searchParams.get("agent"));
      if (!named) return json(res, 404, { error: "no such session" });
      const before = rawCursor === undefined ? undefined : Number(rawCursor);
      if (before !== undefined && (!Number.isFinite(before) || before < 0)) return json(res, 400, { error: "bad cursor" });
      const live = await cachedDetail(`${named.id}:${id}:${rawCursor ?? ""}`, async () =>
        pluginSession(await pluginFor(named.id), id, before, { agentId: named.id }),
      );
      if (!live) return json(res, 404, { error: "no such session" });
      warmAttachments(named.id, id, live.items);
      const closed = await closedIdsFor(named.id);
      const override = sessionTitleOf(named.id, id);
      return json(res, 200, {
        ...live,
        ...(closed.has(id) ? { closed: true } : {}),
        ...(override ? { title: override } : {}),
        progress: Array.isArray(live.progress) ? live.progress : await progressOf(named.id, id),
        source: "plugin",
        asOf: new Date().toISOString(),
      });
    }

    // A human's title for a session: Aviary keeps the override itself (a harness exposes no rename),
    // stores it beside its other state, and returns the title the session now has — the override, or
    // the harness's own title when the field was cleared. An absent title field is a 400, never a clear.
    const titleRoute = url.pathname.match(/^\/api\/sessions\/([^/]+)\/title$/);
    if (titleRoute) {
      if (req.method !== "PATCH") return json(res, 405, { error: "use PATCH" });
      const id = decodeURIComponent(titleRoute[1]);
      if (!isSafeId(id)) return json(res, 400, { error: "bad session id" });
      const agentId = url.searchParams.get("agent") ?? "";
      if (!agentId) throw Object.assign(new Error("no such session"), { status: 404 });
      requireAgent(agentId, "send");
      const body = (await readJson(req)) ?? {};
      if (typeof body.title !== "string") return json(res, 400, { error: "a title is required" });
      if (body.title.trim().length > SESSION_TITLE_MAX) {
        return json(res, 400, { error: `a session title can be at most ${SESSION_TITLE_MAX} characters` });
      }
      try {
        const baseline = await sessionBaselineTitle(agentId, id);
        if (baseline === undefined) return json(res, 404, { error: "no such session" });
        const entry = setSessionTitle(agentId, id, body.title);
        return json(res, 200, { ok: true, title: entry.title || baseline });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    // The agent's own portrait, as its harness plugin serves it. The bytes are copied into Aviary's own
    // store on first sight (and only when the plugin's version changes), so the window fetches them from
    // the bridge and an unreachable harness leaves the last copy in place.
    const portrait = url.pathname.match(/^\/api\/agents\/([^/]+)\/avatar$/);
    if (portrait && req.method === "GET") {
      const agentId = decodeURIComponent(portrait[1]);
      const dsh = fleet().dsh.find((a) => a.id === agentId);
      const other = dsh ? undefined : otherAgents().find((a) => a.id === agentId);
      if (!dsh && !other) return json(res, 404, { error: "no such agent" });
      requireAgent(agentId, "read");
      const port = await pluginPortOf(agentId);
      if (port) {
        const theme = await pluginTheme(agentId);
        if (theme && !theme.avatar?.image) {
          // the agent has taken its portrait down; a stale copy is not its appearance any more
          return json(res, 404, { error: "no avatar for this agent" });
        }
        const version = theme?.avatar?.version;
        if (version) {
          const stored = storedAvatar(agentId);
          if (!stored || stored.stamp !== String(version)) {
            try {
              const response = await fetch(`http://127.0.0.1:${port}/avatar`, { signal: AbortSignal.timeout(8000) });
              if (response.ok) {
                const bytes = Buffer.from(await response.arrayBuffer());
                const ext = extOfType(response.headers.get("content-type"));
                if (ext && bytes.length > 0 && bytes.length <= 4 * 1024 * 1024) {
                  storeAvatar(agentId, `avatar.${ext}`, bytes, String(version));
                }
              }
            } catch {
              /* the plugin did not answer: the last stored copy is served below */
            }
          }
        }
      }
      const file = storedAvatar(agentId);
      if (!file) return json(res, 404, { error: "no avatar for this agent" });
      // The URL's version is the stored copy's fingerprint: a matching request can be cached for a
      // year, because a changed picture gets a new URL. A stale or absent version revalidates.
      const current = file.stamp === undefined || file.stamp === null ? undefined : String(file.stamp);
      const immutable = current !== undefined && url.searchParams.get("v") === current;
      res.writeHead(200, {
        "content-type": file.type,
        "cache-control": immutable ? "public, max-age=31536000, immutable" : "no-cache",
        ...(current ? { etag: `"${current}"` } : {}),
        "content-length": file.bytes.length,
      });
      return res.end(file.bytes);
    }

    const create = url.pathname.match(/^\/api\/agents\/([^/]+)\/sessions$/);
    if (create && req.method === "POST") {
      const agentId = decodeURIComponent(create[1]);
      requireAgent(agentId, "send");
      const plugin = await pluginFor(agentId);
      if (!plugin) return json(res, 501, { error: "this harness cannot create sessions (no plugin)" });
      const body = (await readJson(req)) ?? {};
      // the plugin's own workspace is the default; it knows where its sessions live
      const request = { ...body };
      const response = await fetch(`http://127.0.0.1:${plugin.port}/sessions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
        signal: AbortSignal.timeout(8000),
      });
      const answer = (await response.json().catch(() => ({}))) ?? {};
      // an id is not a title (SPEC §4.2.2): a plugin that echoes the id must not rename the new row
      if (answer.id && answer.title === answer.id) delete answer.title;
      return json(res, response.status, answer);
    }

    const bytes = url.pathname.match(/^\/api\/attachments\/([^/]+)\/([^/]+)\/([^/]+)$/);
    if (bytes && (req.method === "GET" || req.method === "HEAD")) {
      const [, agentId, sessionId, attachmentId] = bytes.map(decodeURIComponent);
      requireAgent(agentId, "read");
      let file;
      try {
        file = await attachmentFile(agentId, sessionId, attachmentId);
      } catch (error) {
        return json(res, Number(error?.status) || 502, { error: String(error?.message ?? error) });
      }
      const signed = await OBJECT_STORE.downloadUrl(file);
      if (url.searchParams.get("json") === "1") return json(res, 200, signed);
      res.writeHead(302, { location: signed.url, "cache-control": "no-store", ...SECURITY_HEADERS });
      return res.end();
    }

    const send = url.pathname.match(/^\/api\/sessions\/([^/]+)\/messages$/);
    if (send && req.method === "POST") {
      const id = decodeURIComponent(send[1]);
      if (!isSafeId(id)) return json(res, 400, { error: "bad session id" });
      // a non-DSH harness answers for itself: the id alone does not say which harness owns it
      const namedAgent = url.searchParams.get("agent");
      const agentId = namedAgent ?? "";
      if (!agentId) throw Object.assign(new Error("no such session"), { status: 404 });
      requireAgent(agentId, "send");
      const other = otherAgents().find((agent) => agent.id === namedAgent);
      if (other) {
        const body = (await readJson(req, MAX_MESSAGE_BODY)) ?? {};
        if (body.audio !== undefined) return json(res, 400, { error: "this harness accepts text only" });
        const described = await other.describe?.().catch(() => undefined);
        const caps = Array.isArray(described?.capabilities) ? described.capabilities : [];
        let files;
        if (body.files !== undefined) {
          if (!caps.includes("files")) return json(res, 400, { error: "this harness does not accept files" });
          const resolved = await resolveMessageFiles(agentId, body.files);
          if (resolved.error) return json(res, resolved.status, { error: resolved.error });
          files = resolved.files;
        }
        const result = await other.send(
          id,
          String(body.text ?? ""),
          body.mode === "steer" ? "steer" : "turn",
          files ? { files } : undefined,
        );
        return json(res, result.status, result.body);
      }
      // only a session this window started is writable from here; a Feishu/CLI/subagent session is read
      if (!id.startsWith("aviary-")) return json(res, 409, { error: "this session belongs to another surface; it is read-only in Aviary" });
      const plugin = await pluginFor(agentId);
      if (!plugin) return json(res, 501, { error: "this harness has no send path (no plugin)" });
      const body = (await readJson(req, MAX_MESSAGE_BODY)) ?? {};
      // audio is forwarded only where the plugin advertises `voice`; DSH's models accept text/image,
      // and an audio part in its history would fail every later turn (measured live 2026-12-07)
      if (body.audio !== undefined && !(plugin.capabilities ?? []).includes("voice")) {
        return json(res, 415, { error: "this harness cannot accept audio; send the transcript" });
      }
      const payload = { text: String(body.text ?? ""), mode: body.mode === "steer" ? "steer" : "turn" };
      // A spoken turn asks the harness to answer in short, first-person speech; the transcript stays clean.
      if (body.voice === true) payload.voice = true;
      // The human behind this send travels with it; the plugin records it on the user message's
      // source so a multi-participant transcript can name the actor rather than assuming the reader.
      payload.sender = {
        kind: "human",
        id: principal.id,
        name: principal.displayName ?? principal.id,
        ...(principal.avatar ? { avatar: { image: principal.avatar } } : {}),
      };
      // a voice note is forwarded untouched: the plugin is the one that validates and shapes it
      if (body.audio !== undefined) payload.audio = body.audio;
      // Files travel by reference: the browser already uploaded the bytes to the object store; the
      // bridge passes the plugin a short-lived signed URL so the plugin downloads from the CDN itself
      // and the bytes never cross this process. Legacy inline base64 files still pass through for
      // older callers.
      if (body.files !== undefined) {
        const resolved = await resolveMessageFiles(agentId, body.files);
        if (resolved.error) return json(res, resolved.status, { error: resolved.error });
        payload.files = resolved.files;
      }
      // the browser's zone is metadata, not a part; the plugin decides whether the host can carry it
      if (typeof body.clientTimeZone === "string" && body.clientTimeZone) {
        payload.clientTimeZone = body.clientTimeZone.slice(0, 64);
      }
      const response = await fetch(`http://127.0.0.1:${plugin.port}/sessions/${encodeURIComponent(id)}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        // a send to a cold session makes the harness load it first; that takes longer than a delivery
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      });
      return json(res, response.status, await response.json().catch(() => ({})));
    }

    const interrupt = url.pathname.match(/^\/api\/sessions\/([^/]+)\/interrupt$/);
    if (interrupt && req.method === "POST") {
      const id = decodeURIComponent(interrupt[1]);
      if (!isSafeId(id)) return json(res, 400, { error: "bad session id" });
      const namedAgent = url.searchParams.get("agent");
      const agentId = namedAgent ?? "";
      if (!agentId) throw Object.assign(new Error("no such session"), { status: 404 });
      requireAgent(agentId, "send");
      const other = otherAgents().find((agent) => agent.id === namedAgent);
      if (other) {
        const result = await other.stop(id);
        return json(res, result.status, result.body);
      }
      if (!id.startsWith("aviary-")) return json(res, 409, { error: "this session belongs to another surface; it is read-only in Aviary" });
      const plugin = await pluginFor(agentId);
      if (!plugin) return json(res, 501, { error: "this harness has no stop path (no plugin)" });
      const response = await fetch(`http://127.0.0.1:${plugin.port}/sessions/${encodeURIComponent(id)}/interrupt`, {
        method: "POST",
        signal: AbortSignal.timeout(8000),
      });
      return json(res, response.status, await response.json().catch(() => ({})));
    }

    const visibility = url.pathname.match(/^\/api\/sessions\/([^/]+)\/(close|unclose)$/);
    if (visibility && req.method === "POST") {
      const id = decodeURIComponent(visibility[1]);
      if (!isSafeId(id)) return json(res, 400, { error: "bad session id" });
      const closed = visibility[2] === "close";
      const namedAgent = url.searchParams.get("agent");
      const agentId = namedAgent ?? "";
      if (!agentId) throw Object.assign(new Error("no such session"), { status: 404 });
      requireAgent(agentId, "send");
      const other = otherAgents().find((agent) => agent.id === namedAgent);
      if (other) {
        if (typeof other.setClosed !== "function") return json(res, 501, { error: "this harness cannot close sessions" });
        const result = await other.setClosed(id, closed);
        return json(res, result.status, result.body);
      }
      const plugin = await pluginFor(agentId);
      if (!plugin) return json(res, 501, { error: "this harness has no close path (no plugin)" });
      const response = await fetch(
        `http://127.0.0.1:${plugin.port}/sessions/${encodeURIComponent(id)}/${closed ? "close" : "unclose"}`,
        { method: "POST", signal: AbortSignal.timeout(8000) },
      );
      return json(res, response.status, await response.json().catch(() => ({})));
    }

    const approval = url.pathname.match(/^\/api\/approvals\/([^/]+)$/);
    if (approval && req.method === "POST") {
      const body = (await readJson(req)) ?? {};
      const verdict = String(body.verdict ?? body.choice ?? "");
      if (!verdict) return json(res, 400, { error: "a decision needs a verdict" });
      // approvals are not scoped to an agent in the old contract; the harness that owns them is the one
      // connector that advertises them (or the one named, when the window learns to say)
      const owner = otherAgents().find((agent) => agent.id === url.searchParams.get("agent")) ?? otherAgents()[0];
      if (!owner) return json(res, 501, { error: "no harness advertises approvals" });
      requireAgent(owner.id, "decide");
      const result = await owner.decide(decodeURIComponent(approval[1]), verdict);
      return json(res, result.status, result.body);
    }
    if (url.pathname === "/api/approvals" || url.pathname.startsWith("/api/approvals/")) {
      return json(res, 501, { error: "DSH has no approvals API in this path (SPEC §4.2)" });
    }
    // Direct object delivery: the bridge issues tickets and signed URLs; bytes never pass through it.
    if (url.pathname === "/api/uploads") {
      if (req.method !== "POST") return json(res, 405, { error: "use POST" });
      const body = (await readJson(req)) ?? {};
      const agent = typeof body.agent === "string" ? body.agent : "";
      if (!agent) return json(res, 400, { error: "agent is required" });
      requireAgent(agent, "send");
      try {
        const ticket = await OBJECT_STORE.createUpload({
          agent,
          sessionId: body.sessionId,
          owner: principal.id,
          name: body.name,
          mime: body.mime,
          size: body.size,
          sha256: body.sha256,
        });
        return json(res, 201, ticket);
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    const uploadContent = url.pathname.match(/^\/api\/uploads\/([^/]+)\/content$/);
    if (uploadContent && req.method === "PUT") {
      if (OBJECT_STORE.backend !== "local") return json(res, 404, { error: "upload directly to the storage URL" });
      const id = decodeURIComponent(uploadContent[1]);
      const row = OBJECT_STORE.getRawRow(id);
      if (!row || row.owner !== principal.id) return json(res, 404, { error: "no such upload" });
      try {
        const bytes = await readBytes(req, OBJECT_STORE.maxBytes);
        const file = await OBJECT_STORE.writeLocalUpload(id, bytes);
        return json(res, 200, { id: file.id, status: file.status });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    const completeUpload = url.pathname.match(/^\/api\/uploads\/([^/]+)\/complete$/);
    if (completeUpload && req.method === "POST") {
      const id = decodeURIComponent(completeUpload[1]);
      try {
        const file = await OBJECT_STORE.completeUpload({ id, owner: principal.id });
        EVENT_LOG.append({
          type: "aviary/file",
          agent: file.agent,
          ...(file.sessionId ? { sessionId: file.sessionId } : {}),
          data: { file },
        });
        return json(res, 200, { ...file, url: `/api/files/${encodeURIComponent(file.id)}` });
      } catch (error) {
        return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
      }
    }

    const fileContent = url.pathname.match(/^\/api\/files\/([^/]+)\/content$/);
    if (fileContent && (req.method === "GET" || req.method === "HEAD")) {
      if (OBJECT_STORE.backend !== "local") return json(res, 404, { error: "no local object route" });
      const id = decodeURIComponent(fileContent[1]);
      if (!OBJECT_STORE.verifyLocalDownload(id, url.searchParams.get("exp"), url.searchParams.get("sig"))) {
        return json(res, 403, { error: "signed URL expired or invalid" });
      }
      const row = OBJECT_STORE.getRawRow(id);
      try {
        const out = await OBJECT_STORE.readLocalObject(row, { range: req.headers.range });
        const unsafe = row.mime === "text/html" || row.mime === "image/svg+xml";
        res.writeHead(out.status, {
          "content-type": row.mime,
          "cache-control": "private, max-age=60",
          "content-disposition": `inline; filename="${String(row.name).replace(/["\\]/g, "_")}"`,
          "x-content-type-options": "nosniff",
          ...(unsafe ? { "content-security-policy": "sandbox" } : {}),
          ...out.headers,
        });
        if (req.method === "HEAD") return res.end();
        return res.end(out.bytes);
      } catch {
        return json(res, 404, { error: "no such file" });
      }
    }

    const fileRoute = url.pathname.match(/^\/api\/files\/([^/]+)$/);
    if (fileRoute && req.method === "GET") {
      const id = decodeURIComponent(fileRoute[1]);
      const row = OBJECT_STORE.getRawRow(id);
      if (!row || row.status !== "active") return json(res, 404, { error: "no such file" });
      requireAgent(row.agent, "read");
      try {
        const signed = await OBJECT_STORE.downloadUrl(id);
        if (url.searchParams.get("json") === "1") return json(res, 200, signed);
        res.writeHead(302, {
          location: signed.url,
          "cache-control": "no-store",
          ...SECURITY_HEADERS,
        });
        return res.end();
      } catch (error) {
        return json(res, Number(error?.status) || 404, { error: String(error?.message ?? error) });
      }
    }

    if (url.pathname.startsWith("/api/")) return json(res, 404, { error: "no such endpoint" });

    // `/admin` is the standalone console entry (admin.html); `/` is the client shell.
    const staticPath =
      url.pathname === "/admin" || url.pathname === "/admin/" ? "/admin.html" : url.pathname;
    const path = normalize(join(ROOT, staticPath === "/" ? "index.html" : staticPath));
    if (!path.startsWith(ROOT)) return json(res, 403, { error: "no" });
    const file = existsSync(path) ? path : join(ROOT, "index.html");
    const body = await readFile(file);
    // The shell is revalidated, the worker and its manifest especially so a deploy can replace them;
    // only the hashed build assets are immutable.
    const cacheControl = file.endsWith("index.html") || file.endsWith("admin.html")
      ? "no-store"
      : file.endsWith("sw.js") || file.endsWith("manifest.webmanifest")
        ? "no-cache"
        : "public, max-age=31536000, immutable";
    res.writeHead(200, {
      "content-type": MIME[extname(file)] ?? "application/octet-stream",
      "cache-control": cacheControl,
      ...SECURITY_HEADERS,
    });
    res.end(body);
  } catch (error) {
    json(res, Number(error?.status) || 500, { error: String(error?.message ?? error) });
  }
});

// The runtime channel is the only path to an agent: the plugin opens it, and the bridge answers the
// plugin's ordinary HTTP contract through a loopback adapter. The upgrade is attached to the same
// server so the public door is one port, one origin.
const runtimeChannel = createRuntimeChannel({
  knownAgent: (id) => {
    try {
      const roster = fleet();
      return [...roster.dsh, ...roster.other].some((agent) => agent.id === id);
    } catch {
      return false;
    }
  },
});
server.on("upgrade", runtimeChannel.handleUpgrade);
// Every runtime event is persisted before any browser stream sees it; the stream is a cursor over
// this log and can replay after a reconnect. Cache invalidation lives here so it happens even when
// no browser is connected.
runtimeChannel.subscribeAll((agentId, event, data) => {
  snapshotCache.at = 0;
  otherCache.at = 0;
  detailCache.clear();
  agentsPayloadCache.at = 0;
  const sessionId =
    data && typeof data === "object" && typeof data.sessionId === "string" ? data.sessionId : undefined;
  // Live projected items name attachments on the plugin's own route; rewrite them to the bridge's
  // agent-scoped route before they are logged or streamed, exactly as a transcript read does.
  const payload =
    data && typeof data === "object" && !Array.isArray(data) ? bridgeEventAttachments(agentId, event, data) : { data };
  try {
    EVENT_LOG.append({
      type: event,
      agent: agentId,
      ...(sessionId ? { sessionId } : {}),
      data: payload,
    });
  } catch (error) {
    console.warn(`aviary: event log append failed — ${error?.message ?? error}`);
  }
});
runtimeChannel.subscribeAll(handlePushEvent);

// fail fast on a roster that cannot be served, instead of answering with half a fleet
const started = fleet();
const bootstrapped = controlPlane.bootstrap({
  agents: [...started.dsh, ...started.other].map((agent) => agent.id),
  admin: BOOTSTRAP_ADMIN,
  users: BOOTSTRAP_USERS,
});
if (bootstrapped.created) {
  console.log(
    `aviary: control plane bootstrapped — ${bootstrapped.admin.displayName}, ${started.dsh.length + started.other.length} agents`,
  );
}
if (bootstrapped.users.length) {
  console.log(`aviary: seeded ${bootstrapped.users.length} people — ${bootstrapped.users.map((user) => user.displayName).join(", ")}`);
}
if (AUTH_MODE === "oidc" && !BOOTSTRAP_ADMIN.email) {
  console.warn("aviary: AVIARY_BOOTSTRAP_ADMIN_EMAIL is empty; no human can bind to the admin");
}
server.listen(PORT, HOST, () => {
  console.log(
    `aviary: http://127.0.0.1:${PORT}/  (connector on /api, ${started.dsh.length} dsh + ${started.other.length} other harnesses, auth ${AUTH_MODE}${OIDC ? ` @ ${OIDC.issuer}` : ""})`,
  );
});

// One stop path for the channel's sockets and adapters; the adapters are real listeners and would
// otherwise keep the process alive after systemd says stop.
const stop = () => {
  runtimeChannel.close();
  try {
    A2A.close();
    EVENT_LOG.close();
    OBJECT_STORE.close();
  } catch {
    /* already closed */
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
