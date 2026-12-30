#!/usr/bin/env node
// End-to-end checks against a deployed Aviary, run with a deployment admin token.
//
//   node e2e/production.mjs                     # everything that touches no agent
//   node e2e/production.mjs --turns dusk      # also the cases that start a real turn on that agent
//   node e2e/production.mjs --relay hazel,dusk [--station agent-host]
//     # a three-agent relay: the test's own peer asks one agent to ask a second for a joke and relay
//     # it back. With --station (an ssh host where the agents' adapters answer on loopback) the test
//     # also reads the second agent's own hub record, so the joke is proven to come from it.
//   AVIARY_E2E_BASE=https://aviary.example.com node e2e/production.mjs
//
// The token comes from AVIARY_ADMIN_TOKEN (or legacy AVIARY_SERVICE_ACCOUNT_TOKEN) or the local
// ~/.config/aviary/service-account.json and is
// never printed. Temporary edges — and, for the standard edge, one temporary peer — are removed in
// `finally`, and the last check proves the policy is exactly what it was before the run.
//
// What this cannot cover: the browser window itself (it needs a signed-in person). The token belongs
// to an agent admin, so the administration API is opened with it and tested here.

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const valueOf = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
const turnAt = valueOf("--turns");
const relay = valueOf("--relay")?.split(",").map((id) => id.trim()).filter(Boolean);
const files = valueOf("--files")?.split(",").map((id) => id.trim()).filter(Boolean);
const STATION = valueOf("--station") ?? process.env.AVIARY_E2E_STATION;
const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const pairError = (flag, what) => {
  console.error(`--${flag} takes two different agent ids: ${what}`);
  process.exit(2);
};
if (relay && (relay.length !== 2 || relay.some((id) => !SLUG.test(id)) || relay[0] === relay[1])) {
  pairError("relay", "<the agent that is asked>,<the agent that tells the joke>");
}
if (files && (files.length !== 2 || files.some((id) => !SLUG.test(id)) || files[0] === files[1])) {
  pairError("files", "<the agent that asks for a file>,<the agent that is asked>");
}
const credentialPath = join(homedir(), ".config/aviary/service-account.json");
const credential = existsSync(credentialPath) ? JSON.parse(readFileSync(credentialPath, "utf8")) : {};
const token = process.env.AVIARY_ADMIN_TOKEN ?? process.env.AVIARY_SERVICE_ACCOUNT_TOKEN ?? credential.token;
const BASE = (process.env.AVIARY_E2E_BASE ?? credential.bridge ?? "https://aviary.example.com").replace(/\/$/, "");
const HUMAN = process.env.AVIARY_E2E_HUMAN ?? "avery";
const TURN_TIMEOUT = Number(process.env.AVIARY_E2E_TURN_TIMEOUT ?? 180000);
if (!token) {
  console.error("no admin token: set AVIARY_ADMIN_TOKEN or create ~/.config/aviary/service-account.json");
  process.exit(2);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (text) => createHash("sha256").update(text).digest("hex");
/** JSON with keys in a fixed order, so two reads of one document compare equal. */
const stable = (value) =>
  JSON.stringify(value, (_key, item) => (item && typeof item === "object" && !Array.isArray(item) ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a.localeCompare(b))) : item));
const check = (condition, message) => {
  if (!condition) throw new Error(message);
};
const clip = (text, max = 160) => (String(text).length > max ? `${String(text).slice(0, max)}…` : String(text));
const textOf = (parts) =>
  (Array.isArray(parts) ? parts : [])
    .map((part) => (typeof part === "string" ? part : (part?.text ?? "")))
    .filter(Boolean)
    .join("\n");

async function call(method, path, { bearer = token, body, accept } = {}) {
  const started = Date.now();
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      accept: accept ?? "application/json",
      ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: response.status, json, text, type: response.headers.get("content-type") ?? "", ms: Date.now() - started };
}

/** Run a short Python snippet on the fleet host; it prints one JSON value, which is returned. */
const onStation = (station, script, ...argv) =>
  new Promise((resolve, reject) => {
    const child = spawn("ssh", [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=8",
      station,
      `python3 - ${argv.map((item) => `'${item.replaceAll("'", "'\\''")}'`).join(" ")}`,
    ]);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("close", (code) => {
      try {
        check(code === 0, `ssh ${station} exited ${code}: ${clip(err, 200)}`);
        resolve(JSON.parse(out));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(script);
  });

/**
 * Read, through an agent's own adapter on the fleet host, a request it can see: its state, and its
 * answer with any files. A record read under the answering agent's identity is proof of who answered.
 */
const requestOnStation = (station, agent, requestId) =>
  onStation(
    station,
    [
      "import json, os, sys, urllib.request",
      "agent, request_id = sys.argv[1:3]",
      'base = json.load(open(os.path.expanduser(f"~/.dsh/{agent}/.aviary-a2a.json")))["url"]',
      "with urllib.request.urlopen(base + f'/a2a/requests/{request_id}', timeout=15) as response:",
      "    detail = json.load(response)",
      'request = detail.get("request") or detail',
      'answer = next((m for m in detail.get("messages", []) if m.get("kind") in ("result", "error")), {})',
      'parts = [p for p in answer.get("parts", []) if isinstance(p, dict)]',
      'print(json.dumps({"state": request.get("state"), "requester": (request.get("requester") or {}).get("id"), "target": (request.get("target") or {}).get("id"), "sender": (answer.get("sender") or {}).get("id"), "text": " ".join(p.get("text", "") for p in parts if p.get("type") == "text"), "files": [{"name": p.get("name"), "path": p.get("path")} for p in parts if p.get("type") == "file"]}))',
    ].join("\n"),
    agent,
    requestId,
  );

/** Every copy of a named file in an agent's workspace inboxes on the fleet host, with its text. */
const inboxOnStation = (station, agent, name) =>
  onStation(
    station,
    [
      "import json, os, sys",
      "agent, name = sys.argv[1:3]",
      "hits = []",
      'for root, dirs, files in os.walk(os.path.expanduser(f"~/.dsh/{agent}")):',
      '    dirs[:] = [d for d in dirs if d not in ("node_modules", ".git")]',
      "    # the plugin files attachments under per-session folders below an inbox",
      "    if '/inbox/' not in root + '/':",
      "        continue",
      "    for file in files:",
      '        if file != name and not file.endswith("-" + name):',
      "            continue",
      "        path = os.path.join(root, file)",
      "        try:",
      '            with open(path, encoding="utf-8", errors="replace") as handle:',
      '                hits.append({"path": path, "text": handle.read().strip()})',
      "        except OSError:",
      "            pass",
      "print(json.dumps(hits))",
    ].join("\n"),
    agent,
    name,
  );

// ---- the runner ----------------------------------------------------------------------------------
const results = [];
/**
 * `enabled` says whether the case runs; `needs` is what a skipped case says it is waiting for.
 */
async function test(name, run, { enabled = true, needs, known } = {}) {
  if (!enabled) {
    results.push({ name, state: "skipped", why: `needs ${needs}` });
    console.log(`  ~ ${name}   (skipped: needs ${needs})`);
    return;
  }
  const started = Date.now();
  try {
    const note = await run();
    results.push({ name, state: "passed", ms: Date.now() - started });
    console.log(`  ok ${name}${note ? `   — ${note}` : ""}   (${Date.now() - started} ms)`);
  } catch (error) {
    // A `known` failure is one this file already has a reason for: reported, and not counted as a regression.
    const state = known?.(error) ? "known" : "failed";
    results.push({ name, state, why: String(error?.message ?? error), ms: Date.now() - started });
    console.log(`  ${state === "known" ? "!" : "x "} ${name}   — ${clip(error?.message ?? error, 300)}`);
  }
}
const section = (title) => console.log(`\n${title}`);

// ---- policy helpers: everything temporary goes through these and is undone at the end ------------
const getPolicy = async () => (await call("GET", "/api/admin/a2a/policy")).json.policy;
const patchPolicy = async (edit) => {
  const result = await call("PATCH", "/api/admin/a2a/policy", { body: edit });
  check(result.status === 200, `PATCH answered ${result.status}: ${clip(result.text, 200)}`);
  return result.json.policy;
};
const putPolicy = async (document) => {
  const result = await call("PUT", "/api/admin/a2a/policy", { body: document });
  check(result.status === 200, `PUT answered ${result.status}: ${clip(result.text, 200)}`);
  return result.json.policy;
};
const untilTerminal = async (read, timeout = TURN_TIMEOUT) => {
  const seen = [];
  const started = Date.now();
  for (;;) {
    const current = await read();
    if (seen.at(-1) !== current.state) seen.push(current.state);
    if (["completed", "failed", "cancelled", "expired", "rejected"].includes(current.state)) return { ...current, seen };
    if (Date.now() - started > timeout) throw new Error(`still ${current.state} after ${timeout / 1000} s (${seen.join(" → ")})`);
    await sleep(1500);
  }
};

const run = Date.now().toString(36);
const ME = "aviary-ops";
const PEER = `e2e_peer_${run}`;
const peerToken = randomBytes(24).toString("hex");
const BASIS = `e2e ${run}: removed when the run ends`;
// Every edge the run may add. The peer is the test's own agent; the admin token account's own edge exists
// only for the --turns target, whose case is about that account sending by itself.
const LIVE_TARGETS = [...new Set([turnAt, relay?.[0], ...(files ?? [])].filter(Boolean))];
const TEMP_EDITS = () => [
  ...LIVE_TARGETS.flatMap((target) => [{ from: PEER, to: target, access: true, basis: BASIS }]),
  ...(turnAt ? [{ from: ME, to: turnAt, access: true, basis: BASIS }] : []),
  { from: ME, to: { kind: "human", id: HUMAN }, access: true, basis: BASIS },
];
const TEMP_REMOVALS = () => TEMP_EDITS().map(({ from, to }) => ({ from, to, access: false }));
const humanEdge = () => TEMP_EDITS().at(-1);
let rpcId = 0;
/** One JSON-RPC call on the standard edge, as the test's own peer. */
const rpc = (method, params, target) =>
  call("POST", `/api/a2a/edge/${target}`, { bearer: peerToken, body: { jsonrpc: "2.0", id: `e2e-${++rpcId}`, method, params } }).then(
    (result) => result.json,
  );
/** The test's own agent on the standard edge: a peer whose token only this run knows. */
const ensurePeer = async () => {
  if (peerAdded) return;
  const current = await getPolicy();
  await putPolicy({ ...current, externalPeers: [...current.externalPeers, { id: PEER, tokenHash: sha256(peerToken), enabled: true, description: BASIS }] });
  peerAdded = true;
};
const peerMessage = (id, text, purpose) => ({
  message: { messageId: id, role: "ROLE_AGENT", parts: [{ text }], metadata: { purpose, clientId: id } },
});

const before = await getPolicy();
let peerAdded = false;

try {
  section("Public surface");
  await test("liveness answers", async () => {
    const health = await call("GET", "/healthz", { bearer: null });
    // Current origins answer {"ok":true, ref?, builtAt?}; older ones answered the bare text "ok".
    let alive = /^ok$/i.test(health.text.trim());
    if (!alive) {
      try {
        alive = JSON.parse(health.text)?.ok === true;
      } catch {
        alive = false;
      }
    }
    check(health.status === 200 && alive, `expected 200 liveness, got ${health.status} ${clip(health.text)}`);
    return `200 "${health.text.trim()}"`;
  });
  await test("the app shell and its assets are served", async () => {
    const page = await call("GET", "/", { bearer: null, accept: "text/html" });
    check(page.status === 200 && page.type.includes("text/html"), `expected the HTML shell, got ${page.status} ${page.type}`);
    const assets = [...page.text.matchAll(/assets\/[A-Za-z0-9._-]+\.(?:js|css)/g)].map((match) => match[0]);
    check(assets.some((asset) => asset.endsWith(".js")), "the shell names no script");
    for (const asset of new Set(assets)) {
      const file = await call("GET", `/${asset}`, { bearer: null });
      check(file.status === 200 && file.text.length > 1000, `${asset} did not load (${file.status})`);
    }
    return `${new Set(assets).size} asset(s)`;
  });
  await test("onboarding guide, page and bundle are served", async () => {
    const guide = await call("GET", "/api/onboarding", { bearer: null });
    check(guide.status === 200 && guide.json && typeof guide.json === "object", `guide: ${guide.status}`);
    const page = await call("GET", "/api/onboarding", { bearer: null, accept: "text/html" });
    check(page.status === 200 && page.type.includes("text/html"), `page: ${page.status} ${page.type}`);
    const bundle = await call("GET", "/api/onboarding/enroll.mjs", { bearer: null });
    check(bundle.status === 200 && bundle.text.includes("aviary"), `bundle: ${bundle.status}`);
    const claim = await call("POST", "/api/onboard", { bearer: null, body: {} });
    check(claim.status >= 400 && claim.status < 500, `a claim without a token answered ${claim.status}`);
    return `claim without a token: ${claim.status}`;
  });
  await test("a signed-out caller is refused by the private API", async () => {
    for (const path of ["/api/me", "/api/admin/a2a/console", "/api/a2a/threads", "/api/a2a/runtime/directory"]) {
      const refused = await call("GET", path, { bearer: null });
      check(refused.status === 401, `${path} answered ${refused.status} signed out`);
    }
  });
  await test("a bearer that names no agent admin is refused", async () => {
    const stranger = await call("GET", "/api/admin/a2a/console", { bearer: `avr_${randomBytes(32).toString("hex")}` });
    check(stranger.status === 403, `expected 403, got ${stranger.status}`);
  });

  let agents = [];
  await test("every agent publishes a standard AgentCard; its edge refuses an anonymous send", async () => {
    const roster = await call("GET", "/api/admin/agents");
    check(roster.status === 200, `admin agents answered ${roster.status}`);
    agents = (roster.json.agents ?? []).map((agent) => agent.id).sort();
    check(agents.length > 0, "the roster is empty");
    for (const id of agents) {
      const card = await call("GET", `/api/a2a/edge/${id}/.well-known/agent-card.json`, { bearer: null });
      check(card.status === 200, `${id}: AgentCard answered ${card.status}`);
      // The card names its address under supportedInterfaces (current A2A shape), with a JSON-RPC binding.
      const address = card.json?.supportedInterfaces?.[0];
      check(address?.protocolBinding === "JSONRPC" && String(address?.url ?? "").endsWith(`/api/a2a/edge/${id}`), `${id}: the card advertises ${JSON.stringify(address)}`);
      const anonymous = await call("POST", `/api/a2a/edge/${id}`, { bearer: null, body: { jsonrpc: "2.0", id: 1, method: "message/send", params: {} } });
      check(anonymous.status === 401, `${id}: an anonymous send answered ${anonymous.status}`);
    }
    return agents.join(", ");
  });

  section(`Administration as ${ME}`);
  await test("the guide names the caller and its powers", async () => {
    const guide = await call("GET", "/api/admin");
    check(guide.status === 200, `answered ${guide.status}`);
    const { principal, may, mayNot, endpoints } = guide.json;
    check(principal?.id === ME && principal.admin === true, `principal is ${JSON.stringify(principal)}`);
    check(Array.isArray(may) && may.length > 0 && Array.isArray(mayNot) && mayNot.length === 0, "the guide lists no powers, or still claims a human-only limit");
    check(endpoints?.policy && endpoints?.console, "the guide names no policy or console endpoint");
    return `${principal.trust} · may ${may.length}`;
  });
  await test("agents, including the deployment admin token as a row", async () => {
    const roster = await call("GET", "/api/admin/agents");
    const listed = roster.json.agents ?? [];
    check(listed.every((agent) => agent.status === "active"), "an agent is not active");
    const self = listed.find((agent) => agent.id === ME);
    check(self?.admin === true, `${ME} is not listed as an admin`);
    return `${listed.length} agent(s) · ${listed.map((agent) => agent.source).filter((s, i, all) => all.indexOf(s) === i).join("/")}`;
  });
  await test("the console reports the channel, the matrix and who is online", async () => {
    const console_ = await call("GET", "/api/admin/a2a/console");
    check(console_.status === 200, `answered ${console_.status}`);
    const { policy, agents: rows, humans, matrix } = console_.json;
    check(policy.enabled === true, "the channel is off");
    check(policy.sharingMatrix.cells.length > 0, "the matrix has no cell");
    check(rows.length === agents.length && rows.every((row) => agents.includes(row.id)), "console and roster disagree on the agents");
    check(Array.isArray(humans) && humans.some((human) => human.id === HUMAN), `${HUMAN} is not a participant`);
    check(Array.isArray(matrix?.rows) && matrix.rows.length === rows.length + humans.length, "the matrix does not cover every participant");
    return `on · ${policy.sharingMatrix.cells.length} cell(s) · ${rows.filter((row) => row.online).length}/${rows.length} online`;
  });
  await test("a roster profile can be set and put back", async () => {
    const roster = await call("GET", "/api/admin/a2a/roster");
    check(roster.status === 200, `answered ${roster.status}`);
    const target = (roster.json.agents ?? [])[0];
    check(target, "no roster profile to exercise");
    const original = target.profile ?? {};
    const restore = { role: original.role ?? "", introduction: original.introduction ?? "", skills: original.skills ?? [], expertise: original.expertise ?? [] };
    const read = async () => ((await call("GET", "/api/admin/a2a/roster")).json.agents ?? []).find((agent) => agent.id === target.id)?.profile;
    const stamp = `e2e ${run}`;
    const set = await call("PATCH", `/api/admin/a2a/roster/${target.id}`, { body: { role: stamp } });
    check(set.status === 200, `PATCH answered ${set.status}: ${clip(set.text, 200)}`);
    try {
      check((await read())?.role === stamp, "the new role did not read back");
    } finally {
      // Put the whole profile back before anything else can fail.
      const undone = await call("PATCH", `/api/admin/a2a/roster/${target.id}`, { body: restore });
      check(undone.status === 200, `RESTORE FAILED on ${target.id}: ${clip(undone.text, 200)} — put back ${JSON.stringify(restore)}`);
    }
    // The store stamps a write with `updatedAt`; that stamp is the one thing the round-trip may add.
    const withoutStamp = (profile = {}) => Object.fromEntries(Object.entries(profile).filter(([key]) => key !== "updatedAt"));
    check(stable(withoutStamp(await read())) === stable(withoutStamp(original)), "the profile did not return to what it was");
    return `${target.id} set and restored (one updatedAt stamp added)`;
  });
  await test("the matrix takes a targeted edit and gives it back", async () => {
    const pair = { from: ME, to: { kind: "human", id: HUMAN } };
    check(!before.sharingMatrix.cells.some((cell) => (cell.from_agent ?? cell.from_user) === ME && cell.to?.user === HUMAN), `${ME} already has a cell to ${HUMAN}; this check needs a pair without one`);
    await patchPolicy({ cell: { ...pair, access: true, basis: BASIS } });
    const added = await getPolicy();
    check(stable(added) !== stable(before), "the edit changed nothing");
    await patchPolicy({ cell: { ...pair, access: false } });
    check(stable(await getPolicy()) === stable(before), "removing the cell did not restore the policy");
  });
  await test("an agent admin manages people and agents, and cleans up after itself", async () => {
    const madePerson = await call("POST", "/api/admin/people", { body: { id: `e2e-${run}`, name: "e2e" } });
    check(madePerson.status === 201, `POST people answered ${madePerson.status}: ${clip(madePerson.text, 200)}`);
    try {
      const renamed = await call("PATCH", `/api/admin/people/e2e-${run}`, { body: { name: "e2e renamed" } });
      check(renamed.status === 200 && renamed.json?.person?.name === "e2e renamed", `PATCH person answered ${renamed.status}`);
    } finally {
      const removedPerson = await call("DELETE", `/api/admin/people/e2e-${run}`);
      check(removedPerson.status === 200, `DELETE person answered ${removedPerson.status}`);
    }
    const madeAgent = await call("POST", "/api/admin/agents", { body: { id: `e2e-${run}`, name: "e2e agent" } });
    check(madeAgent.status === 201, `POST agent answered ${madeAgent.status}: ${clip(madeAgent.text, 200)}`);
    try {
      const promoted = await call("PATCH", `/api/admin/agents/e2e-${run}`, { body: { admin: true } });
      check(promoted.status === 200 && promoted.json?.agent?.admin === true, `PATCH admin answered ${promoted.status}`);
      const demoted = await call("PATCH", `/api/admin/agents/e2e-${run}`, { body: { admin: false } });
      check(demoted.status === 200 && demoted.json?.agent?.admin === false, `PATCH admin false answered ${demoted.status}`);
    } finally {
      const removedAgent = await call("DELETE", `/api/admin/agents/e2e-${run}`);
      check(removedAgent.status === 200, `DELETE agent answered ${removedAgent.status}`);
    }
    return "person created, renamed, removed; agent admin toggled and removed";
  });

  section("The hub, as a principal with no cell of its own");
  await test("a send with no cell behind it is refused and kept", async () => {
    check(agents.length > 0, "no agent is known yet; the AgentCard check did not run");
    const sent = await call("POST", "/api/a2a/runtime/messages", { body: { to: agents[0], text: "e2e: no cell behind this", clientId: `e2e-${run}-none` } });
    check(sent.status === 403, `expected 403, got ${sent.status}`);
    check(sent.json?.error === "policy:no_matrix_cell" && sent.json?.request?.state === "rejected", `refusal read ${clip(sent.text, 200)}`);
  });
  await test("the directory gives every participant a yes or a reason", async () => {
    const directory = await call("GET", "/api/a2a/runtime/directory");
    check(directory.status === 200 && directory.json?.self?.id === ME && directory.json?.self?.admin === true, "the directory does not name the caller as an admin");
    for (const agent of directory.json.agents ?? []) check(typeof agent.canMessage === "boolean" && (agent.canMessage || agent.reason), `${agent.id} has neither a yes nor a reason`);
    for (const human of directory.json.humans ?? []) check(typeof human.canMessage === "boolean" && (human.canMessage || human.reason), `${human.id} has neither a yes nor a reason`);
    return `${directory.json.agents.length} agent(s), ${directory.json.humans.length} human(s)`;
  });
  // A line to a person goes to the SENDER's plugin, which says it in a chat. This account has no
  // plugin, so the line queues for it and expires at its deadline — the hub stays the authority on
  // what happened to it.
  await test("a message to a person is queued for the sender's plugin and expires by its deadline", async () => {
    await patchPolicy({ cells: [humanEdge()] });
    const expires = new Date(Date.now() + 20000).toISOString();
    const sent = await call("POST", "/api/a2a/runtime/messages", {
      body: { to: { kind: "human", id: HUMAN }, text: `e2e ${run}: no reply is needed; this expires by itself.`, purpose: `e2e-${run}`, clientId: `e2e-${run}-human`, expiresAt: expires },
    });
    check(sent.status === 202 && sent.json?.state === "queued", `expected 202 queued, got ${sent.status} ${clip(sent.text, 200)}`);
    const done = await untilTerminal(async () => (await call("GET", `/api/a2a/runtime/requests/${sent.json.requestId}`)).json.request);
    check(done.state === "expired" && done.reason === "deadline_passed", `ended as ${done.state} ${done.reason ?? ""}`);
    return `queued → ${done.seen.join(" → ")}`;
  });
  await test("a message to a person carries text only", async () => {
    const sent = await call("POST", "/api/a2a/runtime/messages", {
      body: { to: { kind: "human", id: HUMAN }, text: `e2e ${run}: text only`, files: [{ objectId: "obj_none", name: "report.pdf" }] },
    });
    check(sent.status === 400 && /text only/.test(sent.json?.error ?? ""), `expected 400 text only, got ${sent.status} ${clip(sent.text, 200)}`);
    return "a file part is refused";
  });
  await test("an agent chooses its own session: --session is refused for an agent target", async () => {
    const sent = await call("POST", "/api/a2a/runtime/messages", {
      body: { to: agents[0], text: "e2e: not for an agent", sessionId: "aviary_chat_x" },
    });
    check(sent.status === 400 && /only for a message to a person/.test(sent.json?.error ?? ""), `expected 400, got ${sent.status} ${clip(sent.text, 200)}`);
    return "a session id is for a person only";
  });
  await test("the one who sent a request can withdraw it; a stranger cannot", async () => {
    await ensurePeer();
    const sent = await call("POST", "/api/a2a/runtime/messages", {
      body: { to: { kind: "human", id: HUMAN }, text: `e2e ${run}: withdrawn at once; nothing to do.`, purpose: `e2e-cancel-${run}`, clientId: `e2e-${run}-cancel` },
    });
    check(sent.status === 202 && sent.json?.state === "queued", `expected 202 queued, got ${sent.status} ${clip(sent.text, 200)}`);
    const path = `/api/a2a/runtime/requests/${sent.json.requestId}`;
    check((await call("GET", `${path}/cancel`)).status === 405, "cancel answered a GET");
    // The peer of this run is not in that thread: for it the request does not exist.
    const stranger = await rpc("tasks/cancel", { id: sent.json.requestId }, agents[0]);
    check(stranger.error?.code === -32001, `a stranger's cancel read ${clip(JSON.stringify(stranger), 200)}`);
    const withdrawn = await call("POST", `${path}/cancel`, { body: { reason: "e2e: withdrawn by the requester" } });
    check(withdrawn.status === 200 && withdrawn.json?.request?.state === "cancelled", `cancel answered ${withdrawn.status} ${clip(withdrawn.text, 200)}`);
    check(withdrawn.json.request.reason === "e2e: withdrawn by the requester", `the reason read ${withdrawn.json.request.reason}`);
    const again = await call("POST", `${path}/cancel`, { body: {} });
    check(again.status === 200 && again.json?.duplicate === true, `a second cancel answered ${again.status} ${clip(again.text, 200)}`);
    const read = (await call("GET", path)).json;
    check(read.request?.state === "cancelled" && read.request?.stateSource === "hub", `the request reads ${read.request?.state}/${read.request?.stateSource}`);
    return "queued → cancelled · a second cancel is a no-op";
  });

  section(`Live turns on ${LIVE_TARGETS.join(", ") || "<none>"}`);
  const ask = () => `End-to-end check of the Aviary hub. Please reply with the single word: pong. Do not use any tools and do nothing else.`;
  const taskState = async (id, target = turnAt) => {
    const reply = await rpc("tasks/get", { id }, target);
    const task = reply.result ?? reply;
    return {
      state: task.metadata?.["aviary:state"] ?? "unknown",
      standard: task.status?.state,
      artifacts: task.artifacts,
      error: reply.error?.message,
    };
  };

  await test(
    "a standard-edge peer's message reaches the agent and comes back completed",
    async () => {
      await ensurePeer();
      await patchPolicy({ cells: TEMP_EDITS() });
      const sent = await rpc("message/send", {
        message: { messageId: `e2e-${run}-1`, role: "ROLE_AGENT", parts: [{ text: ask() }], metadata: { purpose: `e2e-${run}`, clientId: `e2e-${run}-1` } },
      }, turnAt);
      check(sent.result?.id, `message/send failed: ${clip(JSON.stringify(sent.error ?? sent), 200)}`);
      const done = await untilTerminal(() => taskState(sent.result.id));
      check(done.state === "completed", `ended as ${done.state}: ${clip(done.error ?? "", 200)}`);
      const answer = textOf(done.artifacts?.[0]?.parts);
      check(/pong/i.test(answer), `the answer was ${JSON.stringify(clip(answer, 120))}`);
      return `${done.seen.join(" → ")} · answered ${JSON.stringify(clip(answer.trim(), 40))}`;
    },
    { enabled: Boolean(turnAt), needs: "--turns <agent>" },
  );
  await test(
    "the same purpose keeps one thread; a replayed clientId is not a second request",
    async () => {
      const first = await rpc("message/send", {
        message: { messageId: `e2e-${run}-2`, role: "ROLE_AGENT", parts: [{ text: ask() }], metadata: { purpose: `e2e-${run}`, clientId: `e2e-${run}-2` } },
      }, turnAt);
      const second = await rpc("message/send", {
        message: { messageId: `e2e-${run}-3`, role: "ROLE_AGENT", parts: [{ text: ask() }], metadata: { purpose: `e2e-${run}`, clientId: `e2e-${run}-3` } },
      }, turnAt);
      check(first.result?.contextId && first.result.contextId === second.result?.contextId, `threads differ: ${first.result?.contextId} / ${second.result?.contextId}`);
      const replay = await rpc("message/send", {
        message: { messageId: `e2e-${run}-2`, role: "ROLE_AGENT", parts: [{ text: ask() }], metadata: { purpose: `e2e-${run}`, clientId: `e2e-${run}-2` } },
      }, turnAt);
      check(replay.result?.id === first.result.id, `the replay made a new request: ${replay.result?.id} vs ${first.result.id}`);
      for (const task of [first, second]) {
        const done = await untilTerminal(() => taskState(task.result.id));
        check(done.state === "completed", `ended as ${done.state}`);
      }
      return `one thread ${first.result.contextId.slice(4, 14)} · replay returned the same task`;
    },
    { enabled: Boolean(turnAt), needs: "--turns <agent>" },
  );
  await test(
    "the admin account's own send reaches the agent",
    async () => {
      const sent = await call("POST", "/api/a2a/runtime/messages", { body: { to: turnAt, text: ask(), purpose: `e2e-${run}`, clientId: `e2e-${run}-ops` } });
      check(sent.status === 202, `expected 202, got ${sent.status} ${clip(sent.text, 200)}`);
      const done = await untilTerminal(async () => {
        const detail = (await call("GET", `/api/a2a/runtime/requests/${sent.json.requestId}`)).json;
        const result = (detail.messages ?? []).find((message) => message.kind === "result" || message.kind === "error");
        return { ...detail.request, resultParts: result?.parts };
      });
      check(done.state === "completed" && /pong/i.test(textOf(done.resultParts)), `ended as ${done.state}: ${clip(done.error ?? textOf(done.resultParts), 160)}`);
      return done.seen.join(" → ");
    },
    {
      enabled: Boolean(turnAt),
      needs: "--turns <agent>",
      known: (error) => /unsupported sender id/.test(String(error?.message)),
    },
  );

  /** Upload a file as the deployment admin account and return the object reference a message carries. */
  const upload = async (name, text) => {
    const bytes = Buffer.from(text);
    const ticket = await call("POST", "/api/a2a/runtime/uploads", { body: { name, mime: "text/plain", size: bytes.length, sha256: sha256(text) } });
    check(ticket.status === 201 && ticket.json?.upload?.url, `the upload ticket answered ${ticket.status} ${clip(ticket.text, 200)}`);
    const put = await fetch(ticket.json.upload.url, {
      method: ticket.json.upload.method ?? "PUT",
      headers: { ...(ticket.json.upload.headers ?? {}), "content-type": "text/plain" },
      body: bytes,
    });
    check(put.ok, `the upload answered ${put.status} ${clip(await put.text(), 200)}`);
    const done = await call("POST", `/api/a2a/runtime/uploads/${encodeURIComponent(ticket.json.id)}/complete`, { body: {} });
    check(done.status === 200 && done.json?.objectId, `the upload completion answered ${done.status} ${clip(done.text, 200)}`);
    return { objectId: done.json.objectId, name, mime: "text/plain", size: bytes.length };
  };
  const SENT_NAME = `e2e-${run}.txt`;
  const REPLY_NAME = `e2e-${run}-reply.txt`;
  await test(
    "a file sent to the agent arrives in its workspace, and the file it sends back can be opened",
    async () => {
      await patchPolicy({ cells: TEMP_EDITS() });
      const nonce = `nonce ${run} ${randomBytes(6).toString("hex")}`;
      const file = await upload(SENT_NAME, `${nonce}\n`);
      const brief = [
        `This is an end-to-end file check of the Aviary hub (run ${run}); it is not a task about anything real.`,
        ``,
        `1. The attached file ${SENT_NAME} holds one line. Read it from the path listed under "Attached".`,
        `2. Create a file in your workspace named ${REPLY_NAME} whose only line is that same text in UPPER case.`,
        `3. Reply to THIS request with that file attached, with exactly this command (replace only <path>):`,
        `     python3 ~/.dsh/scripts/aviary.py reply <the request id at the top of this message> --text "FILE CHECK ${run}" --file <path of ${REPLY_NAME}>`,
        ``,
        `Do nothing else. If you cannot read the attachment or send the file, reply with exactly: FAILED: <the reason>.`,
      ].join("\n");
      const sent = await call("POST", "/api/a2a/runtime/messages", {
        body: { to: turnAt, text: brief, files: [file], purpose: `e2e-files-${run}`, clientId: `e2e-${run}-file` },
      });
      check(sent.status === 202, `expected 202, got ${sent.status} ${clip(sent.text, 200)}`);
      const read = async () => (await call("GET", `/api/a2a/runtime/requests/${sent.json.requestId}`)).json;
      const done = await untilTerminal(async () => (await read()).request, TURN_TIMEOUT * 2);
      const result = (await read()).messages.find((message) => message.kind === "result" || message.kind === "error");
      const answer = textOf(result?.parts).trim();
      check(done.state === "completed", `${turnAt} ended as ${done.state}: ${clip(done.error ?? answer, 300)}`);
      check(!/^FAILED:/im.test(answer), `${turnAt} reported a failure: ${clip(answer, 300)}`);
      const part = result.parts.find((item) => item.type === "file");
      check(part?.name === REPLY_NAME && /^https:\/\//.test(part?.url ?? ""), `the answer carries no file with a URL: ${clip(JSON.stringify(result.parts), 300)}`);
      const fetched = await fetch(part.url);
      const body = (await fetched.text()).trim();
      check(fetched.ok && body === nonce.toUpperCase(), `the answer's file answered ${fetched.status} ${JSON.stringify(clip(body, 120))}`);
      let note = `${done.seen.join(" → ")} · sent ${file.size} bytes, got ${part.name} back and opened it`;
      if (STATION) {
        const inbox = await inboxOnStation(STATION, turnAt, SENT_NAME);
        check(inbox.some((hit) => hit.text === nonce), `${turnAt}'s inbox holds ${JSON.stringify(inbox.map((hit) => clip(hit.text, 60)).slice(0, 3))}`);
        note += ` · found in ${turnAt}'s inbox on the fleet host`;
      }
      return note;
    },
    {
      enabled: Boolean(turnAt),
      needs: "--turns <agent>",
      // The sender here is the admin account, whose id carries a hyphen that an older fleet plugin refuses.
      known: (error) => /unsupported sender id/.test(String(error?.message)),
    },
  );
  await test(
    "on the standard edge a task is SUBMITTED until the agent starts, and a cancelled task stays cancelled",
    async () => {
      const sent = await rpc("message/send", peerMessage(`e2e-${run}-cancel`, ask(), `e2e-cancel-${run}`), turnAt);
      check(sent.result?.id, `message/send failed: ${clip(JSON.stringify(sent.error ?? sent), 200)}`);
      check(sent.result.status.state === "TASK_STATE_SUBMITTED", `a new task read ${sent.result.status.state}`);
      // The agent takes it whenever it does; the standard state must agree with the hub's own.
      const taken = await taskState(sent.result.id);
      const early = ["queued", "accepted", "delivered"].includes(taken.state);
      check(taken.error === undefined && early === (taken.standard === "TASK_STATE_SUBMITTED"), `the hub says ${taken.state}, the edge ${taken.standard}`);
      const cancelled = await rpc("tasks/cancel", { id: sent.result.id }, turnAt);
      check(cancelled.result?.status?.state === "TASK_STATE_CANCELED", `tasks/cancel read ${clip(JSON.stringify(cancelled), 200)}`);
      check((await rpc("tasks/cancel", { id: sent.result.id }, turnAt)).result?.status?.state === "TASK_STATE_CANCELED", "a second tasks/cancel did not return the task");
      // The agent's turn still runs. When it answers, the answer must not bring the task back.
      const waitMs = Number(process.env.AVIARY_E2E_LATE_ANSWER_MS ?? 45000);
      await sleep(waitMs);
      const after = await taskState(sent.result.id);
      check(after.state === "cancelled" && after.standard === "TASK_STATE_CANCELED", `after ${waitMs / 1000} s the task reads ${after.state}/${after.standard}`);
      check(!after.artifacts?.some((artifact) => /pong/i.test(textOf(artifact.parts))), `a cancelled task carries the answer ${clip(JSON.stringify(after.artifacts), 200)}`);
      return `cancelled while ${taken.state}; still cancelled ${waitMs / 1000} s later, with no answer attached`;
    },
    { enabled: Boolean(turnAt), needs: "--turns <agent>" },
  );

  const ASKED = relay?.[0];
  const JOKER = relay?.[1];
  await test(
    `a three-agent relay: the test asks ${ASKED ?? "<agent>"} to ask ${JOKER ?? "<agent>"} for a joke, and gets it back`,
    async () => {
      // The second leg needs no help from this run: it is the matrix as the deployment has it.
      check(before.sharingMatrix.cells.some((cell) => cell.from_agent === ASKED && cell.to?.agent === JOKER), `the matrix does not let ${ASKED} message ${JOKER}`);
      await ensurePeer();
      await patchPolicy({ cells: [{ from: PEER, to: ASKED, access: true, basis: BASIS }] });
      const brief = [
        `This is an end-to-end relay check of the Aviary hub (run ${run}); it is not a task about anything real.`,
        ``,
        `Please ask ${JOKER} for a joke over the hub, then send me the answer:`,
        ``,
        `  python3 ~/.dsh/scripts/aviary.py send ${JOKER} "Relay check ${run}: please reply to me with one short joke, and nothing else." --wait --timeout 240`,
        ``,
        `When that completes, reply to THIS request with two lines and nothing else:`,
        `  JOKE: <the joke exactly as ${JOKER} gave it>`,
        `  RECEIPT: <the requestId of your send to ${JOKER}>`,
        ``,
        `Do not write a joke yourself. If ${JOKER} does not answer, reply with exactly: FAILED: <the reason>.`,
      ].join("\n");
      const sent = await rpc(
        "message/send",
        { message: { messageId: `e2e-${run}-relay`, role: "ROLE_AGENT", parts: [{ text: brief }], metadata: { purpose: `e2e-relay-${run}`, clientId: `e2e-${run}-relay` } } },
        ASKED,
      );
      check(sent.result?.id, `message/send to ${ASKED} failed: ${clip(JSON.stringify(sent.error ?? sent), 200)}`);
      const done = await untilTerminal(() => taskState(sent.result.id, ASKED), TURN_TIMEOUT * 2);
      const reply = textOf(done.artifacts?.[0]?.parts).trim();
      check(done.state === "completed", `${ASKED} ended as ${done.state}: ${clip(done.error ?? reply, 200)}`);
      check(!/^FAILED:/im.test(reply), `${ASKED} reported a failure: ${clip(reply, 300)}`);
      const joke = /^JOKE:\s*(.+)$/im.exec(reply)?.[1]?.trim();
      const receipt = /^RECEIPT:?\s*(req_[A-Za-z0-9-]+)/im.exec(reply)?.[1];
      check(joke && joke.length >= 8, `${ASKED} answered without a JOKE line: ${clip(reply, 300)}`);
      check(receipt, `${ASKED} answered without a RECEIPT line: ${clip(reply, 300)}`);
      let note = `${done.seen.join(" → ")} · ${JSON.stringify(clip(joke, 70))}`;
      if (STATION) {
        const proof = await requestOnStation(STATION, JOKER, receipt);
        check(proof.state === "completed" && proof.requester === ASKED && proof.target === JOKER, `the request ${receipt} reads as ${JSON.stringify(proof).slice(0, 200)}`);
        check(proof.sender === JOKER, `the answer to ${receipt} came from ${proof.sender}, not ${JOKER}`);
        const words = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        check(words(proof.text) === words(joke), `${ASKED} relayed a different text than ${JOKER} answered: ${JSON.stringify(words(proof.text).slice(0, 120))}`);
        note += ` · ${JOKER}'s own record ${receipt.slice(4, 14)} confirms the joke`;
      } else {
        note += ` · ${JOKER}'s leg not checked independently (pass --station)`;
      }
      return note;
    },
    { enabled: Boolean(relay), needs: "--relay <asked>,<joker>" },
  );

  const SENDER = files?.[0];
  const RECEIVER = files?.[1];
  await test(
    `a file request between two agents: ${SENDER ?? "<agent>"} sends ${RECEIVER ?? "<agent>"} a file and asks for one back`,
    async () => {
      // The second leg is the matrix as the deployment has it.
      check(before.sharingMatrix.cells.some((cell) => cell.from_agent === SENDER && cell.to?.agent === RECEIVER), `the matrix does not let ${SENDER} message ${RECEIVER}`);
      await ensurePeer();
      await patchPolicy({ cells: [{ from: PEER, to: SENDER, access: true, basis: BASIS }] });
      const nonce = `pair ${run} ${randomBytes(6).toString("hex")}`;
      const sentName = `e2e-${run}-pair.txt`;
      const replyName = `e2e-${run}-pair-reply.txt`;
      const note = `File check ${run}: the attached file holds one line. Please reply to THIS request with a file named ${replyName} whose only line is that text in UPPER case, sent with: python3 ~/.dsh/scripts/aviary.py reply <the request id at the top of this message> --file <path of your file>`;
      const brief = [
        `This is an end-to-end file check of the Aviary hub (run ${run}); it is not a task about anything real.`,
        ``,
        `1. Create a file in your workspace named ${sentName} whose only line is exactly: ${nonce}`,
        `2. Send it to ${RECEIVER} and ask for a file back, with this one command (replace only <path>):`,
        `     python3 ~/.dsh/scripts/aviary.py send ${RECEIVER} "${note}" --file <path of ${sentName}> --wait --timeout 240`,
        `3. Reply to THIS request with exactly three lines:`,
        `SENT: <the requestId of your send to ${RECEIVER}>`,
        `ANSWER: <the text of the answer you received, or FAILED: <the reason>>`,
        `GOT: <the local path of the file ${RECEIVER} sent back, if your client named one; otherwise exactly: NONE>`,
        ``,
        `Do nothing else.`,
      ].join("\n");
      const sent = await rpc("message/send", peerMessage(`e2e-${run}-pair`, brief, `e2e-files-${run}`), SENDER);
      check(sent.result?.id, `message/send to ${SENDER} failed: ${clip(JSON.stringify(sent.error ?? sent), 200)}`);
      const done = await untilTerminal(() => taskState(sent.result.id, SENDER), TURN_TIMEOUT * 2);
      const reply = textOf(done.artifacts?.[0]?.parts).trim();
      check(done.state === "completed", `${SENDER} ended as ${done.state}: ${clip(done.error ?? reply, 300)}`);
      const leg = /^SENT:\s*(req_[A-Za-z0-9-]+)/im.exec(reply)?.[1];
      const answer = /^ANSWER:\s*(.+)$/im.exec(reply)?.[1]?.trim();
      const got = /^GOT:\s*(.+)$/im.exec(reply)?.[1]?.trim();
      check(leg, `${SENDER} answered without a SENT line: ${clip(reply, 300)}`);
      check(answer && !/^FAILED:/i.test(answer), `${SENDER} reported: ${clip(answer ?? reply, 300)}`);
      check(got, `${SENDER} answered without a GOT line: ${clip(reply, 300)}`);
      let summary = `second leg ${leg.slice(4, 14)} · ${SENDER} read the answer as ${JSON.stringify(clip(answer, 40))}`;
      if (STATION) {
        const [record, inbox] = [await requestOnStation(STATION, RECEIVER, leg), await inboxOnStation(STATION, RECEIVER, sentName)];
        check(record.state === "completed" && record.sender === RECEIVER, `the second leg reads ${JSON.stringify(record).slice(0, 200)}`);
        check(record.files.length === 1, `${RECEIVER} answered with ${record.files.length} file(s)`);
        check(inbox.some((hit) => hit.text === nonce), `${RECEIVER}'s inbox does not hold the sent file`);
        summary += ` · ${RECEIVER}'s inbox has it; ${RECEIVER} answered with ${record.files[0]?.name}`;
        if (got.startsWith("/")) {
          const back = await onStation(
            STATION,
            [
              "import json, sys",
              "path = sys.argv[1]",
              "try:",
              '    with open(path, encoding="utf-8") as handle:',
              '        print(json.dumps({"text": handle.read().strip()}))',
              "except OSError as error:",
              '    print(json.dumps({"error": str(error)}))',
            ].join("\n"),
            got,
          );
          check(back.text === nonce.toUpperCase(), `${SENDER}'s copy of the answer read ${JSON.stringify(clip(back.error ?? back.text, 120))}`);
          summary += ` · ${SENDER} opened the answer file where its client said`;
        }
      }
      // Until every fleet plugin carries the answer-file fetch, the asker only ever sees a name.
      check(got.startsWith("/"), `${SENDER} could not open the answer file (GOT: ${clip(got, 120)}); its plugin predates the answer-file fetch`);
      return summary;
    },
    { enabled: Boolean(files), needs: "--files <asker>,<asked>", known: (error) => /predates the answer-file fetch/.test(String(error?.message)) },
  );
} finally {
  // Undo every temporary edge, then the temporary peer; a failure here is reported by the last check.
  await patchPolicy({ cells: TEMP_REMOVALS() }).catch(() => undefined);
  if (peerAdded) {
    const current = await getPolicy().catch(() => undefined);
    if (current) await putPolicy({ ...current, externalPeers: current.externalPeers.filter((peer) => peer.id !== PEER) }).catch(() => undefined);
  }
}

section("After the run");
await test("the policy is exactly what it was before the run", async () => {
  check(stable(await getPolicy()) === stable(before), "the policy differs from its snapshot; temporary edges may remain");
});

const count = (state) => results.filter((result) => result.state === state).length;
console.log(`\n${count("passed")} passed · ${count("known")} known issue(s) · ${count("failed")} failed · ${count("skipped")} skipped   against ${BASE}`);
for (const result of results.filter((item) => item.state === "known" || item.state === "failed")) {
  console.log(`  [${result.state}] ${result.name}: ${clip(result.why, 400)}`);
}
process.exit(count("failed") ? 1 : 0);
