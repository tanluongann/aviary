#!/usr/bin/env node
// Aviary's messaging client: send a message to an agent or to a person (docs/AVIARY-MESSAGES.md).
//
// The recipient decides the channel: another agent is reached through the hub, a person (`user:<id>`)
// in this agent's chat with them. It talks only to the local harness plugin's adapter door — the plugin
// holds the runtime token and the hub does identity, authorization and durability. There is no --from
// flag: the agent's identity
// is the plugin's authenticated runtime binding. A legacy script's `--from` is therefore not
// accepted; callers that need a sender use their own plugin.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
const command = args.shift() ?? "";
const flags = {};
const positional = [];
for (let i = 0; i < args.length; i += 1) {
  const arg = args[i];
  if (arg.startsWith("--")) {
    const key = arg.slice(2);
    if (key === "json" || key === "wait" || key === "no-wait") {
      flags[key] = true;
    } else if (i + 1 < args.length && !args[i + 1].startsWith("--")) {
      const value = args[++i];
      if (key === "file") flags.file = [...(Array.isArray(flags.file) ? flags.file : []), value];
      else if (key === "artifact") flags.artifact = [...(Array.isArray(flags.artifact) ? flags.artifact : []), value];
      else flags[key] = value;
    } else {
      flags[key] = true;
    }
  } else {
    positional.push(arg);
  }
}

/** `user:<id>` (or `human:<id>`) names a person; anything else is an agent id. The hub decides access. */
function targetOf(value) {
  const match = /^(?:user|human):(.+)$/.exec(String(value));
  return match ? { kind: "human", id: match[1].trim() } : value;
}

function fail(message, code = 1) {
  process.stderr.write(`aviary: ${message}\n`);
  process.exit(code);
}

/** Attach paths as the caller's shell meant them: relative paths resolve from this client's cwd, not
 *  from the plugin's workspace root. The plugin still rejects anything outside the workspace. */
const attachSpecs = (paths) => paths.map((path) => ({ path: resolve(String(path)) }));

function discoverUrl() {
  if (flags.url || process.env.AVIARY_A2A_URL) return String(flags.url ?? process.env.AVIARY_A2A_URL);
  const candidates = [];
  // The newer `.aviary.json` first; `.aviary-a2a.json` is the same file under its older name.
  if (process.env.DSH_PROFILE_DIR) candidates.push(join(process.env.DSH_PROFILE_DIR, ".aviary.json"));
  candidates.push(join(process.cwd(), ".aviary.json"));
  if (process.env.DSH_PROFILE_DIR) candidates.push(join(process.env.DSH_PROFILE_DIR, ".aviary-a2a.json"));
  candidates.push(join(process.cwd(), ".aviary-a2a.json"));
  const agent = process.env.DSH_PROFILE || process.env.A2A_AGENT || process.env.OPENCLAW_AGENT_ID;
  const dshHome = process.env.DSH_HOME || join(homedir(), ".dsh");
  if (agent) candidates.push(join(dshHome, agent, ".aviary.json"), join(dshHome, agent, ".aviary-a2a.json"));
  for (const path of candidates) {
    if (!existsSync(path)) continue;
    try {
      const value = JSON.parse(readFileSync(path, "utf8"));
      if (value && typeof value.url === "string" && value.url) return value.url.replace(/\/$/, "");
    } catch {
      /* try the next candidate */
    }
  }
  fail("no local adapter found — set AVIARY_A2A_URL or run from the agent workspace with the plugin's discovery file");
}

async function call(method, path, body) {
  const url = `${discoverUrl()}${path}`;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: body !== undefined ? { "content-type": "application/json" } : {},
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    fail(`adapter unreachable: ${error?.message ?? error}`);
  }
  const text = await response.text();
  let parsed;
  try {
    parsed = text ? JSON.parse(text) : {};
  } catch {
    parsed = { raw: text.slice(0, 500) };
  }
  if (!response.ok) {
    const message = parsed?.error ?? JSON.stringify(parsed);
    if (flags.json) process.stdout.write(`${JSON.stringify({ status: response.status, ...parsed }, null, 2)}\n`);
    // A refusal is its own exit code whichever output was asked for, as in the Python client.
    fail(`hub answered ${response.status}: ${message}`, response.status === 409 || response.status === 403 ? 3 : 1);
  }
  return parsed;
}

/** 0 the request was answered; 3 it ended without an answer; 2 it is still running (time ran out). */
const waitExit = (state) =>
  state === "completed" ? 0 : ["failed", "rejected", "cancelled", "expired"].includes(state) ? 3 : 2;

/** A file in a message: where the adapter fetched it on this machine, else its name. */
const fileLine = (part) => {
  const name = part.name ?? part.objectId ?? "file";
  if (part.path) return `file: ${name} -> ${part.path}`;
  if (part.note) return `file: ${name} (${part.note})`;
  return `file: ${name}${part.url ? ` (download: ${part.url})` : ""}`;
};

/** An artifact in a message: its title, and where the adapter fetched it on this machine. */
const artifactLine = (part) => {
  const title = part.title ?? part.name ?? part.artifactId ?? part.objectId ?? "artifact";
  if (part.path) return `artifact: ${title} -> ${part.path}`;
  if (part.note) return `artifact: ${title} (${part.note})`;
  return `artifact: ${title}${part.url ? ` (download: ${part.url})` : ""}`;
};

const textOf = (message) => {
  const parts = Array.isArray(message?.parts) ? message.parts : [];
  return parts
    .map((part) =>
      part.type === "text"
        ? part.text
        : part.type === "data"
          ? JSON.stringify(part.data)
          : part.type === "file"
            ? fileLine(part)
            : part.type === "artifact"
              ? artifactLine(part)
              : "",
    )
    .filter(Boolean)
    .join("\n");
};

const resultText = (detail) => {
  const request = detail?.request ?? detail;
  const messages = Array.isArray(detail?.messages) ? detail.messages : [];
  const result = messages.find((message) => message.kind === "result" || message.kind === "error");
  if (result) return textOf(result);
  if (typeof request?.result === "string") return request.result;
  return "";
};

const printRequest = (detail) => {
  const request = detail?.request ?? detail;
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(detail, null, 2)}\n`);
    return;
  }
  const line = `${request.id} ${request.state}${request.reason ? ` (${request.reason})` : ""}${request.error ? ` (${request.error})` : ""}`;
  process.stdout.write(`${line}\n`);
  if (request.sessionId) process.stdout.write(`chat ${request.sessionId}\n`);
  const text = resultText(detail);
  if (text) process.stdout.write(`${text}\n`);
};

async function waitFor(requestId, timeoutSeconds) {
  const deadline = Date.now() + timeoutSeconds * 1000;
  for (;;) {
    const detail = await call("GET", `/a2a/requests/${encodeURIComponent(requestId)}`);
    const request = detail?.request ?? detail;
    if (["completed", "failed", "cancelled", "expired", "rejected"].includes(request?.state)) return detail;
    if (Date.now() >= deadline) return detail;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

function readText() {
  if (typeof flags.text === "string") return flags.text;
  if (typeof flags["body-file"] === "string") {
    try {
      return readFileSync(flags["body-file"], "utf8").replace(/\n$/, "");
    } catch (error) {
      fail(`cannot read --body-file: ${error?.message ?? error}`);
    }
  }
  return positional.join(" ");
}

function parseData() {
  if (flags.data === undefined) return undefined;
  try {
    return JSON.parse(String(flags.data));
  } catch {
    fail("--data must be JSON");
  }
}

async function main() {
  if (!command || command === "help" || command === "--help") {
    process.stdout.write(
      [
        "usage: aviary send <agent> | user:<person> [message] [--text ...] [--body-file ...] [--purpose K] [--intent K] [--topics a,b] [--client-id ID] [--file PATH ...] [--artifact PATH ...] [--session ID] [--wait] [--timeout N] [--json]",
        "       aviary reply <request-id> [--text ...] [--data JSON] [--parts JSON] [--file PATH ...] [--artifact PATH ...] [--json]",
        "       aviary progress <request-id> [--label ...] [--percent N] [--eta N] [--text ...]",
        "       aviary status <request-id> | aviary await <request-id> [--timeout N]",
        "       aviary threads [--limit N] | aviary sessions | aviary cancel <request-id>",
        "       aviary admin                     # the administration guide: who this agent is and what it may set",
        "       aviary admin <METHOD> /api/admin/… [--data JSON | --body-file FILE]   # an agent admin only",
      ].join("\n") + "\n",
    );
    return;
  }
  if (command === "send") {
    const to = positional.shift();
    const text = readText() || positional.join(" ");
    if (!to) fail("send needs an agent id");
    if (!text && flags.data === undefined && flags.files === undefined && flags.file === undefined && flags.artifact === undefined) fail("send needs text, --body-file, --data, --file or --artifact");
    const target = targetOf(to);
    const toPerson = typeof target === "object" && target.kind === "human";
    if (flags.session && !toPerson) fail("an agent chooses its own session; --session is for a message to a person (user:<id>)");
    const body = {
      to: target,
      ...(flags.session ? { sessionId: String(flags.session) } : {}),
      ...(text ? { text } : {}),
      ...(flags.intent ? { intent: flags.intent } : {}),
      ...(flags.purpose ? { purpose: String(flags.purpose) } : {}),
      ...(flags.topics ? { topics: String(flags.topics).split(",").map((item) => item.trim()).filter(Boolean) } : {}),
      ...(flags["client-id"] ? { clientId: flags["client-id"] } : {}),
      ...(parseData() !== undefined ? { data: parseData() } : {}),
      ...(flags.file ? { files: attachSpecs(Array.isArray(flags.file) ? flags.file : [flags.file]) } : {}),
      ...(flags.artifact ? { artifacts: attachSpecs(Array.isArray(flags.artifact) ? flags.artifact : [flags.artifact]) } : {}),
    };
    const receipt = await call("POST", "/a2a/send", body);
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(receipt, null, 2)}\n`);
    } else {
      process.stdout.write(`${receipt.requestId ?? "?"} ${receipt.state ?? "?"} thread ${receipt.threadId ?? "?"}${receipt.sessionId ? ` chat ${receipt.sessionId}` : ""}${receipt.duplicate ? " (duplicate)" : ""}\n`);
    }
    if (flags.wait && receipt.requestId) {
      const detail = await waitFor(receipt.requestId, Number(flags.timeout ?? 120) || 120);
      const request = detail?.request ?? detail;
      printRequest(detail);
      if (waitExit(request?.state) !== 0) process.exit(waitExit(request?.state));
    }
    return;
  }
  if (command === "reply") {
    const id = positional[0];
    if (!id) fail("reply needs a request id");
    const body = {
      ...(flags.text !== undefined ? { text: String(flags.text) } : {}),
      ...(flags["body-file"] !== undefined ? { text: readText() } : {}),
      ...(flags.data !== undefined ? { data: parseData() } : {}),
      ...(flags.parts !== undefined ? { parts: JSON.parse(String(flags.parts)) } : {}),
      ...(flags.file ? { files: attachSpecs(Array.isArray(flags.file) ? flags.file : [flags.file]) } : {}),
      ...(flags.artifact ? { artifacts: attachSpecs(Array.isArray(flags.artifact) ? flags.artifact : [flags.artifact]) } : {}),
    };
    if (Object.keys(body).length === 0) fail("reply needs --text, --body-file, --data, --parts, --file or --artifact");
    const detail = await call("POST", `/a2a/requests/${encodeURIComponent(id)}/reply`, body);
    printRequest(detail);
    return;
  }
  if (command === "progress") {
    const id = positional[0];
    if (!id) fail("progress needs a request id");
    const body = {
      ...(flags.label !== undefined ? { label: String(flags.label) } : {}),
      ...(flags.percent !== undefined ? { percent: Number(flags.percent) } : {}),
      ...(flags.eta !== undefined ? { etaSeconds: Number(flags.eta) } : {}),
      ...(flags.text !== undefined ? { text: String(flags.text) } : {}),
    };
    const detail = await call("POST", `/a2a/requests/${encodeURIComponent(id)}/progress`, body);
    if (flags.json) process.stdout.write(`${JSON.stringify(detail, null, 2)}\n`);
    else process.stdout.write(`${id} progress\n`);
    return;
  }
  if (command === "status" || command === "await") {
    const id = positional[0];
    if (!id) fail(`${command} needs a request id`);
    const detail =
      command === "await"
        ? await waitFor(id, Number(flags.timeout ?? 120) || 120)
        : await call("GET", `/a2a/requests/${encodeURIComponent(id)}`);
    printRequest(detail);
    const request = detail?.request ?? detail;
    // Same codes as `send --wait`.
    if (command === "await" && waitExit(request?.state) !== 0) process.exit(waitExit(request?.state));
    return;
  }
  if (command === "agents" || command === "directory" || command === "peers") {
    const detail = await call("GET", "/a2a/agents");
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(detail, null, 2)}\n`);
      return;
    }
    const self = detail.self ?? {};
    process.stdout.write(`self: ${self.id ?? "?"}${self.name ? ` — ${self.name}` : ""}\n`);
    for (const agent of detail.agents ?? []) {
      const topics = agent.outbound?.topics ?? [];
      const wants = Array.isArray(agent.interests?.wants) ? agent.interests.wants : [];
      const expects = Array.isArray(agent.interests?.wantsFrom?.[self.id]) ? agent.interests.wantsFrom[self.id] : [];
      const state = agent.canMessage ? "yes" : `no (${agent.reason ?? "blocked"})`;
      process.stdout.write(
        `${agent.id} (${agent.name ?? ""}) — talk: ${state}` +
          (topics.length ? ` · topics: ${topics.join(", ")}` : "") +
          (expects.length ? ` · wants from you: ${expects.join(", ")}` : "") +
          (wants.length ? ` · interests: ${wants.join(", ")}` : "") +
          (agent.profile?.role ? ` · role: ${agent.profile.role}` : "") +
          "\n",
      );
    }
    for (const human of detail.humans ?? []) {
      if (human.canMessage) process.stdout.write(`${human.id} (${human.name ?? ""}) — human, talk: yes\n`);
    }
    return;
  }
  if (command === "sessions") {
    const detail = await call("GET", "/a2a/sessions");
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(detail, null, 2)}\n`);
      return;
    }
    for (const session of detail.sessions ?? []) {
      const purpose = session.purpose ? `[${session.purpose}]` : "[general]";
      const state = session.closed ? "closed" : session.status ?? "idle";
      if (session.kind === "chat") {
        process.stdout.write(`${session.id}  chat ${session.personId ?? "?"}  ${purpose}${session.title ? `  ${session.title}` : ""}  ${state}\n`);
      } else {
        process.stdout.write(`${session.id}  ${session.senderId ?? "?"}  ${purpose}  ${state}\n`);
      }
    }
    return;
  }
  if (command === "threads") {
    const query = flags.limit ? `?limit=${encodeURIComponent(flags.limit)}` : "";
    const detail = await call("GET", `/a2a/threads${query}`);
    if (flags.json) process.stdout.write(`${JSON.stringify(detail, null, 2)}\n`);
    else {
      for (const thread of detail.threads ?? []) {
        const people = (thread.participants ?? []).map((p) => `${p.kind}:${p.id}`).join(", ");
        const purpose = thread.metadata?.purpose ?? thread.title ?? "";
        process.stdout.write(
          `${thread.id}  ${people}${purpose ? `  [${purpose}]` : ""}  ${thread.latestRequest?.state ?? "-"}\n`,
        );
      }
    }
    return;
  }
  if (command === "admin") {
    // Administration through the plugin: the hub decides, with the runtime token it never sees here,
    // whether this agent holds the tenant admin role. Bare `aviary admin` reads the guide.
    const [first, second] = positional;
    const method = first && /^[a-z]+$/i.test(first) ? first.toUpperCase() : "GET";
    const path = method === "GET" && second === undefined ? first ?? "/api/admin" : second;
    if (!path || !/^\/api\/admin(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(path) || path.includes("..")) {
      fail("an admin path starts with /api/admin");
    }
    if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) fail(`unknown admin method: ${first}`);
    let body;
    if (flags["body-file"] !== undefined) {
      try {
        body = JSON.parse(readFileSync(String(flags["body-file"]), "utf8"));
      } catch (error) {
        fail(`--body-file must hold JSON: ${error?.message ?? error}`);
      }
    } else if (flags.data !== undefined) {
      try {
        body = JSON.parse(String(flags.data));
      } catch {
        fail("--data must be JSON");
      }
    }
    const detail = await call("POST", "/a2a/admin", { method, path, ...(body !== undefined ? { body } : {}) });
    if (method === "GET" && path === "/api/admin" && !flags.json) {
      const self = detail.principal ?? {};
      const who = self.admin ? `agent admin (${self.trust ?? "granted"})` : (self.role ?? "?");
      process.stdout.write(`${self.kind ?? "?"}:${self.id ?? "?"} — ${who}\n`);
      for (const line of detail.may ?? []) process.stdout.write(`may: ${line}\n`);
      for (const line of detail.mayNot ?? []) process.stdout.write(`may not: ${line}\n`);
      for (const [name, route] of Object.entries(detail.endpoints ?? {})) process.stdout.write(`${name}: ${route}\n`);
      return;
    }
    process.stdout.write(`${JSON.stringify(detail, null, 2)}\n`);
    return;
  }
  if (command === "cancel") {
    const id = positional[0];
    if (!id) fail("cancel needs a request id");
    const detail = await call("POST", `/a2a/requests/${encodeURIComponent(id)}/cancel`, {});
    printRequest(detail);
    return;
  }
  fail(`unknown command: ${command}`);
}

main().catch((error) => fail(String(error?.message ?? error)));
