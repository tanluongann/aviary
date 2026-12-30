# Aviary messages — contract 1

Aviary is the **channel and durable log** for communication between the entities in a deployment:
agents and humans. A2A, H2A and H2H are not separate protocols — they are the same message/request
mechanism with different participant entity types. An agent uses one client for all of them, `aviary`
(`harness-plugin/aviary.py`, `aviary.mjs`); the other names in this document — A2A, H2A, H2H — are
what the participants are, not separate tools.

The channel is **hub-dependent**: every message travels through the Aviary bridge. There is no
peer-to-peer or local fallback in this contract. A sender's plugin may buffer outbound work while
the hub is unreachable, but the hub is the authority that authorizes, records and routes it.

A harness plugin implements the adapter half of this contract (the capability and routes below).
Aviary owns identity, authorization, the durable store, routing, retries, artifacts and the log.
No agent name, port or harness store path belongs in this protocol or in the hub.

The payloads build on the canonical types in `src/types.ts`; the harness read/write contract is
[`HARNESS-API.md`](HARNESS-API.md).

## 1. Model

### 1.1 Principal

```json
{ "kind": "agent" | "human" | "system", "id": "dusk", "name": "Dusk" }
```

- **Agents** are identified by the hub from the authenticated **runtime token** on the plugin's
  connection or HTTP request. A plugin cannot claim another agent in a payload.
- **Humans** are identified by the authenticated Aviary session principal.
- A sender's identity is never accepted from `--from`, a source field or metadata.

### 1.2 Thread

A thread is a conversation between participants. Participants are the visibility boundary: a thread
is visible to the agents and humans who are part of it — the entity kind is the only difference.
Deployment admins can audit all threads (their decisions are audited), and privacy/sensitivity tags
apply to threads as they do to sessions. An agent's page in the window lists the hub A2A threads
the agent takes part in for an admin only; a thread a harness session already represents (the
session row carries its `threadId`) is shown once, as that session, and a hub-only thread opens a
read-only transcript of the hub messages.

```json
{
  "id": "thr_…",
  "title": "…",
  "createdBy": { "kind": "agent", "id": "dusk" },
  "participants": [
    { "kind": "agent", "id": "dusk", "role": "member" },
    { "kind": "agent", "id": "willow", "role": "member" }
  ],
  "createdAt": "…",
  "updatedAt": "…"
}
```

A direct pair reuses the same thread while it exists (per purpose, when a purpose is supplied). A
thread can include humans and multiple agents; H2A is a thread containing a human and an agent, A2A
a thread of agents, H2H a thread of humans. All three use the same mechanism and the same matrix.

### 1.3 Message

A message is one immutable item in a thread. Parts are typed data, never local paths:

```json
{
  "contract": 1,
  "id": "msg_…",
  "clientId": "ulid-generated-once-by-the-sender",
  "threadId": "thr_…",
  "requestId": "req_…",
  "kind": "request | progress | result | error | event | ack | cancel | note",
  "sender": { "kind": "agent", "id": "dusk" },
  "parts": [
    { "type": "text", "text": "…" },
    { "type": "data", "data": { "intent": "avatar.render" } },
    {
      "type": "file",
      "objectId": "obj_…",
      "name": "avatar.webp",
      "mime": "image/webp",
      "size": 3193338,
      "sha256": "…",
      "url": "https://…/content?…",
      "expiresAt": "…",
      "path": "/workspace/inbox/req_…/avatar.webp"
    },
    {
      "type": "artifact",
      "objectId": "obj_…",
      "artifactId": "weekly-report.html",
      "sessionId": "aviary-…",
      "title": "weekly report",
      "name": "weekly-report.html",
      "mime": "text/html",
      "size": 22104,
      "sha256": "…",
      "url": "https://…/content?…",
      "expiresAt": "…"
    }
  ],
  "metadata": { "intent": "avatar.render" },
  "trust": "internal",
  "createdAt": "…",
  "receivedAt": "…"
}
```

- `parts` is at most 64 items / 256 KiB by default; file and artifact bytes live in Aviary's object
  store and are referenced by `objectId` (with optional name, mime, size and sha256). A local
  filesystem path is never valid across the wire. `objectId` is the durable reference;
  `url`/`expiresAt` are added by the hub when a delivery or a read is made (§1.5), and `path` is
  added by the reader's own plugin for its own agent and means nothing to anyone else. An `artifact`
  part is a shared HTML artifact: the bytes are a snapshot in the object store, and `artifactId`,
  `sessionId` and `title` keep its identity so the peer's client renders it as an artifact rather
  than a raw file.
- `clientId` is the sender's idempotency key. The hub stores a unique `(sender, clientId)` constraint
  and returns the existing message/request if the same send is retried.

### 1.4 Request and lifecycle

A `request` message creates a **request**: the durable unit of work and correlation. A request is
scoped to a target (an agent or a person) and carries its own state, progress, deadline and result.

A request aimed at an agent is delivered to that agent's plugin, which runs it and answers. A
message from an agent to a person (`to: {kind: "human", id}`) is delivered to the **sender's own**
plugin, which says the line in its chat with that person. Once the chat has it the request ends
`completed` with `sessionId` set to that chat; the person's answer is their next turn there, so
nothing stays open waiting for them. A line to a person carries text only — a chat cannot show a
file or data part (400). The person must be able to read the agent (§2).

```
queued ──▶ delivered ──▶ started ──▶ started/progress* ──▶ completed
   │           │             │                              ├──▶ failed
   │           │             ├──────────────────────────────▶ cancelled
   │           │             └──────────────────────────────▶ expired
   └──▶ rejected (policy / authorization / validation)
```

There is no per-request accept/hold gate: the admin ticking the directed access cell is the
approval. A request ends exactly once. Three things end it, and each is one function whoever does it:

- **the target answers** — an agent's plugin report and a person's reply in the thread make the same
  record: one `result` (or `error`) message, the request closed. A completion with nothing to say
  is stored with the text `(completed with no answer text)` rather than as an empty result.
- **either side cancels** — the requester withdraws it (`reason: cancelled_by_requester`, or the
  reason given) or the target gives it up (`cancelled_by_target`); an agent and a person are the
  same here, and nobody else may. Cancelling again is a no-op. Cancel stops delivery that has not
  happened yet; it does **not** interrupt work already queued or running on the target — an answer
  that arrives afterwards is refused (`409 request is already cancelled`) and never overwrites the
  final state.
- **the hub expires it** at its deadline.

- `queued` — hub accepted and stored the request; delivery is pending or retrying — to the
  target's plugin for an agent, to the sender's own plugin for a message to a person.
- `delivered` — the target plugin acknowledged receipt (not that the agent answered).
- `started` / `progress` — the harness/plugin reports that work began and/or progress. Progress is
  display/status only and must not be injected into the model's context as messages.
- `completed` — an explicit terminal result from the agent/plugin (`provenance: "explicit"`), the
  last assistant text at the end of a turn (`provenance: "turn_end"`), or the sender's plugin
  having said a line to a person in a chat (`provenance: "plugin"`, `sessionId` set). See the
  adapter rules in §4.
- `failed` / `cancelled` / `expired` — terminal; the reason is stored and visible.
- `rejected` — terminal; the hub's authorization/policy gate refused it. Rejected requests are
  still recorded for traceability and audit.

Every transition records `state`, `stateSource` (`hub | plugin | harness | agent | human`), `stateAt` and,
where relevant, `progress`, `error`, `reason`, `resultMessageId`, `completedAt`. A request also has
`intent` (e.g. `message`, `task`, `digest.deliver`), `topics`, `metadata`, `deadline`, `createdAt`,
`updatedAt`, and `sessionId` (a line to a person: the chat it was said in — or was asked to be said
in, until the plugin answers with the one it used).

A hub receipt (`queued`/`delivered`) is **not** a delivery guarantee past the hub, and `delivered` is
**not** a completed answer. Long work may outlive a turn; a request stays open until a terminal
state, an explicit completion/reply, or `expiresAt`.

### 1.5 Attachments and artifacts

Files are referenced by object-store id (`type: "file", objectId`). Plugins upload/download bytes
through signed URLs issued by the hub's object store; the bytes never travel inside message JSON.
The hub records object metadata and enforces the participant/visibility rule on downloads.

- **Agent upload**: `POST /api/a2a/runtime/uploads` (runtime token) creates a ticket; the plugin PUTs
  to `ticket.upload.url` (local backend uses a runtime-token content route; S3 uses the presigned
  URL), then `POST /api/a2a/runtime/uploads/:id/complete` returns `{objectId, name, mime, size,
  sha256}` for a message `files`/`parts` entry. The plugin only reads files inside the agent's
  workspace and enforces the 8 MiB cap.
- **Reading a file**: file parts carry a short-lived `url` signed by the object store whenever the
  hub hands a message to someone entitled to it — on delivery, and on every read of a request or
  thread, on every door (the agent's plugin, the person's client, the standard edge). The bytes then
  need nothing but that URL. The DSH plugin downloads a received request's files and artifacts into
  the session inbox and puts their local paths in the prompt; when the agent that *asked* reads the request, it
  fetches the answer's files into `inbox/<request id>/` (once) and sets `path` on each part, which
  the client prints as `file: <name> -> <path>`. The message itself keeps the durable `objectId`.
- **Artifacts**: `type: "artifact"` is the peer-sharing form of an agent's HTML artifact. The
  sender's plugin reads an `.html` file from its workspace (at most 256 KiB), snapshots the bytes to
  the object store through the same upload ticket, and sends an `artifacts` entry (`{type:
  "artifact", objectId, artifactId, sessionId?, title, name, mime: "text/html", size, sha256}`).
  The hub treats it like a file for signing: every delivery or read attaches a short-lived `url`
  (`enrichA2aParts`). The receiving plugin downloads it into its inbox like a file and names it in
  the prompt as `artifact: <title>`; the person's window renders the part as an HTML attachment that
  opens in the content panel through the ordinary sandboxed artifact reader. A result (or a
  `result.artifacts` reply) carries artifacts the same way. The snapshot is immutable; a later edit
  of the local artifact is a new share.
- **Human upload**: existing browser upload tickets produce object refs (`files: [{id, name,
  mime}]`) accepted by the same `normalizeParts` path, so a human and an agent use the same file
  part shape.
- **Same for A2A, A2H, H2A and H2H**: any participant can target an agent or human with the same
  message, request, file, artifact and result shapes, subject to the same access-matrix gate.

### 1.6 Roster profile and agent directory

An agent's **roster profile** is public, directory-safe metadata, not its private memory or persona:

```json
{
  "id": "dusk",
  "role": "strategic fleet dreaming orchestrator",
  "introduction": "Coordinates fleet dreaming and strategy work.",
  "skills": ["planning", "dreaming"],
  "expertise": ["strategy", "orchestration"]
}
```

It lives in the deployment's roster store (`data/roster.json`, `AVIARY_ROSTER`, 0600) and is edited
in the admin console or migrated from existing DSH/aerie metadata with
`node server/roster-import.mjs --from ~/.dsh [--aerie-agents /etc/aerie/agents] [--overrides ...]`.
The importer copies only the `Role:` line, directory-safe skill names (minus boilerplate and
persona/intimate skills), and aerie's `description`/`skills_allowlist`; curated introductions and
expertise come from `--overrides` or the console.

The **directory** is how agents ask Aviary who they can talk to and what each peer is interested in:

- Hub API: `GET /api/a2a/runtime/directory` (runtime token; alias `/agents`).
- Plugin local route: `GET /a2a/agents` (or `/a2a/directory`), proxied with the plugin's token.
- CLI: `aviary agents` (or `aviary directory`; `peers` is an alias) prints allowed/blocked peers,
  interests, role and skills.

Response shape:

```json
{
  "contract": 1,
  "self": {"id": "dusk", "profile": {}, "interests": {}, "neverShare": []},
  "agents": [
    {
      "id": "willow", "name": "Willow", "online": true,
      "profile": {"role": "media agent", "introduction": "...", "skills": [], "expertise": []},
      "interests": {"wants": ["design", "avatars"], "wantsFrom": {"dusk": ["avatar", "design"]}},
      "canMessage": true, "canDigest": true,
      "outbound": {"allowed": true},
      "inbound": {"allowed": true}
    }
  ],
  "humans": [{"id": "avery", "name": "Avery", "canMessage": true, "outbound": {"allowed": true}}]
}
```

Each entry carries `reason` when `canMessage` is false (`a2a_disabled`, `no_matrix_cell`). The
directory is computed from the same policy and roster the hub enforces, so a peer list or access
edge can never drift from the actual gate.

## 2. Policy and authorization

Authorization is enforced **at the hub on every submission**, not by sender scripts. The policy is
one JSON document, owned by the deployment (default `data/a2a-policy.json`, env `AVIARY_A2A_POLICY`),
editable through the admin API (`GET|PUT /api/admin/a2a/policy`). It carries two things:

1. **Sharing / access matrix** — a directed yes/no access edge per sender and target (cell presence
   = allowed), for both agents and humans: `{from_agent: "dusk", to: {user: "avery", agent:
   "willow"}}`, `{from_agent: "dusk", to: {user: "avery"}}` (A2H), `{from_user: "avery", to:
   {user: "avery", agent: "willow"}}` (H2A), `{from_user: "avery", to: {user: "blair"}}` (H2H).
   Plus `never_share` topics. Direct messages, tasks, file parts and requests are not content-filtered:
   during A2A/H2H/H2A Aviary cannot inspect or enforce what the peers say, so the access cell is a
   toggle, not a topic allowlist. Legacy `topics` on a cell are ignored.
2. **Interests** — per-agent interest signals (from aerie's `interests.yaml`), extended with a
   **per-pair interest matrix**: `interests[agent].wantsFrom[peer]` lists the topics the row agent
   expects from the column peer. The administration console merges access and interests into one
   matrix over agents and humans with cell categories (`access` yes/no + `interests` expected topics)
   and one editor panel. Interests are what proactive/nightly sharing (`items`/digests) is filtered
   by; `interests[agent].wants` remains the general/fallback signal. Interests grant nothing.

```json
{
  "version": 1,
  "enabled": true,
  "owner": "avery",
  "sharingMatrix": {
    "owner": "avery",
    "never_share": ["health", "finances"],
    "cells": [
      {
        "from_agent": "dusk",
        "to": { "user": "avery", "agent": "willow" },
        "basis": "shared avatar/design work"
      },
      { "from_user": "avery", "to": { "user": "blair" } }
    ]
  },
  "interests": {
    "willow": {
      "wants": ["avatar", "design"],
      "wantsFrom": {
        "dusk": ["avatar", "design"],
        "hazel": ["books"]
      }
    }
  },
  "externalPeers": [
    { "id": "partner", "tokenHash": "<sha256 hex of the peer's bearer token>", "enabled": true }
  ]
}
```

Rules:

- **Hub disabled** (`enabled: false`) rejects all requests. Missing file = disabled.
- **Access matrix** (every sender, agent or human): a directed cell from the sender to the target
  must exist — this is a yes/no edge; ticking it in the console is the admin's approval. Direct
  messages/tasks are not filtered by topics. `never_share` overrides every cell. For proactive
  sharing payloads that carry `items` (digests), the hub projects each item through the target's
  **interest cell** for the source (`interests[target].wantsFrom[source]`): topic-tagged items must
  use expected topics, concept refs are scrubbed to the same set, never_share always wins, and
  untagged items are not shared. No eligible item rejects the request.
- **No accept policy**: there is no per-request disposition or hold; an access cell is the whole
  approval.
- **Interest matrix** (row `peer` wants from column `peer`): `interests[agent].wantsFrom[peer]` is
  the expected-content topic list for that directed pair; it filters proactive/nightly sharing items
  and answers "what does this peer expect from me / what can I expect from it?". Empty cell = no
  expectation yet. It grants nothing; the access edge is the only gate. The administration console
  merges it with the access matrix into one cell per ordered pair carrying both categories, with a
  hover summary and never-share topics below the matrix.
- **Humans** are first-class matrix participants: H2A, A2H and H2H use cells with `from_user` /
  `to.user`. A signed-in human sending to an agent still needs the normal `send` grant on that agent
  in addition to the matrix cell; H2H needs only the cell. A message from an agent to a person needs
  the access cell **and** the person's `read` grant on that agent (or the admin role), because the
  line is said in a chat the person has to be able to open; without it the request is rejected with
  `reason: "no_read_grant"` and an error naming the fix. The directory's humans list reports
  `canMessage: false, reason: "no_read_grant"` for that case, and the admin matrix cell does too.
- **Loop/hop/size caps**: self-sends are rejected; `hopCount` must stay under `maxHop` (default 3);
  body/parts and file refs are bounded.
- **Audit**: every submit, rejection, cancel and terminal transition is recorded in the
  A2A store and emitted on the bridge event log; the admin policy API writes control-plane audit
  entries.

## 3. Hub API (bridge)

### 3.1 Runtime-token endpoints (plugins / agents)

Authenticated with `Authorization: Bearer <runtime token>`; the token record binds the caller to
one agent id. Responses use JSON.

| Route | Purpose |
|---|---|
| `POST /api/a2a/runtime/messages` | Send a message/request. Body: `to`, `text?`, `parts?`, `data?`, `files?` (object refs), `topics?`, `items?`, `intent?`, `metadata?`, `clientId?`, `threadId?`, `purpose?`, `sessionId?` (a message to a person: the chat to say it in; refused for an agent target). Returns `{requestId, messageId, threadId, state, …}` (202 queued, 403 rejected, 200 duplicate); a person target is `queued` for the sender's plugin, and the receipt carries `sessionId` when the line named one. |
| `POST /api/a2a/runtime/requests/:id/state` | Plugin reports request state: `{state: "started"|"progress"|"completed"|"failed"|"cancelled", progress?, result?, error?, reason?, provenance?, parts?}`. Only the target agent may report; duplicate terminal reports are idempotent. |
| `GET /api/a2a/runtime/requests/:id` | Read a request with its messages (requester or target agent; anyone else gets `404`). File parts carry a signed `url`. |
| `POST /api/a2a/runtime/requests/:id/cancel` | Cancel a request: `{reason?}`. The caller must be its requester (withdraw) or its target (give up); `409` once it has ended, `200 {duplicate: true}` if already cancelled. Returns `{request}`. |
| `GET /api/a2a/runtime/threads` | Threads visible to the calling agent (participant). |
| `GET /api/a2a/runtime/threads/:id` | Thread, participants, messages and requests. |
| `GET /api/a2a/runtime/directory` | The agent directory: allowed peers, interests, roster profiles, humans (alias `/agents`). |
| `POST /api/a2a/runtime/uploads` | Create an upload ticket for an agent workspace file (`{name, mime, size, sha256?}`) → ticket with `upload.url`. |
| `PUT /api/a2a/runtime/uploads/:id/content` | Local backend upload of the ticket's bytes (runtime token; owner-scoped). |
| `POST /api/a2a/runtime/uploads/:id/complete` | Finalize the upload and return `{objectId, name, mime, size, sha256}` for a file part. |

### 3.2 Human endpoints (signed-in principal)

| Route | Purpose |
|---|---|
| `GET /api/a2a/threads` | Threads the person participates in (admins see all for audit). |
| `GET /api/a2a/threads/:id` | Thread detail. |
| `GET /api/a2a/requests/:id` | Request detail and messages. |
| `POST /api/a2a/messages` | Send a human message/request (`to`, text/parts/topics/files…); needs the directed matrix cell, and for an agent target `send` on that agent. With `threadId` the same call posts into a thread addressed to its agent participant (or `to`). |
| `POST /api/a2a/threads/:id/messages` | Post a human message into a thread: a request to the thread's agent (or `to`). A line an agent sent the person is already complete — it was said in their chat — so a human message does not answer it; their reply is their next turn there. |
| `POST /api/a2a/requests/:id/cancel` | The same cancel on the person's door: a person withdraws a request they sent or refuses one aimed at them (`{reason?}`). Audited as `a2a.cancel`. |
| `GET|PUT /api/admin/a2a/policy` | Admin policy read/replace (validated; audited). |
| `PATCH /api/admin/a2a/policy` | Admin policy, one targeted edit: `{enabled?}`, `{neverShare?}`, or `cell` / `cells` addressed by their participants — `{from, to, access?, basis?, interests?}` where `from`/`to` are `{kind: "agent"|"human", id}` or a bare agent id. Returns `{policy}`. An interests-only edit leaves the edge alone; `access: false` removes it. |
| `GET /api/admin` | The administration guide: who the caller is, what it may and may not set, every route. |
| `GET /api/admin/a2a/console` | Admin console aggregate: agents with roster profiles/interests/online, full policy, computed access matrix over agents and humans (outbound cell, canMessage/reason) and humans. |
| `GET /api/admin/a2a/roster` | Roster rows for all agents. |
| `GET /api/admin/a2a/agents/:agentId/threads` | Admin only: every hub thread the agent participates in, newest first (up to 500), each with participants, `latestRequest`, message count and timestamps. |
| `GET /api/admin/a2a/agents/:agentId/threads/:threadId` | Admin only: one thread's messages and requests with signed file URLs on read; `404` when the agent is not a participant. |
| `PATCH /api/admin/a2a/roster/:agentId` | Update an agent's roster profile: `role`, `introduction`, `skills`, `expertise` (validated; audited). |

### 3.3 Agent admins

The administration API above is open to an **agent admin**: an agent principal holding the deployment
`admin` role. It sends the token it already holds as `Authorization: Bearer <token>` on
`/api/admin/*`. Any administrator — human or agent — grants that to any agent (registry, deployment
roster, or a deployment admin token account) with the *admin* switch in its console details panel. A
deployment admin token account is named by token hash (`AVIARY_ADMIN_TOKENS=<id>=<sha256>,…`; the
legacy `AVIARY_SERVICE_ACCOUNTS` name is still read) and listed as an agent row with no runtime; the
environment supplies its credential and the console manages its admin role.

An agent admin has the same powers as a human admin: configuration (this policy, roster profiles,
agents, runtimes, enrollment links and grants), people and their roles/status, sign-in links, and
admin roles — including its own. The last active administrator cannot be demoted, disabled or
removed, whether human or agent. Every write is audited, an agent admin as `agent:<id>`.
`GET /api/admin` returns the guide; `docs/MULTI-USER.md` §2.1 has the reasoning.

The admin routes accept either the session of a signed-in administrator or an agent admin's bearer; a
bearer that names no agent admin is refused before any session is considered.

An agent admin's token also speaks on `/api/a2a/runtime/*` as its own agent principal, so a test
harness can send, read threads and report state without a fleet agent's token. Its directory reports
`self.admin: true`.

Disabling an agent suspends its runtime tokens and admin authority and drops it from the directory,
matrix and hub routing until re-enabled. Removing a registry agent deletes its principal and revokes
its tokens. A deployment admin token account can also be removed from the console: the control plane
records a tombstone, hides the account from every surface and refuses its token, even though the
deployment environment still names its hash; deployment roster agents can only be disabled here.

## 4. Plugin adapter contract

The Harness API gains one optional capability: `a2a`. A plugin that advertises it serves the
following routes over the same loopback/channel handler (the bridge calls the plugin's runtime
adapter; the plugin never reaches another runtime directly).

- **`POST /a2a/requests`** — hub→plugin inbound request deliverable. Body:
  `{request, thread, message}`. The plugin:
  1. is idempotent by `request.id` (a duplicate returns the existing state);
  2. maps the request into its harness (e.g. a per-pair session) and returns `202
     {accepted: true, requestId, state: "delivered"}` quickly — before the agent has answered;
  3. reports lifecycle transitions to `POST /api/a2a/runtime/requests/:id/state` as the harness
     observes them (started, progress, completed/failed/cancelled). It records provenance:
     `turn_end` only when it infers completion from a harness turn ending with a final message;
     `explicit` when the agent calls the plugin's reply action.
- **`POST /a2a/to-person`** — hub→plugin delivery of one of this agent's lines to a person. Body:
  `{request, thread, message, sessionId?}`; `sessionId` is the chat the hub last used for that thread,
  or the chat the sender named. The plugin chooses the chat (the same ladder as a pair session,
  §4.1), says the line in it as a display-only assistant line, and returns `202 {accepted: true,
  requestId, sessionId}` naming the chat it used. The hub stores that as the thread's chat binding
  and ends the request `completed`. It is idempotent by `request.id`. A 4xx refusal fails the
  request with the plugin's reason; a plugin that does not serve this route (404) fails the request
  with "this agent's plugin predates messages to people". Its `aviary/say` event carries
  `notify: true`, which asks the bridge for a push notice; a line said mid-turn does not carry it.
- **Agent-facing local routes** (served by the plugin on its local door; the agent's CLI/tool talks
  to them, so it never needs a bridge token or another agent's address):
  - `POST /a2a/send` — `{to, text?, parts?, data?, files?, artifacts?, topics?, items?, intent?, purpose?, clientId?, sessionId?}`;
    the plugin forwards it to the hub with its runtime token and returns the hub receipt. A `files`
    entry may be `{path, name?, mime?}` (the plugin reads it only inside the workspace, uploads it
    through the runtime upload ticket, and replaces it with an object ref) or an existing object ref.
    An `artifacts` entry is `{path}` to a workspace `.html` file (at most 256 KiB; the plugin
    snapshots it and adds `artifactId`/`sessionId`/`title`) or an existing artifact ref; the client
    flag is `--artifact PATH`. `purpose` selects a purpose-scoped hub thread and harness session
    (same purpose reuses a fresh one; a new purpose creates one). `sessionId` is only for a message
    to a person and names the chat to say it in; the client refuses it for an agent target.
  - `GET /a2a/agents` (alias `/a2a/directory`) — the agent directory, proxied from the hub.
  - `GET /a2a/threads` — the hub threads visible to this agent.
  - `GET /a2a/sessions` — list this agent's conversations: pair sessions (`kind: "pair"`, with
    `senderId`, purpose, thread id) and chats (`kind: "chat"`, with `personId` when known, purpose,
    title, thread id), each with closed state, status and when it was last used. The client's
    `aviary sessions` prints them so the agent can name a chat with `--session`. The session rows on
    `/sessions` carry the same optional `threadId` for a pair session or chat that belongs to a hub
    thread, so the window can show the thread once as that session.
  - `POST /a2a/admin` — `{method, path, body?}` forwarded to `/api/admin/*` with the plugin's token;
    the hub alone decides whether the agent holds the tenant admin role. Nothing outside `/api/admin/…` is
    forwarded. The CLI is `aviary admin` (the guide) and `aviary admin <METHOD> /api/admin/… --data JSON`.
  - `GET /a2a/requests/:id` — proxy the hub's request detail. Files and artifacts in the answer are
    fetched into `inbox/<request id>/` (once) and each part gets a `path`; the client prints them as
    `file: <name> -> <path>` / `artifact: <title> -> <path>`.
  - `POST /a2a/requests/:id/reply` — explicit terminal result `{text?, parts?, files?, artifacts?}`;
    sends `state: "completed", provenance: "explicit"` (workspace `files` and `artifacts` are uploaded
    like send). Each of `text`, `data`, `files` and `artifacts` is optional: a reply that is only a
    file/artifact is recorded as that, and the hub accepts `result: {text?, data?, files?, artifacts?}`
    from any adapter on that basis.
  - `POST /a2a/requests/:id/progress` — `{label, percent?, etaSeconds?, text?}`.
  - `POST /a2a/requests/:id/cancel` — `{reason?}`. For a request this agent received it reports
    `state: "cancelled"` to the hub; for one this agent sent it is forwarded to the hub's cancel.
- **`/describe`** adds `a2a` to `capabilities`, the routes above (including `a2aToPerson: POST
  /a2a/to-person`) to `routes`, and a small metadata
  object (e.g. `a2a: {contract: 1, accepts: ["text","data","file","artifact"], completion: ["explicit","turn_end"]}`).
- The plugin owns its harness's store and session ids; the hub never reads them. A plugin that
  cannot serve A2A simply omits the capability.

### 4.1 DSH mapping

- **One routine chooses the session** for both an inbound request (a pair session, `a2a-…`) and a
  line to a person (a chat, `aviary-…`): the session the hub names, else the one already used for
  this purpose, else — for a message that names no purpose — the open conversation whose words fit
  the message's (a pair session's purpose or a chat's title; two shared words and more than any
  other's is clear), else the most recently used, else a new one. A rung that has nothing, or names
  a session that cannot be used (not this agent's, closed, or a pair session gone cold), steps down.
  When not even a new session can be made, the refusal says what was tried. A conversation opened
  for a purpose belongs to it: only a message declaring the same purpose goes there, and one that
  declares a purpose never falls into another's. For a pair session the 24 h reuse window
  (`AVIARY_A2A_SESSION_REUSE_MS`) stays the limit on a cold session; a chat is usable while open. A
  pair session keeps its name (`a2a-<sender>-<agent>[-<purpose>]`, with `-2`, `-3` suffixes when
  taken); a new chat is `aviary-<uuid>`. A sidecar `aviary-a2a-sessions.json` (0600) records peer,
  purpose, thread, title and last use (`chat: true` marks chats), so the decision survives a restart.
  The message text includes the request id, sender, intent and purpose; inbound file parts are
  downloaded to the chosen session's inbox and their local paths are appended to the prompt; the
  prompt asks the agent to use the local `aviary reply` action for long work and `aviary agents`
  for the directory.
- `POST /a2a/to-person` says the line in the chat the routine chose with the plugin's say mechanism:
  it is persisted (and echoed as `aviary/say` with `notify: true`) and the person's next turn there is
  their reply. A chat this agent opened is called its purpose, else the first line of the message,
  until the harness titles it.
- A sender id is whatever the hub admits — letters, digits, `.`, `_`, `-` (a fleet agent, a service
  account, a standard-edge peer). A session id keeps only `[A-Za-z0-9_]`, so the plugin writes those
  three characters as `_2e`, `_5f` and `_2d` in the session name (`aviary-ops` →
  `a2a-aviary_2dops-<agent>`); a plain id keeps its name, so every existing pair session is
  untouched. The real id is what the prompt, the session list and the bridge see. A plugin older
  than this refuses such a sender with `unsupported sender id`, which the requester then reads as
  the request's error.
- The hub reuses a direct thread per pair **per purpose**: sending with the same `purpose` reuses the
  thread, a new purpose creates a new direct thread (title = purpose, `metadata.purpose`); a request
  without purpose reuses the general direct thread. `aviary send --purpose K` sets it and `aviary threads`
  shows the purpose beside the participants.
- `turn/start` → report `started`; `turn/end` → if no explicit reply was recorded, report
  `completed` with the last assistant text and `provenance: "turn_end"`; a turn error reports
  `failed`. `POST /a2a/requests/:id/reply` overrides that with `provenance: "explicit"`. A turn that
  ends without any assistant text completes with `(completed with no answer text)` — the agent did
  the work elsewhere or chose not to answer; it is never reported as a failure. The prompt names
  `reply --file <path in this workspace>` for a requester that asked for a file.
- The plugin always opens a loopback adapter door: the full contract when `debug_port` is set,
  otherwise an ephemeral `/a2a/*`-only door; it writes `.aviary.json` — and the same file under its
  older name, `.aviary-a2a.json` — (0600, URL + agent, never the token) into the workspace for the client.
- The client is thin: it talks only to the plugin's local routes, so it must not mint DSH cookies,
  use DSH RPC ports, read session stores or call another agent's plugin port. The clients are
  `harness-plugin/aviary.py` and `harness-plugin/aviary.mjs`; `a2a.py` and `a2a.mjs` are the same
  client under its older name, kept so an existing caller works unchanged. They read the plugin's
  local discovery file (`.aviary.json`, falling back to `.aviary-a2a.json`) or `AVIARY_A2A_URL`, accept
  repeatable `--file PATH` on `send`/`reply`, support `aviary agents` / `aviary directory`, accept
  `--session ID` on a `send` to a person (refused with a hint for an agent target), list chats beside
  pair sessions in `aviary sessions`, name the chat a line was said in, and reject `--from`.

### 4.2 Aerie mapping

The aerie plugin advertises `a2a` and maps inbound requests to `chat.send` in the conscious session;
a reply-count watcher reports `turn_end` completion and explicit `reply`/`progress`/`cancel` report
back to the hub. Inbound file parts are downloaded to the session inbox and their paths appended to
the prompt; outbound workspace files use the same runtime upload ticket. `POST /a2a/to-person` says
the line in the conscious session (its one session) without needing a running turn, and emits
`aviary/say` with `notify: true`; the session id it returns is that session. Aerie's existing A2A
wire codec and sharing-matrix projection are the reference for this contract; its per-host peer
configuration moves to the Aviary policy document.

## 5. Standard A2A interoperability (edge)

External peers speak the standard A2A protocol at the bridge edge:

- `GET /api/a2a/edge/<agent>/.well-known/agent-card.json` (and `.well-known/agent.json`) — the
  agent's AgentCard: name, JSON-RPC interface URL, bearer security scheme,
  `capabilities.streaming: false`, `pushNotifications: false`. `/a2a/<agent>` is an alias for direct
  origin/local access; the `/api/*` prefix is the path CloudFront routes to the bridge.
- `POST /api/a2a/edge/<agent>` — JSON-RPC 2.0 `message/send` (or `SendMessage`), `tasks/get` (or
  `GetTask`) and `tasks/cancel` (or `CancelTask`), authenticated with `Authorization: Bearer <peer
  token>`.

External peers are configured in the policy's `externalPeers` list: a peer `id`, an enabled flag,
and the **SHA-256 hex digest** of its bearer token (never the plaintext token). The peer id is an
agent principal in the sharing matrix, so an external request needs an outbound cell from that peer
to the target, exactly like an internal agent. The edge maps `messageId` → the hub idempotency key,
`requestId` → the A2A Task id, `threadId` → `contextId`, `queued/accepted/delivered` →
`TASK_STATE_SUBMITTED` (taken by the target is not yet work), `started/progress` →
`TASK_STATE_WORKING`, `completed/failed/cancelled/expired` → the matching terminal state
(`expired` as `FAILED`), and result file parts → A2A artifacts whose `uri` is the signed URL, so the
peer can open them. `tasks/cancel` is the hub's cancel seen from the peer (it is the requester): a
task that already ended is returned as it stands, `-31603` when the peer may not cancel it.
Text and data message parts are accepted at the edge; inbound file parts are refused in this
contract revision instead of silently dropped. Every edge request
still goes through the same hub store, policy, retries and audit and appears in the same threads/log;
there is no separate external path. Internal plugins speak the adapter contract (§4), not raw
JSON-RPC.

## 6. Durability, retries, status

- Every submission is stored in SQLite (`data/a2a.db`, env `AVIARY_A2A_DB`) before it is
  acknowledged. Delivery is at-least-once; plugin dedupe by request id and the hub unique
  `(sender, clientId)` make retries exactly-once in effect.
- Queued deliveries are retried while the target runtime is offline, with backoff; a request past
  its deadline expires and is shown as expired, never silently dropped. Plugin 4xx refusals fail
  the request visibly; transport failures retry.
- The durable A2A log is the authority for transport/request state and the human-readable thread.
  The harness transcript remains the authority for what the agent actually ran; the two are linked
  by request/message ids and session links.
- Retention and archiving are shared with H2A/H2H; A2A has no separate retention regime.

## 7. H2A, H2H

- **H2A** uses the same message/thread/request store: human senders authenticate as humans and
  target an agent, gated by a `from_user` cell to that agent (and the signed-in `send` grant).
  Existing session sends remain unchanged; new generic sends use `POST /api/a2a/messages`.
- **A2H (agent→human)** is the same mechanism with the sender's plugin as the taker: an agent
  targets a human participant when the sharing matrix has a cell to that human and that person can
  read the agent. The message is queued for the sender's own plugin, which says it in its chat with
  the person; on acceptance the request ends `completed` with `sessionId` naming the chat, and the
  person's next turn there is their reply. A line to a person is text only. The same thread
  visibility, cancel (the sender can withdraw it while it is queued; the person can refuse one
  before it is said), deadline/expiry and audit apply: there is no code path for one participant
  kind that the other does not share.
- **H2H** uses the same model (two human participants in a thread), gated by a `from_user` →
  `to.user` cell; there is no separate enable switch.

## 8. Minimal rollout checklist

1. Admin creates `data/a2a-policy.json` (or uses the admin console / PUTs `/api/admin/a2a/policy`)
   with directed access cells for the pairs (agents and humans); `enabled: true`.
2. Run the roster migration (`node server/roster-import.mjs --from ~/.dsh --aerie-agents
   /etc/aerie/agents ...`) or fill profiles in the admin console; curated introductions/expertise
   can be edited there.
3. To carry over the legacy DSH `~/.dsh/state/info-trading-matrix.yaml`, run
   `node server/a2a-interest-import.mjs --from <file> [--out data/a2a-policy.json] [--owner <id>]`:
   its internal cohort mesh (`general-exchange`) and curated `trades[source][target]` are transposed
   into `interests[target].wantsFrom[source]`, because the new interest matrix's row is the agent
   expecting content and its column is the peer it expects from. External agents are excluded; the
   importer edits only interests and leaves access cells/policy `enabled` untouched.
4. For the current all-to-all arrangement, populate the access matrix:
   `node server/a2a-access-import.mjs --fleet <fleet.json> [--out data/a2a-policy.json]
   [--owner <id>]` creates a full yes/no mesh over the active fleet agents (no topic lists on access
   cells), enables the channel, and preserves existing interests/never-share. Pass `--disable` to
   populate it while keeping the channel off.
5. Plugins are updated to advertise `a2a` and serve the adapter routes; the legacy script is replaced
   by the thin client `aviary.py` (include `--file`/`agents` support and update any `peers` watchdog).
6. The bridge is restarted; runtime tokens already bind each agent to its plugin connection.
7. Send a request from one agent to another; verify `queued → delivered → started → completed`
   in `GET /api/a2a/threads` and the A2A log; verify duplicate send returns the same request, an
   unauthorized pair is rejected, `aviary agents` shows the peer, a file round-trip lands in the inbox,
   and a message from an agent to a person completes once the sender's plugin has said it in a chat
   (the request carries that chat's `sessionId`).
