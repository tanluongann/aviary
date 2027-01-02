# Aviary — specification

Status: **draft for build** · Owner: Aviary maintainers · Last consolidated: 2026-12-03
Everything in §9 was decided in conversation on 2026-12-03 and is not open for re-litigation without
a dated entry there.

---

## 1. Purpose

A single web surface where a human can, for every agent in the fleet:

- see **which agents exist**, on which **runtime** (harness + host + instance), and whether they are
  reachable;
- open any **session** and read its turns, artifacts and approvals;
- send a turn into a session, streaming the reply;
- see a session's **state**: model (and its changes), context consumption, lease, pending approvals;
- see **rendered UI** a session produced (a dashboard, a chart, a generated interface) in a pane next
  to the conversation.

Out of scope: everything listed in §8. Feishu remains the notification channel; Aviary is where work
happens, not where alerts arrive.

---

## 2. Model

### 2.1 The tree

```
fleet
└── agent            identity: persona, memory, workspace        (harness-independent)
    └── runtime      { kind, host, instance, endpoint, capabilities }
        └── session  { id, primary, state, model, context, items[], artifacts[], approvals[] }
```

- **agent** — the durable identity. `agent_id` is stable for its lifetime: coral stayed coral when
  she moved from DSH to aerie; willow stayed willow across five model changes.
- **runtime** — where an agent is *executing*. A runtime is a tuple, not a host: two DSH instances live
  on the same node (`fennel` on `agent-host:9207`, `willow` on `:9205`). An agent may have zero
  runtimes (a mailbox-only identity) or more than one (the same persona on two harnesses).
- **session** — a unit of context owned by one runtime. Sessions are the only thing a human talks to.

### 2.2 Session attributes

| field | type | notes |
|---|---|---|
| `id` | string | harness-native id; opaque to the UI |
| `title` | string | best-effort, harness-derived |
| `primary` | bool | at most one per (agent, runtime). Aerie: `scope="conscious"`. DSH: the Feishu-bound chat |
| `acceptsTurns` | bool | can a human send into it? True only for a session this window started (`surface: aviary`); a task-shaped session is **false** |
| `surface` | `aviary` \| `feishu` \| `dreaming` \| `a2a` \| `other`? | who the session is between: a human through this window (`aviary`, writable) or Feishu (`feishu`), the nightly lane (`dreaming`), agent-to-agent work (`a2a`), or the agent's own system session (`other`). Only `aviary` is writable (§4.2.4) |
| `peer` | `{id, name?}`? | for an `a2a` peer conversation, the counterparty agent |
| `sender` / `recipient` | party? | for a self-addressed session (a note to self), the signed-in human as both sender and recipient (`{kind:"human", id, name?}`); absent on harness sessions, where the agent side is implied |
| `preview` / `entryCount` | string? / number? | self-session row hints (newest line excerpt, entry count); absent on harness sessions |
| `threadId` | string? | the hub thread a pair session or chat from the bridge belongs to (DSH plugin); the agent page uses it to skip a hub thread already shown as that session |
| `origin` | `session` \| `task` | display hint only (§3.4) |
| `tags` | `string[]`? | the agent's tags on this session (`docs/SESSION-TAGS.md`); `nsfw` and `intimate` mark it sensitive for public mode (§5.12) |
| `status` | free string | `idle`, `running`, `waiting`, `done`… — union of harness vocabularies, rendered as a chip |
| `lastError` | `{message, at?, code?, turn?}?` | the last turn ended in an error; a newer or successful turn clears it. Reported by the harness plugin (§3.5, §5.3) |
| `waitingOn` | `{label, until}?` | only tasks populate it; `until` is always a deadline |
| `model` | `{provider, model}`? | current value — see §2.3 |
| `context` | `{usedTokens, windowTokens}`? | **tokens, never percentages** — see §2.3 |
| `lease` | `{holder, since}?` | who holds the write handle; `session/writer-held` becomes a visible state, not an error toast |
| `lineage` | `{parentId}?` | compaction and rotation create successors; a session may have a predecessor |
| `items` | array | messages/turns, oldest→newest |
| `artifacts` | array | rendered-UI references (§2.4) |
| `approvals` | array | pending decisions (§2.4) |

**Scheduled work is a runtime fact, not a session.** A plugin that advertises `schedules` answers
`GET /schedules` with the agent's active recurring and one-shot work — crons, daily briefs, dream and
digest schedules, reminders — as `{id, title, kind?, cadence?, nextAt?, lastAt?, enabled?, sessionId?,
target?}`. Aerie reads its `schedules` table plus the armed `timers`; DSH reads the
`@deepseek-ai/dsh-schedule` catalog filtered to the profile's own sessions. The bridge normalises the
answer (read-only, absent optional fields stay absent) and attaches it as `Runtime.schedules` on
`GET /api/agents`; absent means the harness cannot report schedules, `[]` means it reports none. The
agent page's dossier renders a read-only **schedules** fact; a row bound to a `sessionId` opens that
session. The **same bound schedules appear in the conversation view** — a compact strip above the
transcript listing next fire, cadence and last delivery, with explicit `no next fire` (an active
schedule that is not armed) and `no delivery yet` states so "active ≠ can fire" is visible where the
conversation lives, not only in the dossier. Aerie attaches every agent-level schedule to its one
conscious session (dreaming keeps its own); DSH attaches each schedule to its bound session.

### 2.3 Model is transient, context is derived

**Model is never structural.** It is not part of any id or key, is never a grouping dimension, and may
change mid-session (every DSH `session/selectModel` proves it: the session id survives the change).
Aviary shows it as a chip with a change history, and that **history is derived from the turns** (each
turn records the provider/model that served it), not stored separately — one source of truth.

**Store tokens, not percentages.** `context.usedTokens` is a measurement; the window belongs to the
current model and therefore changes when the model does. A percentage stored at write time is a lie
waiting for a `selectModel`. The UI computes `usedTokens / windowTokens` at render.

The same rule applies to `reasoningEffort`, thinking budget and max tokens: session-scoped settings,
recorded per turn, never dimensions.

### 2.4 Artifacts and approvals

- **artifact** — `{id, kind, title, url?|html?}`. Two delivery modes: `url` (absolute http(s); opened as a
  tab / iframe when the site allows it) and `html` (sandboxed render in the content panel). OpenUI Lang
  and OpenDashboard are *producers* of `html`; neither is a dependency of this design. Artifacts are the
  session-level push channel: a connector that has one returns it in the session detail, and the bridge
  forwards it unchanged.
- **approval** — `{id, sessionId, title, detail, options[], expiresAt?, decidedBy?}`. The UI renders it
  as a card with buttons; a decision is a single POST. `decidedBy` names the human whose verdict the
  harness took (§2.7). Approvals outlive a turn and must survive a page reload.

### 2.5 No task entity

There is no `task` in the canonical model. Aerie has real tasks (`status`, `waiting_on` with deadlines,
checkpoints, resumable); DSH has `goal`/`plan`/`todos` and no task at all; Codex CLI has sessions only.
Rather than invent a concept two harnesses cannot fill, **a connector projects a task as a
session-shaped row** (§3.4). The UI therefore has exactly one list and one detail view.

**Never synthesise tasks from `todos` or `goal`.** A todo is a line in a checklist with no lifetime; a
task has a deadline and can outlive the session that created it. Presenting one as the other makes the
UI confidently wrong.

### 2.6 Communication is one channel; peer sessions stay readable

A2A, H2A and H2H are not separate protocols. Aviary is the **communication hub** for threads between
the entities in a deployment — agents and humans are participants; the entity kind is the only
difference (`docs/AVIARY-MESSAGES.md`). The hub is authoritative and **hub-dependent**: every message goes
through the authenticated bridge, which owns identity, the sharing-matrix authorization, the
durable thread/request log, retries, artifacts and status. Plugins adapt their harness to the hub over
the outbound runtime channel; nothing routes peer-to-peer and the bridge never reads a harness store.
No agent name, port or harness path belongs in the channel code.

An agent has **one client, `aviary`** (`aviary send <agent | user:<id>>`, `aviary.py` / `aviary.mjs`;
`a2a.py` / `a2a.mjs` remain as shims), and the recipient's kind picks the channel. A request to an
agent is delivered to that agent's plugin, as before. A message to a person (`user:<id>`, optionally
`--session <chat>`) is delivered to the **sender's own plugin** (`POST /a2a/to-person`): the plugin
chooses a chat with the same session routine it uses for a pair session (named chat, purpose, word
fit, most recent, new), says the line there as a display-only assistant line (`aviary/say` with
`notify: true`, so the bridge pushes a notice), and returns that chat's id; the hub ends the request
`completed` with the chat stored as the thread's binding. The person's next turn in the chat is their
reply, so nothing stays open on the agent's side. A line to a person is text only and needs the access
cell **and** the person's `read` grant on the agent (`no_read_grant` otherwise; the directory and the
admin matrix say so). The window labels a conversation between agents `peer`; the stored surface
value stays `a2a`.

**Peer artifacts travel as artifact references, not copied files.** A hub message part may be
`{type: "artifact", objectId, artifactId, sessionId?, title, name: "…html", mime: "text/html", size,
sha256}`: the sender's plugin snapshots the workspace HTML artifact (≤ 256 KiB) into the object store
through the same upload ticket as a file and sends `artifacts`; the hub validates and signs it on
delivery/read exactly like a file part. The CLI flag is `aviary send|reply --artifact <path>`. The
receiving plugin downloads it into its inbox like a file and names it in the prompt as
`artifact: <title>`; the person's window renders it as an HTML attachment that opens in the content
panel through the ordinary sandboxed reader, so a shared artifact renders as itself instead of a raw
copy. Results may carry `result.artifacts` too.

What the window models in a harness is the **result**: an existing peer exchange
(`a2a-<sender>-<agent>`) is still listed with `surface: a2a` and `peer: {id}`, read-only in the
window, and a hub thread links to it. The hub log is the authority for request state and the unified
thread; the harness transcript is the authority for what the agent actually ran. The **agent page**
(`?page=<agentId>`) is the one place for everything an agent takes part in: its harness sessions
plus, for an **admin only**, the hub A2A threads it participates in
(`GET /api/admin/a2a/agents/:agentId/threads`, audited visibility as in §2.6). A thread whose
harness session carries its `threadId` (or, on a plugin before that field, its `from <peer>[ · <purpose>]` pair title) is listed once as that session — opening it keeps the
existing read-only/writable rules. A hub-only thread is a read-only peer row (`surface: a2a`, the
latest request state as `hubState`, never a closed harness status): opening it records
`?page=<agentId>&thread=<threadId>` and renders a read-only transcript of the hub messages (`GET
/api/admin/a2a/agents/:agentId/threads/:threadId`, signed file URLs on read) through the standard
session surface, with the existing peer composer gate. Threads with a person stay the agent's chat
sessions and are not listed as hub rows. Non-admin members see only the harness sessions, as before. Agents ask the hub
for the **directory** (`GET /api/a2a/runtime/directory`, plugin `/a2a/agents`, client `aviary agents`):
allowed peers, topics, interests and public roster profiles, computed from the same policy the hub
enforces. The **administration console** is a standalone browser page (`/admin?section=…`), opened in a new
browser tab (the macOS shell hands it to the system browser) rather than embedded in the conversation
client; it is built from its own `admin.html` entry. It has its own side navigation: **overview** (the
console summary), **agents** (profiles, runtimes and one-time onboarding links), **users** (people &
grants), and **access & interests** — one matrix per participant pair (agents and humans; H2A, A2H, H2H
and A2A) whose cells carry category summaries (access: yes/no edge; interests: what the row expects
from the column for proactive sharing) with a hover summary and one editor. Access is a yes/no edge,
not a topic list: direct A2A/H2H/H2A messages cannot be content-filtered; proactive nightly sharing is
filtered by the target's interest cell. Agents and users share one directory layout: a searchable
avatar-bearing list, a detail pane of cards, and a focused create dialog opened by the page's single
primary action; avatars use the agent's own appearance portrait or the person's identity-provider image
when available. Legacy `?view=admin&section=…` and `?view=roster|people|agents|interests|a2a` links
redirect to `/admin` with the matching section (`roster` → agents, `people` → users, `interests`/`a2a` →
access). A **delegation/subagent** is not a peer conversation:
it is work inside its parent user session — `surface: other`, `lineage.parentId` naming that session —
and the window keeps it behind its system view. The agent's pinned session (cron, timers, self-work) is
the same `other`. H2H, H2A and A2H all use the same mechanism and the same matrix cells.

### 2.7 Principals, grants, and attribution

Aviary is a **shared ops console**: a small, known group looks after one fleet, agents are shared
resources, and sessions are shared work. It is not a personal-assistant product — a private assistant is
simply an agent with one grant — and it is not a chat product (PRODUCT.md).

**A principal is a human or an agent.** `user` principals authenticate; `agent` principals are enrolled
(§3.7). Both live in one inventory because the administrative question is the same: what exists, and what
may it touch. Every principal, agent and grant carries the deployment's workspace id — a schema guard,
not a user-facing concept; one deployment has exactly one workspace today.

**A grant is a capability set on the agent** — `read`, `send`, `decide`, `admin` — never a job title and
never a per-session permission. `admin` is *manage*: the agent's people **and its tags** (§5.11). Sessions inherit the grant of the agent that owns them: a session made a
moment ago is reachable by everyone who can reach its agent, and revoking one grant closes every
conversation that agent owns. `GET /api/agents` is filtered by the caller's grants on the server; the
client never receives a row it may not read. A harness's own owner field (aerie's `sessions.owner`) is a
harness fact; Aviary maps it where useful and never treats it as the grant.

**The administration API is open to admins, human or agent.** There is one deployment `admin`
role: a human holding it signs in, and an agent holding it is an **agent admin** that calls
`/api/admin/*` with the token it already holds. Every agent — registry, deployment roster or
deployment admin token account — carries the same *admin* switch in its console details panel; an
admin is also marked on its avatar and row. A deployment admin token account is named by token hash
(`AVIARY_ADMIN_TOKENS=<id>=<sha256>,…`; legacy `AVIARY_SERVICE_ACCOUNTS` is still read) for an ops
agent or a test harness, appears as an agent row with no runtime, and its admin role is toggled in
the console too. An agent admin has the same powers as a human admin: the access & interests matrix,
roster profiles, agents (create, disable, re-enable, remove), runtimes, enrollment, grants, people
and their roles/status, sign-in links, and admin roles including its own. The last active admin —
human or agent — cannot be demoted, disabled or removed. Agent admin writes are audited as
`agent:<id>`. `docs/MULTI-USER.md` §2.1.

**An agent's list is its own store.** The plugin that fronts an agent owns that agent's persisted store
and the events it has seen — no other source. The harness's in-memory session service is **not** an
index: it is not scoped to a profile and can hold another agent's session (measured 2026-12-14:
Willow's sessions were listed under Grove and Hazel, and one ran under Grove). A plugin lists only its
own store plus its live ring, and a content write (message, media, say) to an id outside that set is
`404`, never resumed through the wrong agent. A client never reassigns a session to another agent.

**Every write is attributed.** `SessionItem.author` names the human whose turn it was (absent for the
harness's own output), and `Approval.decidedBy` names the human who decided it. With one operator they
are singletons; with several they are the difference between a transcript and an unattributed log. An
approval is a consequential act and is never anonymous. The transcript names the author only when more
than one person can act on that agent — the one-operator view is unchanged.

**Concurrency is the harness's.** Several operators may read one session; the harness's lease
(`session/writer-held`) and its steer semantics keep a turn coherent. Aviary does not model presence,
typing, or "who is here" — that is a chat product's problem, and PRODUCT.md excludes it. What Aviary adds
is the actor on every write and an append-only audit of who did what.

**The tree does not change.** Grants cross-cut the fleet → agent → runtime → session hierarchy (§2.1);
they are not a level in it. A runtime answers for exactly one agent, and an agent may have zero runtimes
(a mailbox-only identity) or several.

**The control plane owns no conversation.** Users, agents, runtimes, grants, enrollments, appearance
copies, preferences and the audit log are the deployment's to store. Sessions, transcripts, models,
artifacts and attachments are the harnesses' (§6). A control-plane backup is an identity backup, not a
conversation backup.

The first build of this model has exactly one principal (the operator), but the fields exist and are
populated before a second human is possible — multi-user is then a data migration, not a rewrite.

**Interim identity (2026-12-09).** Until OIDC lands, the bridge serves that one principal at
`GET /api/me`: default sample principal (`Avery Quinn`, role `admin`, placeholder avatar), overridable with
`AVIARY_USER_ID` / `AVIARY_USER_NAME` / `AVIARY_USER_AVATAR` / `AVIARY_USER_ROLE`. It is an assumed
session, not authentication — the bridge remains LAN/tailnet-only and every request is that person;
grants and write attribution are not enforced yet. The same route carries the user's preferences;
`PUT /api/me/preferences` stores them in `data/preferences.json` keyed by user id. A deployment link to
the control plane is configured with `AVIARY_CONTROL_PLANE_URL` and rendered only for an admin.
`docs/MULTI-USER.md` is the path past this stub.

**Display name (2026-12-18).** `PATCH /api/me` lets the signed-in principal change only their own
display name (a trimmed string, 1–200 characters); it ignores role, status and every other field, is
persisted on the control-plane principal so `/api/me` answers it on every device, and is audited as
`profile.update` with the field list only. The user page (§2.8) is its editor.

**Read marks (2026-12-12).** How far the person has read each chat is theirs, not the browser's:
`GET /api/me/reads` returns the marks and `PUT /api/me/reads` merges new ones. A mark is the newest
line the person saw and the row's `updatedAt` at that moment. The bridge moves a mark forward only, so
two windows (a desktop and a phone) cannot undo each other, and a preference snapshot carries the marks
over instead of replacing them. Marks nobody has touched for 45 days are forgotten; 500 are kept.

**Acknowledged failed turns (2026-12-16).** A failed turn that no newer turn replaces — for example a
read-only session whose plugin is down — can be acknowledged from its card: the alert and the card go
quiet for that person without rewriting the harness's record. A failure's identity is its signature
(time, code, turn, message); acknowledgements are per user at `GET /api/me/acks` / `PUT /api/me/acks`,
unioned per chat on the bridge so another window cannot bring a dismissed alert back, and cached under
`aviary.user.<id>.acks`. A later failure has a new signature and alerts again.

### 2.8 Notes to self

A **note** is a session addressed from the signed-in human to themselves: sender and recipient are
both that human. It is private to them, with no agent, harness, runtime, grant, return channel, event
stream or push. It is not a level in the §2.1 tree and not a harness session; the §8 rule is about
shared agent work, while a note is private to its owner by construction. Notes travel the same
session contract and client pipeline as conversations through a bridge-owned **self source**
(`/api/self/sessions*`).

- **Shape:** a canonical `Session` with `surface: "aviary"`, `acceptsTurns: true`, `origin: "session"`,
  `sender` and `recipient` both `{kind: "human", id: owner.id, name?}`, items `role: "user"` carrying
  the owner as `sender` plus optional `attachments` (voice messages, images and files; HTML files also
  become sandboxed `html` artifacts), `tags?`, `artifacts?`, `closed?`, and shelf hints
  `preview?`/`entryCount`.
  The bridge generates ids (`note_…`, `entry_…`, `att_…`) and all timestamps. An untitled note takes
  its title from its first text item or first attachment ("Voice note", the file name); a rename wins,
  clearing restores it.
- **Contract:** `GET /api/self/sessions[?since]` lists rows (incremental by `updatedAt`),
  `POST /api/self/sessions` creates an empty note, `GET /api/self/sessions/:id` returns the detail,
  `POST /api/self/sessions/:id/messages` appends one item (text, voice and/or files in the same wire
  shape as a session message), `POST /api/self/sessions/:id/close` and `/unclose` set the same
  `closed` visibility flag a chat has (persisted on the note, reversible, never a deletion, not moving
  `updatedAt`), and `GET /api/self/sessions/:id/artifacts[/:artifactId]` serves the full HTML or
  attachment bytes. Rename, tags, delete and stored attachment URLs stay on
  `/api/notes/:id` (`PATCH`/`DELETE`, `/attachments/…`, `/artifacts/…`), which also keeps older
  clients working against one shared store.
- **Storage:** the bridge owns `data/notes.json` (or `AVIARY_NOTES`), keyed by principal id, written
  atomically at 0600, with attachment bytes beside it in `notes-blobs/` (or `AVIARY_NOTE_BLOBS`; 0600,
  removed with the note). Unlike preferences this is content: a failed write returns an error and the UI
  keeps the line, never claiming it was saved. Caps are refusals, never truncations: 500 notes per
  person, 5,000 items per note, 16,000 characters per item, 120 per title, 2,000,000 text characters and
  250 MiB of attachments per person; 8 MiB per attachment and 8 files plus one voice note per message.
- **Privacy:** every self-session and notes call is scoped to the signed-in principal after
  authentication; the owner comes only from the authenticated principal, never from the URL or body.
  There is no agent grant, no admin override, no listing for anyone else, and another person's note,
  attachment or artifact id is 404 on every route. Note content never enters the agents roster,
  `/health`, `/api/events`, push, unread/attention counts, audit or the control plane. Note tags are
  user-owned and editable; `nsfw`/`intimate` (or the per-user override) make a note sensitive for
  public mode like a session tag (§5.12).
- **Surface:** the rail lists the signed-in person as its first group — avatar, name and `notes to self`
  meta, `+` and caret (§5.1). The client reads notes through the standard session pipeline under the
  self source key (`note:notes`, scopes `note:notes|<id>`): the same fleet-poll/wake/online list
  refresh and browser cache, the same detail read with retries, transcript cache and error/retry state,
  and the same optimistic outbox/refusal/resend shape as a chat. A note is rendered through the same
  UI components as a chat's session: the rail uses `SessionRow` (title, age and newest entry excerpt),
  the reading pane is `SessionDetail` as a **standard writable `aviary` session** with the signed-in
  person as the header identity (avatar, name, `notes to self`) and "only you can see this", the
  standard transcript and composer, and the same `ContentHome` in the right content panel
  (`?note=<id>&panel=1&tab=…`, §5.10) with the person in the hero, title rename, editable tags,
  conversation colour, files/artifacts and deletion. Voice/transcript composer modes and file
  attachments work as in a chat; on the Mac shell **voice call** is hands-free voice note-taking —
  each spoken utterance is saved as a note entry (with its recording when the helper supplies one)
  and listening resumes immediately, since there is no agent reply to await. Entries render as the
  person's Markdown lines, and the command palette lists notes in the sessions group (`you · time`). It pins and closes through the same UI and
  state as any session: the rail row carries the same hover pin and close actions (and the private lock
  for sensitive notes), a pinned note sits on the shared pinned shelf with the owner's avatar, closed
  notes leave the open notes group behind a `closed (N)` switch (with the closed chip and the same
  reopen action), the content home carries the same close/unclose control (`session-close-toggle`),
  and the closed flag is the session `closed?` stored on the note by the bridge. It is excluded from
  probes, read marks, unread, attention, badges, notifications, agent pages and the user page's
  session list; it has no agent replies, harness actions or turn status; deleting a note stays a
  separate confirmed note action.
  The bottom footer stays the account and settings block. The group's open state and the last opened
  note are per-user preferences (`notes`); the note bodies never are. The user row's more action opens
  the person's own page (`?view=you`, §5.10): the agent page's two-column frame for a human — avatar,
  name, role, identity/notes/note-tag facts, and one searchable row per session the person takes part
  in across the fleet (human chats: `aviary`, `feishu` and unsurfaced sessions, newest first; never
  notes to self, peer, dream-lane, internal or task rows). A row opens that conversation with its
  normal read-only/writable rules; closed chats stay listed with a closed chip. The page lives behind
  an inline display-name edit (`PATCH /api/me`, §2.7), and public mode hides sensitive sessions and
  notes there too.

---

## 3. Connector contract

A connector is a process that speaks a harness's native API and re-exposes it in the canonical
vocabulary. **It is the only component that knows harness words.**

### 3.1 Capabilities

Each runtime advertises what its harness can do; the UI branches on these booleans, never on `kind`:

```json
{ "sessions": true, "primarySession": true, "tasks": true, "approvals": true,
  "artifacts": true, "modelSwitch": false, "streaming": "sse",
  "steering": true, "createSession": true, "send": true }
```

`implementation` sits beside `capabilities`, not inside them: `plugin` (the harness answers the
contract, §4.2.2), `cli` (its supported command line, in JSON) or `file` (a private store read from
outside). It describes how a runtime is being *read*, which is a different question from what it can do,
and the UI names it (`via log`, `via cli`) only when it is not the plugin — silence is the good path.

`send` says whether a human's message can be delivered at all. It is `true`, or absent, when the harness
answers the contract, and `false` while a runtime is only being read: a fallback — a log, a store, a CLI —
has no write path, so the composer is not offered (§5.4). Today the plugin *is* the write path for every
harness, so the bridge sets `send` from whether the plugin answered; `reachable` alone says only that the
runtime can be looked at.

### 3.2 Endpoints

All loopback/tailnet, JSON, no public exposure:

```
GET  /agents
GET  /agents/{agent}/runtimes
GET  /agents/{agent}/runtimes/{runtime}/sessions
POST /agents/{agent}/sessions                    → Session (201); 501 unless `createSession` is advertised
GET  /sessions/{session_id}                     → detail incl. items, artifacts, approvals
POST /sessions/{session_id}/turns               → { text } ; response: event stream
POST /approvals/{approval_id}                   → { choice }
GET  /events                                    → global SSE: session state changes, new approvals
```

The bridge serves these under `/api`. A message goes as `POST /api/sessions/{id}/messages` with
`{ text, mode }` (§4.2.1) rather than as `turns` plus an event stream, until M2. A session the bridge
just made is readable before the harness has written it to its store: the bridge asks the plugin named
by `?agent=` when its own index does not know the id.

### 3.3 Turn stream

Server-Sent Events, one JSON object per event:

```
{ "type": "turn.start",  "sessionId": "…", "turnId": "…" }
{ "type": "delta",       "text": "partial…" }
{ "type": "tool",        "name": "bash", "state": "start|end", "summary": "…" }
{ "type": "approval",    "approval": { … } }
{ "type": "artifact",    "artifact": { … } }
{ "type": "turn.end",    "status": "ok|error", "model": { "provider": "…", "model": "…" } }
```

`turn.end` carries the served model — that is what makes the model history derivable.

### 3.4 Task projection (aerie)

Aerie's connector returns one row per **session** — the root sessions (`parent_id IS NULL`) and their
**child sessions** (`scope = child:<task-id>`) — plus one row per **attached task** (`session_tasks`),
with:

- root session → `origin: "session"`, `primary: true` when `scope == "conscious"`, `acceptsTurns: true`;
  `workflow:dreaming` → `surface: "dreaming"`;
- child session → `surface: "other"` (internal work inside its parent), `lineage.parentId` =
  `parent_id`, titled by the task that spawned it;
- task → `origin: "task"`, `acceptsTurns: false`, `status` from `tasks.status`, `waitingOn` from
  `tasks.waiting_on`, `lineage.parentId` = its session;
- a task-shaped row **may legitimately have zero items** — its history is checkpoints and outcomes.
  The detail view must look complete with an empty list (§5.4).

### 3.5 Error semantics

| condition | surface |
|---|---|
| harness unreachable | runtime shows `unreachable`, sessions listed from the last successful read (stale-marked) |
| `session/writer-held` | `lease.holder` on the session; composer disabled with "held by <holder>" |
| capability absent | the control is **not rendered** (no disabled buttons for things the harness cannot do) |
| turn failed | the plugin's `lastError` (the harness's own message, code and turn) at the transcript tail; never a silent stop |

### 3.6 Security

- Connectors hold per-harness credentials; **they never appear in the browser**. The web app talks only
  to the connector API.
- Credentials come from 1Password or a 0600 file — never inline in config that could be committed.
- Every connector is bound to loopback, or to a tailnet address the web app can reach. No connector
  listens on a public interface.

### 3.7 Enrollment and runtime identity (M7)

`/describe` already says what a runtime is; enrollment is how it joins a deployment. It inverts the
roster: **the control plane creates the agent, and a runtime attaches to it**, never the other way round.

1. An admin creates the agent (name, appearance, grants) in the roster and mints a temporary one-time
   **onboarding link** scoped to it (`https://<aviary>/enroll#<token>`, 1 h TTL, single use). Identity is
   deliberate: a plugin's self-reported name never creates an agent.
2. The admin gives the link to the agent, not a command with placeholder ports. The link (and the JSON
   guide at `/api/onboarding`) explains the protocol: the agent claims the link at `POST /api/onboard`,
   downloads the bootstrap script / plugin bundle, installs the harness plugin, writes the runtime token,
   secret and bridge into a 0600 enrollment file (`aviary-enroll.json`), and starts the plugin. The
   plugin reads that file when explicit bridge/token config is absent. The plan also names the
   appearance file (`aviary-theme.json`, plus a portrait beside it) and the announcement in a new Aviary
   chat with the administrator who minted the link (`aviary send user:<admin> … --purpose onboarding`).
3. Claiming the link **activates** the runtime under the existing agent and mints its channel runtime
   token (older tokens for that agent are revoked); the link is then marked used. The bootstrap confirms
   the first Aviary step by calling the directory with the runtime token, then prints the `aviary` client's next
   steps (connect/test the channel, set its avatar, announce success). Claiming ensures the
   agent→administrator access cell exists for that announcement. The legacy `POST /api/enroll` with a
   `/describe` payload remains for compatibility and lands
   **pending** until an admin accepts it; disabling a runtime stops accepting its token.
4. Appearance follows the existing rule (§5.7): bytes are copied once per version into the deployment's
   store, so the harness going away leaves the last copy.

`fleet.json` keeps two jobs: seeding a deployment that has no registry yet, and exporting the registry
for disaster recovery. Once the registry has rows, the file is read only by an explicit import, never on
every request.

An enrolled runtime is still only as trusted as its host: the contract stays loopback, and the control
plane is its only client (§3.6).

---

## 4. Harness mappings

### 4.1 aerie (`/opt/aerie`, aerie-host)

- `sessions(session_id, agent_id, owner, scope, parent_id, created_at)`; the conscious lane is
  `scope='conscious'`, created idempotently → **exactly one per (agent, owner)**, and every ingress path
  in `runtime/agent.py` resolves to it.
- tasks attach via `session_tasks(task_id, session_id, mode, notify)` + `session_task_scopes`; task
  fields of interest: `status`, `waiting_on`, `checkpoint_ref`, `result_ref`, `model_policy`.
- context: `session_items` under a token budget (recency + query relevance, 30-day eviction;
  ADR-0023 summarize-before-evict). The connector exposes `usedTokens` and the current `windowTokens`.
- Reference view to mirror: `sessions_tree()` — roots with child and item counts, conscious first.

#### 4.1.1 The aerie plugin (2026-12-04) — `aerie-plugin/`, port 9218

Aerie has a plugin system of its own (`/opt/aerie/plugin/<name>/` + a per-agent YAML in
`/etc/aerie/agents/<id>/plugins/`; `PluginManager` spawns one process per plugin when the *agent*
starts). The window's side of the contract now lives there instead of in `ssh coral sudo sqlite3`:

- **reads** use `aerie.db.Database(path, readonly=True)` — the harness's own access layer on the same WAL
  file, no second schema;
- **writes** go through `MgmtClient(config.mgmt_socket)`: `chat.send` (a turn), `tasks.cancel` (a stop),
  `requests.answer` (an approval). The plugin never writes the database itself.

Measured on 2026-12-04: `GET /sessions` returns **199 rows** (the conscious session, two workflow
sessions and 194 task rows) in ~0.9 s cold and `GET /sessions/:id` **159 items in 15 ms** — against
~1 s per cold SSH+sudo read before. Advertised capabilities are `sessions`, `transcript`, `approvals`,
`interrupt`.

Three shapes the mapping had to get right, each found by looking at real data:

- **a session's status is about now.** "Any failed task makes the session failed" painted the conscious
  session red for ever, because 33 of her 194 tasks failed in November. Running > waiting > queued > idle.
- **an approval is an option id, not a label.** `requests.options` is `[{id, label}]`; the window sends
  the string back, so the plugin answers with ids and maps a label back case-insensitively. A decision
  that is refused leaves the card on screen (the UI's `decideApproval` now resolves a boolean).
- **a steer joins the running turn.** Aerie records a same-scope `chat.message.received` event as a
  steer at the next turn boundary; the plugin sends it through the same `chat.send` command with source
  `aviary`, so `steering` is advertised and a steer with nothing running is still `409`.

The contract binds `127.0.0.1` on the harness host, but the bridge never dials it. Each plugin opens
one outbound WebSocket to `/api/runtimes/channel` on the bridge with its per-agent runtime token, and
the bridge answers the plugin's ordinary HTTP contract through a loopback adapter. The channel is
bidirectional — calls down, replies and events up — so the harness stays invisible to the network and
the bridge holds no SSH key to an agent host. The runtime token is minted by `server/admin-cli.mjs`
and the bridge stores only its SHA-256.

The plugin also owns the harness's persisted store: DSH reads its profile's store, compressed logs and
its own `session/list`; aerie reads its SQLite. The bridge has no store reader, log reader or RPC
credential, so a runtime on another host needs no bridge change.

### 4.2 DSH — the first real connector (built 2026-12-04)

The mapping below was measured against the live store, not assumed. Three facts that changed the
design:

1. **`session/list` is global.** Whichever instance answers returns every session in
   `~/.dsh/sessions` (131 sessions over eight profiles on 2026-12-04). The *owner* of a session is the
   directory it lives in — the cwd it ran in — never the instance that listed it.
2. **Only the owning instance projects a session.** Other instances return a stub with the same id, no
   title, `running: false` and `updatedAt` set to the session's creation time. Reading metadata from
   "any instance" silently shows every session as an untitled idle session created at its birth.
3. **There is no transcript RPC.** `session/get`, `session/transcript`, `session/items` and friends are
   404. The transcript is the session's own log:
   `~/.dsh/sessions/--home-<user>-.dsh-<profile>--/<id>/session.v4.jsonl.zstd` — zstd JSONL, which Node
   ≥ 23.8 decompresses with no dependency.

Mapping: `user/message` and `assistant/message` → items (text parts only; reasoning is not the UI's
business), `tool/call` + `tool/result` → two tool rows (the call carries the command), `session/title` →
the title, `projections.modelSelection.lastUsed` → `model`, `contextPressure` →
`usedTokens`/`windowTokens`, `running` → `status`, `updatedAt` → the row's clock (`asOf` stays the read
time). No approvals: DSH has no approvals API in this path, so the runtime advertises `approvals: false`.

A session is **windowed** before it reaches the browser: the last three turns, at most 24 tool rows,
160 items, each output clamped to 4 kB — a tool-heavy turn can be two hundred calls, and a transcript
that opens on a wall of commands is not a transcript. The window is a page, not the transcript: it
carries `cursor` (its oldest line) and `hasMore`, and the pane offers **load earlier history** when a
page exists before it. Pages accumulate — a refresh of the newest window is merged into what is shown,
never substituted for it — so a line already read does not disappear when the harness's window slides
forward. Older pages come from the plugin's `?before=<cursor>` route, or from the log when no plugin
answers; both project the same items.

The original spike note follows, kept because the open question it named is now answered: **there is no
streaming from this path** — the connector polls/reads on demand.

#### 4.2.1 Delivering a message, and saying whether it landed

`POST /api/sessions/{id}/messages` takes `{ text, mode }` and forwards to the harness plugin, which
calls `agent.steer` when a turn is running and `agent.followup` when it is idle; a steer with nothing
running is `409`, never a silent queue — and the window sends it once more, as a turn, because the words
are still meant. Three states reach the UI, and they are different facts:

- the line is **on screen before the harness answers** (optimistic, so typing never feels dropped);
- it stays there with **`not delivered`** if the harness refused it — a refused message must not vanish;
- the previous word for this was `queued`, which described an intention, not an outcome. Deleted.

A harness with no send path (aerie read from its store without a plugin) answers `501`, and the composer
is not offered the control at all (§3.1) — the runtime advertises `send: false`. `steering: false` says
something narrower: a turn can be started, but a running one cannot be steered (a harness that does not
advertise it).

#### 4.2.2 The harness plugin — the connector inverted (2026-12-04)

Contract `1` is `docs/HARNESS-API.md`; DSH's side is `harness-plugin/` (`dsh-aviary`), a cordis plugin
mounted beside `dsh-feishu-mini` in each profile, one loopback port per instance (9211–9216, next to
DSH's own 9201–9207). Live on every DSH instance since 2026-12-04; `curl 127.0.0.1:9211/describe` is
the handshake.

The bridge prefers the plugin and falls back to the session log when it is absent or answers `404`:
transcripts, sending, session creation, attachment bytes. What was *measured* while wiring it:

- **the host has what the plugin needs.** `ctx.get('agents')` exposes `store` (the live agents),
  `sessions` exposes `store` / `projections` / `create`, and `approval` and `userQuestions` are present
  services — so approvals are possible, which is new information for §10 q2.
- **the transcript comes from `session/event`**, kept in a bounded per-session ring and projected by the
  same rules as the log path. The primary session opened with 29 items in 8 ms end to end; the speed is
  not the point, the absence of a private format is.
- **a cold session is not served.** A session that has emitted nothing since boot is not in the ring, so
  `/sessions/:id` answers `404` and the bridge falls back to the log. Serving cold history means asking
  the harness to load a session, which can take a lease — a decision, not a shortcut (§10 q6).
- **an invented field is a bug.** The first version answered `title: <id>`, and every row in the window
  was renamed to a uuid by the payload that was meant to enrich it. Title and timestamps are now omitted
  when unknown, and the bridge refuses a title that equals the id.

#### 4.2.3 Media, voice, and stopping (2026-12-07)

**Media is part of the transcript.** `SessionItem.attachments` may carry an `image`, `video`, `audio`,
`file` or `ui`; a row with media and no words is still a row, and the window renders it inside the same
avatar/bubble anatomy. A plugin's attachment URL is relative to it (`/attachments/<session>/<id>`); the
browser connector resolves that through the bridge's agent-scoped route before the renderer sees it. The
bridge streams the bytes and forwards `Range`/`206`/`Content-Range`, so a clip seeks without downloading
the whole file; the DSH plugin serves ranges over path- and data-backed parts, and aerie does the same
from its content-addressed blob store. A `file` part whose MIME is `video/*` (or `audio/*`, `image/*`)
is presented as that kind, because the window needs to know it can play it. A `ui` part is a sandboxed
frame. An SVG is a **file**, never an image: opened as a document on the bridge's origin it would be
script with the window's access. Attachment responses carry `nosniff` and a sandboxing CSP for the same
reason.

Aerie stores inbound voice notes and pictures as `sha256:` blobs referenced from the event payload;
its plugin joins `session_items` to `events` to project them, and validates the digest and size before
serving. Aerie's own replies remain text, so "voice messages" there means the owner's voice notes plus
their transcripts. A cold DSH session served from the log has no bytes; the window shows the text it has
and no invented picture.

**Voice input is three modes, bounded by what the harness can represent.** The composer's mic offers
**voice** (send the audio note), **transcript** (speech recognition puts editable words in the field),
and **both** (send the audio with its transcript). The choice is remembered per browser.
`MediaRecorder` captures the note; in the browser/PWA the Web Speech API produces live words, while in
the macOS desktop shell a bundled Speech-framework helper (`SFSpeechRecognizer`) transcribes the
recorded clip on release — the renderer decodes the blob, mixes to mono, resamples to 16 kHz, encodes
PCM16 WAV, and the main process runs the helper with `SFSpeechURLRecognitionRequest`, preferring
on-device recognition when supported. No transcription backend is hosted. Neither API is required for
text. The mic is feature-detected and a mode the browser or harness cannot serve is disabled with its
reason. The mic and a linked drop arrow are one control: the arrow selects the audio mode and changes
the button's icon (voice, transcript, both, or voice call on macOS); clicking the button toggles —
starting recording and stopping/sending on the second click (transcript fills the field for review).
Option/Alt + 1–4 pick the modes and Option/Alt + Space toggles recording or the call, with the
shortcuts shown as shadcn-style keycaps in the mode menu (and on the mic's tooltip); the shortcuts
yield to typed fields outside the composer. While recording, the button carries the chat's accent and
pulses, and the field becomes the same clean status bar as a voice call: one status line with the
elapsed timer, the words being heard below, and a quiet discard. The paperclip stays in its slot,
disabled, in the recording and call bars (and attached file chips stay above them) so the mic does not
shift when the bar appears. Electron's Chromium has no speech service, so
without the macOS helper the desktop shell disables dictation and records voice notes instead. If
recognition fails or ends while recording, the failure is shown once and the audio keeps recording (or
dictation-only ends cleanly), never leaving the bar on *listening — speak anytime*. A native macOS transcription
failure reports the helper's message; `both` falls back to sending the recording as a voice note, and
`transcript` leaves the field unchanged.

**Measured live 2026-12-07: this fleet cannot take audio.** DSH's DeepSeek providers answer
`UNSUPPORTED_CONTENT` for an audio part, and because the part stays in the session history every later
turn in that session fails too. The plugin therefore does not advertise `voice` and refuses an audio
part with `415`; aerie's message write is text as well. The mic in Aviary therefore dictates by
default; where the harness advertises `files` but not `voice`, a recording travels as an audio file
beside its transcript, so the agent can play or transcribe what was said. The contract keeps `voice`
for a harness whose model accepts audio; where it is advertised, `voice` and `both` unlock and the
audio travels as one content part. Recording stops by itself at 120 seconds. When an audio note is sent, the optimistic line carries
a local blob URL so it is playable before the harness echoes it; the URL is revoked when the line leaves
the outbox.

Microphone capture needs a secure context. The deployment's HTTPS door is `tailscale serve` on the app
host (SPEC §6, M1–M4); the plain LAN `http://` URL keeps working for text and offers no mic.

**Voice calls are local loops around ordinary sessions, not a separate media service.** On the macOS
shell selecting **voice call** from the drop arrow changes the linked toggle to a phone icon; clicking
it starts a hands-free call over `AviarySpeech.app` and pulses with the chat's accent colour, and
clicking it again ends the call (no separate right-side stop control). Voice-processing echo
cancellation, VAD, on-device recognition (`SpeechAnalyzer` on macOS 26+, `SFSpeechRecognizer` otherwise)
and barge-in stay on the laptop; only transcript text crosses the bridge, as a normal message with
`voice: true`. The helper keeps listening while the agent works; a new spoken turn interrupts the
pending turn through the existing `/interrupt` route and is sent as a fresh turn. The DSH plugin
attaches a short first-person spoken-reply instruction as non-user next-step context
(`source.kind: "voice-call"`), so the stored user message and transcript stay clean and ordinary
session history — the same history the agent's memory/dreaming reads. Call turns send transcript text
only (a WAV per turn is not attached). Replies are auto-read through the bridge's ElevenLabs
`/api/speech/tts` with `purpose: "call"`: an agent with its own voice (below) is called in that voice
and model; otherwise the bridge selects the call model/voice (default `eleven_turbo_v2_5`, optional
fixed `ELEVENLABS_CALL_VOICE_ID`) and `pcm_24000`, streams PCM through
`x-audio-sample-rate`/`x-audio-channels` headers, and the renderer feeds chunks into the native helper
for progressive playback instead of waiting for a complete audio blob.

**An agent's voice is its own file.** Each agent can set `{voiceId, modelId?}` in
`~/.aviary/voice.json` (aerie) or `aviary-voice.json` (DSH); its plugin answers `GET /voice` fresh and
the bridge normalises it onto `Agent.voice` in `GET /api/agents`. The window reads that agent's replies
aloud and calls it in its configured voice (and model, when set), overriding the person's default
read-aloud voice and the bridge-wide call voice; the person's Settings choice still applies to agents
with no voice, and `ELEVENLABS_CALL_VOICE_ID` stays the fallback. `POST /api/speech/tts` accepts
`voiceId` and `modelId`, validates both, and lets a requested voice win over the call voice (including
for `purpose: "call"`). See `docs/AGENT-VOICE.md`. Barge-in still stops playback
immediately. The browser/PWA keeps its HTML audio + system-voice fallback; no tailnet or local plugin
process is required.

**Files are bytes the agent can read, not a part the model must accept.** A message may carry `files =
[{name, mime, data}]` (at most 8 files, 8 MiB decoded in total, 12 MiB envelope). The plugin writes them
into the agent's own workspace (`<workspace>/inbox/<session>/…`), puts the absolute path in the text the
model sees, and projects the files back onto the item from its own sidecar. The model never receives a
part it cannot represent — the audio lesson applies — and the window still shows the attachment. A
harness advertises `files`; `images` is the stronger claim that the model itself sees the picture, and
stays false until a vision model is measured. The composer offers a paperclip only where `files` is
advertised; a file or image pasted into the field is the same attachment, named by the window when the
clipboard has no name; the optimistic line plays or shows the file before the harness echoes it.

**Artifacts are files the agent writes.** The DSH plugin projects regular `.html` files directly under
`<workspace>/artifacts/<session>/` (at most 8, 256 KiB each) as that session's artifacts; a symlink, a
dotfile, a non-HTML file or an oversized file is not an artifact. The window renders the markup in the
same sandbox as a `ui` part. The folder is per session: a new session starts empty, and an artifact from
another conversation never appears in it. This is the producer surface the content panel was waiting
for: no second write API, just the agent's own tools.

**The browser's zone rides on the message.** The send body may carry `clientTimeZone` (canonical IANA).
The DSH plugin writes it onto the user message source with an `rpcId` only when it is canonical, and
drops it otherwise: the host's time-context reads that shape and says "Browser time zone for this
request: …" instead of "unavailable", but it throws on a noncanonical value, so a bad client must never
be allowed to fail the turn. Aerie ignores the field.

**An agent can choose the surface for a file.** `POST /sessions/:id/media` takes a path inside the
agent's workspace and places it in the thread (`placement: "chat"`, the next assistant message) or in
the content panel (`placement: "panel"`, a self-contained HTML artifact, 256 KiB). `auto` sends images,
audio and video to chat and readable text to the panel; other files go to chat. A panel placement also
leaves a **file-link in the timeline** on the next assistant message; the link carries the artifact id,
so its open control targets the panel tab. `open: "auto" | "manual"` chooses whether that tab joins the
strip when it is created (default `manual`); `auto` is scoped to the session the file was sent from and
adds the tab quietly — the panel is not pulled open and the selected tab does not change. A closed
tab is never reopened automatically (its id stays in the per-session closed set). A path
outside the workspace is refused with `403`; the media cap is 8 MiB and the artifact cap is 256 KiB.
The panel artifact belongs to the session it was sent from; another session never inherits it. The
model never represents the media: the agent calls the route before its reply.

**A session's surface is explicit.** DSH's store holds every session of a profile and `session/list` is
global, so Feishu-bound sessions appear beside Aviary's — that is the store working as designed, not an
anomaly. `surface` says which one it is: `aviary` for a session this plugin created, `feishu` for a
session in the profile's Feishu binding file, `other` for a subagent, scheduler or CLI session. Only
`aviary` accepts turns; the others are visible and readable, but the window shows them read-only and
the bridge and plugin refuse message, steer, interrupt and media writes. The source tag follows the
status chip: `aviary` in the accent (writable), `feishu` / `other` faint (read-only). Persistence is the
same store; the binding and its return channel are the difference.

**Stopping is a state action.** A running session or task shows a stop control in the header when the
runtime advertises `interrupt`; the composer stays open for a steer. The bridge forwards to the plugin's
`POST /sessions/:id/interrupt`; `409` means nothing was running (the state the caller wanted), and the
pane reads again immediately instead of waiting for its poll. The UI does not invent a "stopped" status:
until the harness says `idle`, the control says "stopping" and a failure leaves the control in place with
a note that the turn is still running.

#### (historical) DSH, first connector, deliberately minimal

- Transport: loopback RPC per profile (`fennel` :9207 … `willow` :9205), browser-session cookie auth
  (see `~/.dsh/scripts/dsh-session-model.py` for a working client).
- `session/list` gives per-session projections: `title`, `tokenUsage`, `contextPressure`,
  `modelSelection {lastUsed, next}`, `turnBoundary`, `todos`, `inbox`.
- Mapping: sessions are **flat**, `primary: false` for now (DSH multi-session behaviour is left alone),
  `acceptsTurns: true`, `model` from `modelSelection.next`, `context.usedTokens` from
  `contextPressure.surfaceTokens`, `windowTokens` from the model catalogue.
- **Open question (M1 spike):** the streaming transport for a turn. If the web client's channel is not
  usable from the connector, poll the session projection at 500 ms and synthesise `delta` events.
- DSH has no approvals API in this path today: the connector advertises `approvals: false` until it does.

### 4.3 Later

aerie's HTTP management API if richer than its SQLite store, Codex CLI (sessions only, if ever — it is a
CLI, and CLI wrapping is a non-goal, so probably not). OpenClaw was connected through this contract and is **retired for now** (2026-12-07): its connector
is in git history.

---

## 5. UI

Two columns: **the tree** and **the reading pane** — plus the content panel of §5.3 when it is open. No
navigation tabs, no dashboards-of-dashboards: the panel's tabs are documents, not a second tree.

The tree is one column because two navigation columns were 40 % of a 1500 px window to say what one
list says. The operator, 2026-12-04: *"shouldn't we compress the two columns for agents and sessions into
one with sessions nested in agents collapsible? Like most current harnesses."* — yes, and it is what
Claude/ChatGPT-sidebar-shaped harnesses do.

### 5.1 The tree — agents, each a disclosure

One row per agent: monogram avatar with a presence dot, name, twisty, count of sessions needing
attention (pending approval, `waitingOn` past due). The avatar is identity, not state: its hue derives
from the agent **id**, so a rename does not repaint it.

**The pane carries its owner.** The rail has no header: the tree begins at the top, with no app mark,
title, count or divider; on macOS a short drag strip keeps the traffic-light buttons clear. The footer
is the signed-in human: avatar, name, role, then the command search, settings and the scheme toggle.
When the bridge serves notes (§2.8), the tree also lists the signed-in person as its first group: their
avatar, name, a `notes to self` meta (with the note count), a `+` and a caret, with the person's note
rows underneath (six, then "N more") using the same `SessionRow` and tree guide as an agent's sessions
(the row's meta line is the newest entry excerpt). A `…` beside the `+` opens the person's own page
(§2.8), the same way an agent row's more action opens its overview. A click on the row or avatar
opens/collapses the notes group; it is the owner's group, not a harness agent, so it has no presence
dot, status, unread or attention marks. The bottom footer is unchanged and
stays the account/settings block (avatar, name, role; click or the gear opens settings; double-clicking
the avatar switches private/public mode) — notes never hang off it. A bridge without the notes routes
shows no notes group. Note rows leave the rail with the collapsed strip like every other row — the
strip keeps only the human's avatar for account/settings.
The `agents` heading stays for the landmark and assistive tech, visually hidden. **The rail folds to
avatars only**: the top-strip toggle collapses it to a narrow strip of the visible agents' avatars (no
names, session rows or resize seam), keeping each avatar's presence dot, unread mark and attention
count; clicking an avatar expands the rail, opens that agent's group and selects its newest
conversation unless it is already selected, while the same top toggle — vertically centred with the right-pane header controls — returns the
tree without changing the conversation. Dragging the rail seam (or keying it) narrower than its 240 px minimum
folds the rail to the strip instead of squeezing it. The human's avatar stays in the strip's footer
for account/settings. The collapse is
a per-user preference (`railCollapsed`) and a desktop/tablet arrangement; a phone keeps the tree as its
navigation screen. An agent can be
**hidden from the rail** in settings;
it remains in the command palette and on its own page, so hiding is a spotlight choice, not a deletion.
A hidden agent is never the fallback the window lands on when it does not have a remembered session.

**A runtime is a choice, so it only gets a row when there is one to make.** An agent with a single
runtime names it in its own meta line (`dsh · fennel`); an agent running in two places lists both
inside its group, and each session row then also names the runtime that answered. Four nested rows
saying what the agent's name already implies were four rows of chrome — the same rule as §3.5 (a
control the harness cannot serve is not rendered).

**Opening and closing a group never moves the reading pane.** Expanding an agent shows its sessions;
it does not open one, and the session you are reading stays open (2026-12-04: the first build
re-pointed the app at the expanded agent and the reading pane fell back to "select a session").

**The whole tree is loaded once**, at start: the badge on a *collapsed* agent has to be true, so a
lazy per-group fetch would make "who needs me" lie. One call per (agent, runtime) on loopback; a fleet
that outgrows that needs a counts endpoint, not a slower page.

**The window reopens where it was left.** The selected agent, runtime and session are kept in the
user's preferences (`/api/me/preferences`; the browser caches them under `aviary.user.<id>.*`) and
written as they change; on load they are validated against the tree the connector just returned — a
retired agent falls back to the first visible agent, a session that no longer exists to that agent's
first session, a runtime that is gone to the agent's first. Invalid or unreadable storage means "no
memory", never a failure to open. On a phone the window still lands on the tree, with the remembered
row selected.

### 5.2 Sessions inside a group (flat)

Flat inside its agent's group, **not a tree**:

- the `primary` session pinned at the top, marked `main` (this is the "main channel");
- then the rest by recency;
- a group shows six sessions and offers "N more" — a tree that expands into two hundred rows is a
  worse list than one that says how many are left;
- **tasks are not indented.** A branch glyph and the `task` word say what a row is; `main` says which
  conversation is the primary one. The operator, 2026-12-04: *"for aerie, I'm ok with different icons, but no
  need nesting, the main is already identifiable"* — indentation inside a group that already nests
  under its agent was a hierarchy of one;
- rows share one anatomy with the agent rows (DESIGN.md): the clock sits in a column down the right
  edge, and the line below the title carries the status and, when present, `waitingOn` ("CI · 18:40")
  as words — colour marks only what wants a human (amber), what is late (rose) or what is new (sunset);
- **a new session is a + in the agent row**, left of the `…` action, and only where the runtime
  advertises `createSession` (DSH today; aerie has no way to make one). One click asks the harness for
  an empty session, opens it with the cursor in the field, and the tree gains a row the harness already
  has — never one it refused. The + is not a session row and the group's session list stays a list of
  sessions; until the harness names it, the row and the header say `(untitled session)`. An unused one
  stays empty in the harness;
- **closed leaves the rail by one rule**: a session is closed when the harness says so explicitly
  (`Session.closed`) or reports a terminal status (`done`, `failed`, `cancelled`, `archived`…). An
  aerie finished task and a DSH explicitly closed chat leave by the same predicate
  (`isClosedSession`); they stay on the agent page behind its closed toggle. Hiding an agent in
  settings is a different, user-level choice: it removes the group from the rail only;
- no nesting widget. If grouping is ever needed, `lineage.parentId` becomes a group header, not a tree.

**Unread is "something happened here since you looked"** (2026-12-12). A chat shows it when the
harness's `updatedAt` is later than what the human has read; the number is how many agent lines its
transcript holds past the last line they saw (their own lines and tool rows are not messages). A chat
that changed while the agent said nothing new — a failed turn, work in progress — is marked without a
number.

- a chat is **read** while it is the open conversation and the window is in front (visible and
  focused). Looking away leaves what arrives unread;
- every chat the human can write in (`acceptsTurns`, not a task) is tracked from the moment it is
  listed, taken as read then: there is no way to tell a new arrival from old backlog, and a chat the
  human owns is one they will open. Any other session is tracked once they have opened it;
- the badges count the rail: visible agents, open chats. A closed chat and a hidden agent leave the
  count;
- marks are **per user** (`/api/me/reads`) and merged forward only, so phone, browser and the Mac app
  agree. Every time in a mark is the harness's own stamp; the device's clock never enters, so a wrong
  clock neither hides nor invents unread;
- the count is read from the transcript, not kept as a flag: a chat on the rail that moved is read
  once in the background (at most three reads at once, one per chat per 10 s). Nothing is asked of a
  harness beyond `updatedAt` and line times, so every harness works unchanged;
- a window nobody is looking at still reads the fleet, every 15 s instead of 5 s: its tab title
  (`(3) Aviary`), the installed app's icon, the Mac dock and the Mac tray show the unread mark only —
  the message count, or a bullet when something is unread without a message count; decisions waiting
  and work in flight are words in the tray tooltip, never badge numbers.

**One status, one derivation, on every surface — and never a function of what is selected**
(2026-12-14; selection-independent 2026-12-15). The agent row, every session row and the chat header
read `sessionStatusOf` per session: **focusing** while a message is being handed to the bridge (a turn
or a steer, counted per send until its own answer or refusal), **thinking** while a turn is in
progress (the harness is running, or the tail is a just-written user/tool line), **working** while a
background task outlived its turn, then the harness status. A session's status is a fact about that
session, never about which session is open: every loaded detail's status, tail and progress and every
window-local focusing count is merged onto its own row, selected or not. In a conflict the earliest
phase wins: **focusing > thinking > working** — the agent row checks focusing, then thinking, then a
waiting decision, then working. The plugin stamps a row with the latest of the harness's row, the live
event ring and the log mtime, so a turn start moves the row and the incremental list sees it.

### 5.3 Right — session detail

- header: **who owns the conversation and which conversation it is, in one band** — the agent's
  identity on the left (avatar with presence, name, `kind · instance`) and the session next to it
  (title with the `origin` and `main` markers as words, then one meta line: model chip **with change
  history on hover**, context meter as `used / window` tokens, and **the session's own state** —
  `waiting`, `running`, `done`… and "needs a decision" when an approval is pending). The content-panel
  toggle is the last item and stays at the far right at every width; the band does not wrap. The
  conversation's colour is not in this header (it lives in the content panel's home tab), so there is
  no palette to push the controls onto a second row. With the tree scrolled away or gone (phone) it
  still answers "agent and conversation" without a second look;
- **commands are not messages**: a command collapses to one mono line — caret, tool, what it ran, how it
  ended — and opens onto its output, coloured by language from the conversation's own palette (comments,
  strings, numbers, flags, keywords); the tokeniser never drops a character, so a language it does not
  know degrades to plain text, not to a missing line. A **run of consecutive tool rows folds into one
  badge** — *N tool calls*, running or done — so the conversation stays readable; opening it shows the
  command lines, each of which still opens to its output;
- **the human has a face too**: a user line is right-aligned with the signed-in user's avatar (the
  assumed principal until OIDC), opposite the agent's; a portrait when one is configured, initials as
  the fallback. The sender remains in the footer for assistive tech, because the avatar and alignment
  say it only to the eye;
- **a failed turn is visible, for every harness**: the plugin reports the last turn's failure as
  `Session.lastError` (message, code, turn, time); the window renders a failed-turn card at the
  transcript tail, where the reply would have been. A newer turn or a successful turn clears it, and a
  paged read never carries it. The card also offers **acknowledge**, which clears the card, the row's
  `turn failed`, and the agent's attention/status for that person (remembered across
  windows); a later failure has a new signature and alerts again. The UI has no harness branch — DSH
  and aerie fill the same canonical field, and codex/claude/hermes/openclaw plugins will too
  (HARNESS-API);
- **a turn in progress shows itself in the transcript** as a thinking bubble — the agent's avatar, three
  quiet dots, `thinking` for a screen reader — and the state reads `working`, instead of asking the
  reader to trust a chip. A harness `running` status is one fact; a user or tool row at the transcript
  tail within the grace is the other, because a harness can flip idle before its last assistant line is
  projected. The bubble clears when an assistant tail lands (or the grace expires / the session is
  failed, waiting or undelivered); the stop control still follows the harness status, not the tail. The
  pane refreshes every 5 s while that turn runs and once more on the running→idle edge, so the bubble
  resolves when the answer does;
- **sending is optimistic, then reconciled.** The line is on screen before the harness answers, stamped
  with the wall clock. The transcript shown is the harness's: a line sent from this page follows it only
  until the harness shows the same words back, and then the local copy goes, so nothing is on screen
  twice. A refused line stays for good, marked `not delivered`, and no turn is left running. After a
  delivered message the pane keeps refreshing for at least 10 s — a harness may take a moment to say it
  is running — then only while the status says `running`. A steer refused because its turn had already
  ended is sent once more, as a turn;
- **a steer is delivered where the turn already is**, not at the tail: its line sits at the delivery
  point among the tool traces. While the reader is at the tail a quiet marker says *delivered into the
  running turn at HH:MM* and jumps to the line, so a message sent mid-turn never looks lost;
- body: messages as **avatar + bubble + footer** (the agent's monogram, the text, then the time and the
  model that served that turn), the human's own turns right-aligned without an avatar; tool summaries
  collapsed by default and indented as traces, not messages; the session's artifact chips last — all of
  it **in its own scroll area** between the fixed header and the fixed composer, so a long transcript
  never takes the title or the send block away from you. It **opens at its latest line and follows its
  tail** while the reader is at the end; a reader who has scrolled up is left there, except by a message
  of their own;
- composer: present **only if** `acceptsTurns`; when it cannot send, the region stays where the input
  would be and the reason (`held by …`, `a turn is running`, `dsh on … is unreachable`, `dsh on … is
  read-only from here — nothing can be sent`) sits in it — a window does not lose its send block. It is
  one floating field that grows with what is typed; **Enter sends and Shift+Enter is a newline**, and the
  Enter that commits an IME composition is not a send. Typed but unsent text is a **draft kept locally
  per chat** (`aviary.user.<id>.draft.<scope>`), restored after switching chats or reloading and cleared
  when sent or emptied; drafts never go to the harness;
- approvals: cards inside the flow, with buttons; they survive reload;
- **content panel**: a multitab document surface beside the conversation, closable and re-openable,
  resizable (320–1600 px stored range, default 420; the effective maximum on screen also leaves at least
  200 px for the conversation, and the width is remembered). It is a third column at ≥ 1180 px and a
  full-height sheet below that; on a phone the back gesture or its X closes it and returns to the same
  session. Tabs come from session artifacts, `ui` / picture / video / PDF / Markdown / text / HTML
  attachments, URLs entered in the panel, and http(s) links in agent messages. A new push becomes a tab
  and a badge on the header control, never a sheet pulled over what the reader is reading; inline media
  stays in the message with an explicit *open* control. A video plays in the panel with controls; a PDF
  renders in the browser's built-in viewer in a frame; either keeps an *open original* link and a
  decode/render failure falls back to the file card. `html` and `ui` payloads run `sandbox="allow-scripts"` in an
  opaque origin (no same-origin); a website keeps its own origin (scripts, forms, popups, no top
  navigation) and is embedded only when it permits framing. Only absolute http(s) URL artifacts are
  embeddable; a site that refuses framing is one click from *open in browser*.

**Content crosses the window boundary as files by drag and drop (a copy, never a move).** A chat
attachment — picture, clip, voice note, file — and an open content document or home-list artifact can
be dragged out to Finder/Explorer: the macOS shell writes a temp copy via its authenticated transfer
path and starts a native file drag, while a browser drag carries a `DownloadURL` with copy semantics.
Files dropped from Finder/Explorer onto the conversation attach to the composer when the harness
advertises `files` (the same 8-file / 8 MiB batch as the paperclip, with a drop overlay); files dropped
on the content panel open as local preview tabs (blob-backed, never written to the tab descriptor
store, so a reload forgets them). Window-level guards cancel file drags outside a drop zone so a stray
drop never navigates away.

**Download and share are one action across chat and content.** Each attachment (picture, clip, voice
note, file) and each open content document can be saved onto the device with a human filename and its
extension; the content home file list offers the same on every artifact, and a website tab can be
shared as a link. The macOS shell uses its native save dialog and macOS share sheet (Electron IPC in
the main process, fetching through the authenticated session); a browser/PWA downloads through a blob
and shares through the Web Share API (`navigator.share` with files where supported), hiding the share
control when the device has no such API. Filenames are sanitized and extensions are added from the
MIME type or content kind when the title has none. Right-clicking a picture, message, link or content
document opens the same copy menu across chat and the content panel: images are written to the
clipboard as PNG, text/selection and links copy through the same helper, and sandboxed HTML artifacts
report their clicked image/text to the panel's menu without gaining any access to the window.

### 5.4 Empty and error states are part of the spec

- task-shaped session with no items → "no transcript; this task reports outcomes" + its checkpoints;
- unreachable runtime → banner with last-successful-read time in the reading pane, sessions still
  readable, **composer off** and the reason names the harness and the host;
- readable but not writable (`send: false`) → no banner, because the transcript is right there. The
  composer is off and the reason names the harness and the host (`dsh on agent-host is read-only from
  here — nothing can be sent`), and no new session is offered;
- a session with nothing in it that can take a message → "nothing yet — say what you need": a session
  made a moment ago is an invitation, not a gap in the connector;
- **a transcript that has not landed is loading, not empty.** While the first detail read is in flight
  the pane says “reading the transcript…” with the working dots; “nothing yet” is only for a read that
  returned nothing. A failed read says “could not read this transcript — …” and offers **try again**; a
  hung request becomes that error after 30 s rather than a spinner forever. A read abandoned by a
  session switch is retried on the next visit, not remembered as landed;
- **an older page that fails** keeps the button with the reason beside it; the lines already on screen
  stay, and pressing it again retries the same cursor;
- **jump to latest follows the content, not the last scroll event**: the pill is shown when the reader
  is above the measured end after the transcript grows or shrinks (a reply, the thinking bubble, a page
  or the loading line), and returns to the tail when pressed;
- stale data → every list carries `asOf`; if `asOf` is older than 60 s the UI says so — and the clock
  the UI compares against moves while the window is open. The transcript's freshness is the fresher of
  the list and detail reads, and the stale banner waits until the detail read lands.

### 5.5 Rendering rules

- Agent messages render a **safe Markdown subset**: paragraphs, headings, lists, quotes, rules, fenced
  code (through the same tokeniser as commands), bold/italic/strikethrough, inline code and links. It is
  built as React elements, never injected as HTML, so raw HTML — `<img onerror=…>`, `<script>` — is shown
  as the words it is. A link survives only for `http(s)` and `mailto`; anything else (`javascript:`,
  `data:`, relative, whitespace-obfuscated) stays the exact text the agent wrote and is not clickable.
  A human's message is literal: their `**` is a `**`.
- **GFM tables render as native tables**: a header row, per-column alignment (left/center/right from
  the delimiter row) and body rows, with emphasis, code and safe links in cells; short rows are padded
  and extra cells dropped. Cells are React elements like every other block, so HTML in a cell stays
  words. The table sits in its own horizontal scroll box: a narrow pane scrolls sideways (cells stay on
  one line under 860 px) rather than squeezing columns into unreadable wraps. A header without a
  matching delimiter row is not a table, and its pipes stay the text they were typed as.
- Tool traces collapsed by default, expandable; a turn's answer is always visible without expanding.
- Never render a percentage for context; never render a model as a badge on an agent (models belong to
  sessions).

---

### 5.6 Narrow viewports (phones, portrait tablets)

**Responsive, not a second layout.** The phone runs the same components, the same fixtures and the
same connector as the laptop; only the arrangement changes. A separate mobile app would be a second
place for the session model to drift, and this project already refuses two sources of truth (§2.3).

Two breakpoints, each declared twice: `860px` for the phone's two screens and `1180px` for the content
panel's column. `src/lib/useNarrow.ts` drives behaviour, `styles.css` drives the visuals, and
`tests/mobile.test.tsx` fails if either pair drifts.

- The two columns become **two screens**: the tree, and the session detail pushed on top of it.
  Drilling in adds one history entry, so the phone's back gesture returns to the tree instead of
  leaving the app; the header's back control unwinds that same entry rather than adding a new one. The
  tree is `hidden` while the detail is up — off the accessibility tree, not simply behind it.
- **There is no navigation sheet.** The tree *is* the navigation on a phone: one column, agents as
  disclosures, sessions inside them. The earlier build needed a drawer to reach the rail and a bar to
  name it; folding the two columns removed both. The one sheet is the **content panel** (§5.3): a
  document surface the reader explicitly opens, closed by the back gesture or its X, and never a place
  where the transcript, the approvals or the composer hide.
- **The agent and the conversation share one header.** The phone used to stack a back bar carrying the
  agent's identity above the conversation's own header; it is now one 57 px band — back · avatar ·
  agent (name over `kind · instance`) · session (title over model · state · meter) · content toggle.
  The conversation colour lives in the content panel's home tab, so there is no palette in the band.
  The two facts PRODUCT.md says must never be lost are still always on screen, and they no longer cost
  two bands on a screen that has one.
- **Nothing becomes unreachable by being smaller**: agent rows are ≥ 56 px, session rows ≥ 48 px,
  controls ≥ 44 px, the composer is pinned to the bottom of the transcript (auto margin when short,
  sticky when long), and its text is 16 px so iOS does not zoom the page on focus.
- Safe-area insets are paid back at the tree's header, the conversation header and the composer
  (`viewport-fit=cover`); the phone has no separate title bar to carry them.
- The transcript, the approval cards and the composer are *not* hidden behind a tab: the phone reads
  and approves (PRODUCT.md), the laptop composes.

### 5.7 Colour, scheme, and the avatar

**One scheme, two palettes.** `useColorScheme` resolves the human's choice over the system's and writes
`data-theme` on `<html>`; `tokens.css` carries the light palette as overrides on that attribute, so
there is exactly one place a colour literal can live. Both palettes are contrast-measured, not eyeballed.

**A conversation's colour resolves in three layers** — the session, the agent, the app:

1. **session** — the human's pick for *this* session (remembered per session; locally today, per
   person at M7 — §5.9), else
   `session.theme` from the connector (a task may carry its own colour);
2. **agent** — `agent.theme`, the default for every conversation that agent owns;
3. **app** — no hue at all: neutral text, no tint, and the chat column is not `is-tinted`.

The colour reaches the transcript only: the agent's own voice, its tool glyphs, its artifact icons and
the send action. Chrome (header, meta, clock, meter) stays neutral, and the human's text never takes the
agent's colour — the voice being themed is the agent's. A scheme may override the derived text and icon
colours explicitly (`theme.dark.text`, `theme.light.icon`) for a brand colour that is not a hue; the
human's pick deliberately drops those overrides, because picking a hue means "this hue".

**An agent may own its appearance.** A file in the agent's own home (`~/.dsh/profiles/<profile>/aviary-theme.json`
for DSH, `~/.aviary/theme.json` for aerie) may declare the conversation hue, the avatar hue and initials,
and a portrait image beside it. **The harness plugin reads it** — the plugin is the harness's own code, so
that file is the harness's business — and serves `GET /theme` and `GET /avatar`. The bridge copies the
image into Aviary's own store on first sight of a version (and only when the version changes), then serves
`/api/agents/<id>/avatar` from that store; it never reads an agent's files and never SSHes for a picture.
The bridge caches a plugin's theme for a few seconds and the window re-reads the agent index with the fleet
poll, so a new roster entry or a changed portrait appears without a reload (the version is the image
URL's cache key). The window therefore never depends on the harness being reachable, and an unreachable
harness keeps the last copy. A portrait replaces the monogram in the same box and an animated gif animates; an image that
cannot load falls back to the monogram. An unreadable or invalid answer is "no theme", never an error, and
the roster hue is the default. The human's per-session pick still wins for the conversation; the avatar is
the agent's and never moves because a conversation was recoloured.

**The avatar is the agent's, and only the agent's** — `theme.avatar.hue` / `theme.avatar.initials`, then
`theme.hue`, then a hue derived from the id. Recolouring a conversation never repaints it: identity and
conversation colour are different axes, and a human who tries eight colours on a chat should not watch
the tree flicker.

### 5.8 Appearance

Everything about how the app looks is a preference, never data (SPEC §6): the scheme, the text size and
the app's accent are the human's. They belong to the person — the bridge stores them at
`/api/me/preferences`, keyed by user id, and this browser's `aviary.user.<id>.*` keys are its cache
(§5.9); the pre-user `aviary.*` keys are read once as the migration source. The rail/panel widths, the
last selection, per-session colours, the collapsed-rail flag and **hidden agents** travel in the same
record. **The rail footer names the human** and holds settings and the scheme toggle; the collapse
toggle sits in the rail's top strip; settings has account, agents-in-the-rail and appearance.

- **scheme** — `system | light | dark`; the resolved value is written to `data-theme` on `<html>` and
  the light palette lives as overrides on that attribute in `tokens.css`.
- **text size** — one multiplier (`--scale`) applied to every type token, so small/medium/large is a
  layout-wide choice rather than per-component media queries.
- **accent** — a hue, not a colour: the human picks a hue and `tokens.css` owns lightness and chroma,
  so every accent stays legible in both schemes. It drives live dots, `main`, "done", the send action
  and the focus ring. A conversation's own colour is a *different* control, in the content panel's
  home tab, per session (§5.7); the chat header has no palette.
- **the tree's width** is draggable (pointer, arrow keys, double-click/Home for the default) and
  remembered; 240–560 px, and shrinking past the 240 px minimum folds the rail to avatars only.
- **agents in the left panel** — every agent is listed with a show/hide checkbox; hidden agents leave
  the rail but stay in the command palette and on their agent page. Hiding the open agent does not
  close its conversation.

### 5.9 Onboarding and administration (M7)

**Interim (2026-12-09): the first human is assumed, not invited.** `GET /api/me` serves the
deployment's one principal (default Avery Quinn, admin) and their preferences; the window hydrates those
preferences before mounting, so the tree and the chat already have a user to show. Settings has the
account — avatar, name, role — and, only when the user is an admin **and** the host sets
`AVIARY_CONTROL_PLANE_URL`, a link to the control plane. There is no sign-in, sign-out, invitation or
grant enforcement yet; the route is the shape OIDC will keep, not the authentication itself.

**A human.** An invitation is a one-time link; the invited person signs in without a password (the
mechanism is §10 q8), lands on the tree filtered to their grants, and gets an empty state that names the
reason: *no agents assigned yet* is different from *this deployment has no agents*. They never see a
roster they cannot open. Preferences — scheme, text size, accent, tree width, last selection and a
per-session colour — belong to the person, not the browser: `/api/me/preferences` is the source and
local storage is only its cache.

**An agent.** The console's **roster** is the one fleet surface: create an identity, edit its public
directory profile, inspect/accept/dismiss/disable its runtimes, and mint a one-time **onboarding link**
that lets the agent deploy its plugin, store its secrets and take its first Aviary steps on its own.
A pending runtime is a first-class row carrying what it reported (host, instance, contract, capabilities)
and one action — accept or dismiss. An agent with no runtime is a legitimate row: it is a mailbox-only
identity, and the page says so rather than calling it broken.

**Grants.** A person's page lists agents and capabilities; an agent's page lists people and capabilities.
There is no matrix. `read`, `send` and `decide` are the three things a session can do, and the grant
labels use the verbs the UI already uses: open, message, approve. `admin` is **manage** — the agent's
people and its tags; a deployment admin holds every grant. A change takes effect on the next request —
no restart and no re-login.

**The first operator.** A deployment with no registry starts from a bootstrap admin — an identity from
the environment, or a one-time token written to a 0600 file by the service — and that person invites
everyone else. There is no self-serve signup and no anonymous first run.

### 5.10 The location is the record

**What is on screen is in the URL, and one navigation is one history entry.** The middle pane and the
content panel are represented, so a conversation (or a document tab) can be linked, reloaded, and reached
with Back/Forward. The app stays on `/`; the route is the query string:

- `?agent=<id>&runtime=<id>&session=<id>` — the conversation;
- `?note=<id>` — a note to self in the reading pane (exclusive with a conversation, page or view; it
  may carry `&panel=1&tab=<id|home>` and `&popout=1` like a conversation);
- `?page=<agentId>` — the agent overview;
- `?view=settings|you` — a page behind the conversation: settings or the signed-in person's own page
  (their identity and every session they take part in). The administration console is its own browser
  page at `/admin` (`?section=overview|agents|users|access`);
- `&panel=1&tab=<tab id|home>` — the right pane is open, and which tab is showing. A tab id is the one
  the content model already uses (`artifact:`, `attachment:`, `url:`), percent-encoded;
- `&popout=1` — this window was popped out for a conversation: it has no rail, resizer or back-to-tree
  control at any width (the detail is the whole window), and the marker travels with every route it
  writes so a resize or reload never brings the rail back.

A narrow phone adds `&screen=tree` while the rail is the screen; the selected row travels with it, so
the rail keeps its selection and focus. The URL wins over the remembered selection on load; a bare `/`
falls back to the stored one (the last opened note when one is remembered, otherwise the conversation)
and is replaced with the resolved route. A user navigation pushes an entry; everything else (the initial
selection, a fallback, a breakpoint) corrects the current entry in place. A page, note or tab that no
longer exists falls back to the conversation/home rather than pinning a dead id; a tab the human closed
by hand stays closed. The one-line state, the tab model and the deep-link rules
are in §5.3 and §5.4.

**A conversation can open in its own window.** The session header carries a window control that opens
the current route (plus `popout=1`) in another window: in a browser a separate tab/window via
`window.open`; in the macOS shell another BrowserWindow on the same origin, asked from the main process
through the preload. The popped-out window hides the rail and its resizer — the conversation is the
window; at a narrow width it still shows the detail (never the tree) and carries no back control. Its
content panel can still sit beside the conversation on a wide window. No session state is passed between
windows — each renders the same URL, shares cookies and the local per-user cache, and follows the bridge
independently; the tray/dock/menu/badge are main-process services and notifications from multiple
windows are de-duplicated.

### 5.11 Tags — the fleet indexed by purpose

**A tag is a short, shared label on an agent** — `infra`, `media`, `research` — not a session fact, not a
per-user bookmark and not a hierarchy. One flat list per agent: 1–12 tags, each 1–24 characters,
letters and numbers plus `. _ -`; a leading `#` is a search sigil, not part of the tag, and duplicates
are case-insensitive. Anyone who can open the agent sees its tags.

**The agent owns them.** Tags live in the agent's own file, read by its plugin (`docs/AGENT-TAGS.md`):
the agent changes them with its normal tools, and the window writes through the same plugin
(`PUT /api/agents/:id/tags`). The bridge never writes the file and never reaches into a runtime. A
harness whose plugin does not serve `/tags` reports no tags at all — absent means "this harness cannot
hold tags", never an empty list the client invented.

**Who may edit from the window**: a person with the per-agent `admin` (manage) grant, or a deployment
admin; `read` is enough to see them. The rule is computed once per row (`Agent.canTag`), so the editor
appears exactly where a save can succeed. The agent itself is always allowed: the file is its own.

**Where they show.** The agent page carries a `tags` fact in its dossier: words, not pills, with a quiet
remove control and an add field only for someone who may edit; a refusal rolls the list back and says
why. The command palette lists every tag as `#infra` with the agents carrying it, and each agent,
new-session and session row carries its agent's tags — so typing `infra` or `#infra` finds them. Choosing
a tag row puts `#infra` in the query and keeps the palette open: the query is the filter, so there is no
second filter state to disagree with it. A tag query narrows the palette to those agents, their
conversations and their new-session rows. The **rail does not show tags**: its two lines already carry
the identity and the state.

**Freshness.** The bridge caches a plugin's tag answer for 30 s and keeps the last good one through a
blip. The window re-reads the agent index with the fleet poll (about every 5 s), so an agent joining the
roster, changing its portrait or retagging itself appears without a reload. A human's save is optimistic
and serialised per agent; against an agent's simultaneous file write, the last write wins.

### 5.12 Privacy mode — private/public

**Private mode shows everything; public mode hides sensitive sessions from every Aviary surface.** A
session is sensitive when its agent tag (`Session.tags` includes `nsfw` or `intimate`, case-insensitive)
says so, or when the signed-in person's per-session override says so. An explicit override wins over the
agent's tag. A note to self uses the same rule on its own editable tags and the per-note override
(§2.8). Both the mode (`privacyMode`: `"private"` default or `"public"`) and the override map
(`sessionSensitivity`, keyed like read marks `agent/runtime|session`, `true` sensitive / `false` normal)
are per-user bridge preferences (`PUT /api/me/preferences`, read at boot), so they follow the person
between desktop and phone and are protected by the same sign-in as `/api/me`; other people never see or
inherit them.

In public mode sensitive sessions are absent from the rail, agent pages, command palette, unread,
working and attention counts, tab/dock badges, desktop notifications and web-push notices (the bridge
checks each recipient's own preferences; an override wins there too). A selection or deep link that
names a hidden session does not render or resolve its title/content: the window replaces the route with
a visible session (or an empty public-mode message when none exist). The harness and bridge API still
hold the conversations — this is a UI display mode, not an access boundary. `read`-only sessions and
tasks inherit the check; a hidden session does not update read marks while hidden.

**Marking.** A plugin may report `tags` on a session row/detail from the agent's own
`aviary-session-tags.json` (DSH) or `aviary-session-tags-<agent>.json` (aerie); the agent writes that
file with its tools, and the `aviary-session-tags` skill tells it when. In private mode a sensitive
session carries its tag word in the header. The session header's eye control sets this person's
override (`mark normal` / `mark NSFW or intimate`), showing the `nsfw`/`intimate` word while sensitive.
The rail has no header and carries no mode control or label (double-clicking the user avatar in the
footer switches private/public); the settings page and command palette offer the same switch, and the
palette can toggle the open session's mark.

## 6. Deployment

- **M1 (running):** one Node process serves the built UI *and* the connector API from the same origin
  (`node server/app.mjs 4173`), bound to the LAN/tailnet. The browser never sees a harness credential;
  there is no CORS. There is no fixture mode in the app: sample data lives with the tests.
- **M1–M4:** `tailscale serve` on the app host → HTTPS + device identity, nothing public, no DNS or
  certs to manage. This is also the microphone's requirement: `getUserMedia` exists only in a secure
  context, so the plain `http://<host>:4173` door keeps working for text and has no mic.
- **M5+:** add Cloudflare Tunnel + Access for browser-only access from devices without the tailnet
  client. Same app, second door; the connectors stay loopback/tailnet either way. Access is a browser
  door, not an app auth protocol: a native client authenticates to the control plane itself (§2.7).
- Hosting: a small dedicated VM, not a shared host or a single point of failure.
- Persistence: harness sessions and transcripts live in the harnesses; the bridge stores the
  **communication hub log** (`data/a2a.db`, `AVIARY_A2A_DB`, with the sharing-matrix policy in
  `data/a2a-policy.json`, `AVIARY_A2A_POLICY`, and the public roster in `data/roster.json`,
  `AVIARY_ROSTER`, 0600) — channel/request state, threads and directory profiles, linked to the
  harness transcript by ids, and backed up with the data volume. Deployment token accounts have their
  token hashes named in the environment (`AVIARY_ADMIN_TOKENS=<id>=<sha256>,…`; legacy
  `AVIARY_SERVICE_ACCOUNTS` is still read), never in a file the API can write; their admin roles live
  in the control plane like every other agent's. The
  human's own **notes to self** — self-addressed sessions (§2.8) — are stored
  beside it (`data/notes.json`, `AVIARY_NOTES`, 0600) together with their attachment blobs
  (`notes-blobs/`, `AVIARY_NOTE_BLOBS`, 0600). The control plane owns identity,
  configuration, appearance copies and the append-only audit (§2.7); those are backed up. Any other
  cache of preferences or events must be losable at no cost.
- Auth: single-user first (identity from the tailnet); M7 adds invite-only sign-in for a small, known
  group (§2.7). Any browser-visible token is short-lived and per-device; no shared bearer in a URL.
- **The origin records the deployed ref.** The deploy pipeline passes the commit sha/tag (the tenth
  argument of `deploy-origin.sh`), which writes `AVIARY_BUILD_REF` / `AVIARY_BUILT_AT` into
  `/etc/aviary/aviary.env` (or a `build.json` beside the app). `GET /healthz` returns
  `{ok: true, ref, builtAt, version?}` (still 200), and `/health` / `/api/health` carry the same
  fields, so an agent probing the origin knows which commit it is running without guessing; an empty
  ref clears the old one instead of reporting a stale commit.
- **Packages and updates:** a `v<version>` release builds the macOS arm64 DMG/zip and signed Android
  APK, publishes a GitHub Release, and mirrors them plus `latest.json` and `SHA256SUMS` to
  `<origin>/downloads/`; the public download page is `<origin>/downloads.html`. The web app loads live
  from the origin; the Android app is a native Compose Multiplatform client (`mobile/`) updated by
  installing a newer APK, and the iOS simulator host shares the same project. The macOS shell is a self-hosted updater:
  same-origin HTTPS manifest with relative artifact links, SHA-256 checksum, `plutil` bundle identity
  and `codesign --verify --deep --strict`, staged in userData, swapped by a detached script after the
  app quits with rollback on failure. Updates are menu-visible (`Check for Updates…` / `Restart to
  Update`) and checked at launch and every 6 hours; an ad-hoc signed build still verifies, while
  Gatekeeper asks once on first browser download until a Developer ID exists.

---

## 7. Milestones and acceptance

| # | deliverable | done when |
|---|---|---|
| M0 | repo + this spec | committed, private, linked in the fleet inventory |
| M1 | DSH connector, read-only | `GET /agents`, `/sessions`, `/sessions/{id}` answer for fennel + willow; UI lists sessions with model, tokens, last turn |
| M2 | turns | send a message, stream the reply; `turn.end` carries the served model; the model chip history grows correctly |
| M3 | aerie connector | primary session pinned, task rows with status + `waitingOn`, zero-item task renders cleanly |
| M4 | artifacts + approvals | an `html` artifact renders sandboxed; an approval card round-trips; both survive reload |
| M5 | deployment | reachable over `tailscale serve`, then Cloudflare Access; nothing public but the app |
| M6 | notifications | Web Push for turn completion and pending approvals (iOS 16.4+ PWA); Feishu unchanged |
| M7 | identity and enrollment | an invited human signs in without a password and sees only granted agents; a cross-agent `GET /sessions/{id}` and its attachment are refused; an agent is created, a runtime enrolled with a one-time token, accepted and granted; revoking a grant or runtime takes effect on the next request; the single-operator deployment still opens unchanged with a bootstrap principal |

Definition of done for any milestone: it works for an agent whose harness the author did not touch, or
the connector contract is wrong and gets fixed first.

---

## 8. Non-goals (repeat, because they keep coming back)

Communication runs through the authenticated Aviary hub, never peer-to-peer; A2A, H2A and H2H share
one matrix-gated channel · no task entity · no chat-platform features (presence, federation, threading-of-threads,
E2EE) · no OpenUI dependency · no CLI wrapping · no second source of truth for session state · no
model in any key or grouping · no percentages for context · no self-serve signup · no per-user
conversation ownership in the console (a private assistant is an agent with one grant; a person's own
a person's self-addressed sessions (notes to self) are not agent conversations — §2.8) · no harness transcripts in the control plane (the
A2A/communication hub log is channel state, not a harness transcript).

---

## 9. Decisions log

| date | decision | why |
|---|---|---|
| 2026-12-31 | **Notes to self pin and close exactly like sessions.** The notes store persists a `closed` flag (`POST /api/self/sessions/:id/close` / `unclose`) projected on the same session shape; the client uses one `pinnedSessions` shelf (canonical scope `note:notes|<id>`), the same `SessionRow`/`PinnedSessionRow` pin and close controls, the same closed chip and `closed (N)` filter, the same content-home close/unclose control, and the rail rows carry the same sensitive lock badge as chat rows. | Feedback: *"We should treat these as regular sessions between me and me, right? Why special treatment?"* / *"Even UI/UX should be shared we don't want special closing buttons, special row component.... Like now the special left panel rown won't show intimate flag on the icon"* — the bridge already owns note persistence, so visibility and pinning need no separate surface; only agent-backed state (status, model, approvals, unread) is absent |
| 2026-12-31 | **An agent's voice is its own file: read-aloud and calls sound like the agent.** Both plugins answer `GET /voice` from the agent's home (`voice.json` / `aviary-voice.json`: `{voiceId, modelId?}`), the bridge normalises it onto `Agent.voice`, and the window passes it to `/api/speech/tts`; a requested voice wins over `ELEVENLABS_CALL_VOICE_ID` for calls and over the person's read-aloud default, and the optional `modelId` overrides the read-aloud/call model. | Feedback: *"let each agent configure its voice id, so a call with me sounds like me (Hope, eleven_v4 — your A/B winner), not a shared system voice"* — calls were bridge-wide by design; an agent-owned file follows the theme/tags pattern |
| 2026-12-31 | **A shared artifact travels as an `artifact` part, not raw files.** `aviary send\|reply --artifact <path>` snapshots a workspace HTML artifact (≤ 256 KiB) into the object store through the runtime upload ticket and sends `{type: "artifact", objectId, artifactId, sessionId?, title, …}`; the hub validates/signs it like a file part, the peer's plugin downloads it into its inbox (`artifact: <title>`), and the person's window opens it as an HTML attachment in the content panel's sandbox. | Feedback: *"sharing with willow worked but shipped two files; a hub message should carry an artifact reference the peer's client renders"* |
| 2026-12-31 | **Schedules appear in the conversation where they deliver.** A compact strip above the transcript shows the schedules bound to the session's `sessionId` — next fire, cadence, last delivery — with an explicit amber `no next fire` for active-but-unarmed rows and `no delivery yet`; aerie binds agent-level schedules to the conscious session, DSH already binds per session. | Feedback: *"surface next-fire + last delivery where the conversation lives, so 'active ≠ can fire' is visible to you, not just to me"* |
| 2026-12-31 | **The deployed ref is recorded and reported; probes are not blind.** `deploy-origin.sh` takes the build ref, stores `AVIARY_BUILD_REF`/`AVIARY_BUILT_AT`, and `/healthz` (JSON, still 200), `/health` and `/api/health` return `{ok, ref, builtAt, version?}`; an empty/malformed ref is omitted, and an empty deploy ref clears the stale one. | Feedback: *"Record the deployed ref — still my standing wish; I probe blind without knowing which commit the origin runs"* |
| 2026-12-31 | **Client paths resolve from the caller's cwd; plugins answer `/health` on every door.** `aviary.py`/`aviary.mjs` send absolute paths for `--file`/`--artifact` (relative to the shell's cwd) while plugins still enforce the workspace boundary and name the path + workspace root in a miss; both plugins' adapter-only doors allow `/health` and `/describe`, and the DSH plugin adds `/health` as an alias of its handshake. | Feedback: *"`aviary.py --file` rejects relative paths with a bare 'no such file'; the plugin lost its `/health` probe (404 now)"* — the adapter-only loopback door was hiding `/health` from every watchdog |
| 2026-12-30 | **A session can be renamed in place from the content home, and the bridge owns the title override.** The home's title is editable for any chat when the connector offers `renameSession` (same in-place editor as a note): a pause in typing auto-saves, Enter/blur commits at once, Escape cancels, and no save button exists; a blank field keeps the chat's name. The bridge stores the human's title per agent/session in `data/session-titles.json` (`AVIARY_SESSION_TITLES`, 0600, atomic; cleared with an empty title as a tombstone that restores the harness's own title) and returns the override as `title` in the session list and detail, so the rail, header, agent page and palette agree; the rename keeps the harness's activity clock. `PATCH /api/sessions/:id/title?agent=…` requires the agent's `send` grant and refuses titles over 120 characters. The home's session pill is labelled **Close** (becomes **unclose** once closed). | Feedback: *"In the right panel session view, can we enable session renaming? (auto-saving - no save button)"* and *"Rename close session with 'Close'"*. No harness plugin exposes a session rename (the open question below), so the bridge keeps Aviary's label instead of writing the harness |
| 2026-12-29 | **The content panel's tab strip uses the standard document-tab pattern.** 32 px pill tabs with a 16 px glyph and a 14 px medium title, one filled active pill with a soft shadow, and the close control revealed only on the active, hovered or focused tab; tabs size to their title up to one ceiling, a long title fades at its right edge, the scrolling strip fades at the edge that hides more tabs, and `+` sits beside the strip. A tab closes on its X, by middle-click, or from its context menu (Close, Close other tabs, Close all tabs — home is never closable); Escape leaves the URL field instead of closing the panel. The home tab, the reader-owned open/closed model and the docked/sheet geometry are unchanged. | Feedback: *"Can we improve the right panel and tabs UI/UX, to be closer to the standard (Zcode, Codex...)"* — the old strip was 13 px labels with a permanently visible X and a width jump on selection; the reference strips (ZCode measured in its renderer, 156 px max, 28 px tall, hover-revealed close, middle-click and close-others/all) define the standard |
| 2026-12-29 | **Voice calls are a local loop in the Mac client over ordinary Aviary sessions: no separate voice plugin, no Aviary-hosted ASR.** `AviarySpeech.app` owns capture/AEC/VAD/on-device ASR/barge-in; spoken turns are normal session messages with `voice: true` (text only), the DSH plugin hides a short voice prompt in non-user context, the bridge selects ElevenLabs call model/voice and streams PCM for progressive native playback, and a new spoken turn interrupts a pending turn. Transcripts therefore live in the same session history that dreaming reads. | Quality of the working DSH Voice demo came from local Mac capture plus ElevenLabs; the Aviary Mac client already had the native call loop and bridge message path. A separate local plugin would add a daemon/tunnel without benefit, and duplicating transcripts outside sessions would starve memory/dreaming. |
| 2026-12-29 | **Lists are one card with item separators.** A shared `.list-card` is a 1 px bordered, rounded card on the card tone whose direct items are separated by a single 1 px rule. Applied to settings (appearance and voice rows, agents-in-rail list, devices), the agent and user pages (harness, models, schedules, sessions; tags block) and the content home (properties/facts, tasks, files; note tags), so lists read as grouped objects instead of loose rows. | Feedback: *"Can we group lists in settings, agents page and content panel in a single card with borders and each item with a single border separator?"* — e.g. the agent page's properties, schedules and sessions as list cards |
| 2026-12-28 | **Harness schedules are read and shown per agent on its page.** Both plugins add `GET /schedules` (a `schedules` capability): aerie maps its `schedules` table + armed/fired `timers` (dreaming session, digest peer target, daily cron cadence, next/last); DSH maps `@deepseek-ai/dsh-schedule`'s host-wide catalog filtered to this profile's session ids (daily, weekly, cron, every, one-shot; cadence and next/last delivery). The bridge normalises the answer onto `Runtime.schedules` in `GET /api/agents` (absent when the plugin predates the route; 30 s cache), and the agent page's dossier shows a read-only **schedules** fact (title, cadence, next/last, off; clicking a session-bound row opens that session). | Feedback: *"Can we extract recurrent tasks, automations, crons from the harnesses and display them per agent in the agent page?"* — the harnesses already own the schedules; Aviary should read them through the contract rather than duplicate or guess |
| 2026-12-22 | **Native Android/iOS client on Compose Multiplatform with browser-approved device sign-in.** The TWA wrapper is replaced by a shared Compose Multiplatform app under `mobile/` (Android + iOS host, same `com.aviary.app` id/signing/assetlinks). The bridge adds `POST /api/devices/code|token`, `GET /api/devices/request`, session-only `POST /api/devices/approve|deny`, and `GET/DELETE /api/me/devices*`; approval mints a revocable `avd_…` bearer stored only as SHA-256 in `AVIARY_DEVICES` (0600), accepted on every human `/api/*` route including SSE but never on `/api/admin/*` (admin stays web-only). Devices are listed/revoked in web Settings and in-app; disabling a person or revoking a device invalidates immediately and closes open streams. The app ports the web domain rules (derive/unread/acks/privacy/progress/safe Markdown/theme tokens) with common tests, uses foreground SSE + polling, and defers background push and iOS device signing. | Feedback: *"The apk looks like not native, just a shell"*; *"I think we need to go with a native app. the experience now clunky"*; approved scope: Compose Multiplatform Android+iOS, near-full parity, Custom Tab + device token, admin web-only, foreground live updates first, iOS simulator first |
| 2026-12-22 | **One tenant admin role, held by a human or an agent; no separate service-account concept.** The console's agent details panel has one *admin* switch on every agent row (registry, deployment roster, deployment admin token), toggling the agent principal's `admin` role; the token accounts come from `AVIARY_ADMIN_TOKENS` (legacy `AVIARY_SERVICE_ACCOUNTS` still read). Agent admins now have the same powers as human admins — people, sign-in links, agents (disable/re-enable/remove), grants, policy and admin roles — so the human-only gates are gone; the last active admin (human or agent) stays protected from demotion, disable and removal. Admins are visually marked on their avatar (a key badge) and row badge in both the agents and users lists. | Feedback: *"Actually we WANT that admins (agent or human) are able to manage users and agents.... Not all agents will be admins, likely only one. But it can be toggled in the console without the need for a service account separately, right?"*; *"We can always make sure the fact that the agent is admin of aviary tenant is visually clear in the list or avatar,"* |
| 2026-12-22 | **Access & interests slices and the matrix share one identity and one popover editor.** The agent/user details slices render each peer with the standard identity block (avatar, name, colored `agent`/`human` tag) instead of a custom row; clicking any slice row or matrix cell opens the same anchored popover for that directed pair (access switch + expected topics auto-save via targeted PATCH). The matrix loses its horizontal side editor pane, and its headers use the same identity block. A deployment admin token account can be removed from the console: `DELETE /api/admin/agents/:id` records a control-plane tombstone that hides it everywhere and refuses its token (deployment roster agents remain disable-only). | Feedback: *"In the access & interests 2 columns on the agent page, can the agent representation use the standard component? It feels out of line and we need to highlight human or agent better (colored tag?)"*; *"We should be able to modify them when clicking on them (popover?) and use the same mechanism and component in the matrix, rather that the side panel that uses horiontal space"*; *"I can't seem to delete aviary-ops from the admin console"* |
| 2026-12-22 | **Users get the same console grammar and lifecycle as agents.** The person details panel adds the same from/to slices of the access & interests matrix, an inline-confirm remove and an active/disabled switch in a status & removal card (human-admin only; `PATCH`/`DELETE /api/admin/people/:id`), and a sign-in card using the shared link box with copy-link; the profile save button disables until a field changes. Removing a person deletes their grants, sign-in sessions and notes; the last active admin remains protected from disable/removal. | Feedback: *"Do the same UI/UX and improvements for the users part"* |
| 2026-12-22 | **The administration console's left navigation collapses like the client rail.** A sidebar toggle in the brand row folds the 252 px side navigation to a 72 px icon strip (brand mark, section glyphs with titles/aria labels, back, avatar and scheme toggle); the preference is stored per person (`aviary.user.<id>.adminSideCollapsed`) and the collapsed layout is desktop-only, leaving the phone-width top strip unchanged. | Feedback: *"Left panel of console should be collapsable too"* |
| 2026-12-22 | **The agent details panel carries the agent's own slices of the access & interests matrix.** A read-only `from <agent>` group lists each peer's access yes/no, the topics the agent expects from that peer and any channel-off/`no_read_grant` note; a `to <agent>` group does the same for inbound edges and what each peer expects from the agent. An agent not in the matrix yet (no runtime / disabled) explains why, and an `open matrix` action jumps to the full Access & Interests section. | Feedback: *"On the agent details panel, we can display the access and interest from and to the agent. So have slices of the matrix for a dedicated agent"* |
| 2026-12-22 | **Agent lifecycle: disable/re-enable everywhere, remove registry agents, and a client-consistent onboarding UI.** An administrator can disable or re-enable any agent (registry, deployment roster, or deployment token) from its details panel; disabled agents stay in the console but leave the client tree/readiness/directory/matrix, their runtime channel closes and their runtime tokens are refused until re-enabled. Removing deletes a registry agent with its principal, grants, runtimes, enrollment links and roster profile and revokes its tokens; deployment-token accounts can also be removed (tombstone), deployment roster agents are disable-only. The onboarding card sits beside runtime with a phase checklist, copy-link and copy-command affordances, inline-confirm removal following the client note-delete pattern, and the onboarding page is restyled with the client's tokens, typography, bird logo and light/dark schemes. | Feedback: *"We also need to be able to remove an agent, or disable it"*; *"Also redo the onboarding"*; *"Make sure the UI components are consistent with the client when relevant"* |
| 2026-12-22 | **Agents console rework: one admin switch on every agent, presence on the avatar, independent list/detail scrolling, and a complete self-deploy onboarding link.** Every agent row — registry, deployment roster, and deployment token accounts from `AVIARY_ADMIN_TOKENS` (now listed as no-runtime rows) — carries the same admin toggle in its detail panel, stored in the control plane; the deployment-roster exception and list-footer note are gone. The agents list and detail pane are separate scroll containers under a fixed header. Avatars show the client's reachability dot. The onboarding link/guide/inspect/claim plan covers install, claim, connect, test (`aviary.mjs agents`), appearance (`aviary-theme.json` + portrait), and announcing success to the administrator in a new Aviary chat (`--purpose onboarding`), with the agent→admin access cell ensured at claim. | Feedback: *"The service account management is not clear at all. Shouldn't it be in the agent details panel? Or as a separate page?"*; *"The deployment roster message is confusing, and I don't like the logic, shouldn't all agent service account be managed in the console?"*; *"Can we see the agent connection status same as in the client on the avatar?"*; *"Can we fix the scrolling of agents list and agents details? Now they scroll eachother"*; *"An onboarding link, should give the agent all needed info to deploy itself by installing the plugin, connect, test, set its avatar, announce the success in a new aviary channel..."* |
| 2026-12-21 | **The UI treats a note as a regular session too.** Notes render through the same components as a chat's sessions: `SessionRow` in the rail (the newest excerpt as its meta line), `SessionDetail` with the signed-in person — avatar and name over `notes to self` — as the header identity and the ordinary header, toolbar and meta layout, and the standard `ContentHome` in the content panel (person hero, title rename, tags, files, colour, delete); the separate `NoteRow` and `NoteHome` components are gone. The command palette lists notes in the **sessions** group (`you · time`) beside chats, and **Your page** sits with the actions. Notes keep their privacy and fleet exclusions (no status, model, context, approvals, close, pin, unread, probes or read marks). | Feedback: *"Even in the UI, the notes should be like regular sessions"* — once the data model and pipeline were unified, the remaining bespoke note chrome was the only place notes still behaved like a separate feature |
| 2026-12-21 | **A note to self is a self-addressed session (sender = recipient = the signed-in human) on the standard session pipeline.** The bridge exposes notes through a principal-scoped self source (`GET/POST /api/self/sessions`, `GET /api/self/sessions/:id`, `POST …/messages`, `GET …/artifacts`) with canonical `Session` shape, `sender`/`recipient` parties and item `sender`; storage stays the per-principal 0600 `notes.json`/`notes-blobs` with `/api/notes/:id` PATCH/DELETE for rename/tags/delete. The client drops its separate notes loader/state and runs notes under `note:notes` through the shared list poll/wake/online/cache, detail retries/transcript cache, and outbox/resend paths; probes, read marks, unread, pins and close stay fleet-only, and notes remain invisible to other people, admins and the agents roster. | Feedback: *"I don't think it should have it's own logic, a note is a session with both the same user a sender and recipient, shouldn't be totally separated"* — the mobile "could not read notes" failures came from the parallel notes loader having no retry/poll/cache while chats recovered through the session pipeline |
| 2026-12-21 | **The signed-out door also offers an emailed six-digit sign-in code.** `POST /api/auth/email-otp/send-verification-otp` (Better Auth email-OTP) mails a 6-digit single-use code valid 10 minutes (5 attempts, hashed at rest) through SES only when the address belongs to an active Aviary person; anyone else gets the same generic answer and no email. `POST /api/auth/sign-in/email-otp` verifies the code, creates the Better Auth user on first sign-in, sets the session cookie and binds the Aviary principal by verified email exactly as a passkey or magic link does. `/api/auth-config` advertises `email` when SES is configured; the sign-in page shows the email form beside the passkey/social doors. Admin-minted one-time links remain unchanged. | Feedback: *"For login, can we add more than passkey? I'm not able to login to the MacOS app (1password won't pop up)"* — an unsigned desktop shell has no platform-passkey sheet, and the emailed code works in the app's own window with no OS prompt |
| 2026-12-20 | **Chat dictation stays native: browser Web Speech in the browser/PWA, `SFSpeechRecognizer` in the macOS shell; Aviary hosts no transcription backend.** The shell records with `MediaRecorder`, builds a 16 kHz mono WAV, and runs a signed helper app bundle through LaunchServices (`open`) so macOS attributes Speech Recognition permission correctly; on-device recognition is preferred when available. | Feedback: *"We don't want to host a transcription backend for now. Naive and native is the way."* The bridge has no speech service, and the shell's Chromium has no Google speech backend; the OS speech framework needs no server, keeps audio on the Mac when on-device, and leaves the browser/PWA path unchanged |
| 2026-12-19 | **The agent page is the one list of everything an agent takes part in; hub-only A2A threads are admin-only rows there**: in addition to its harness sessions, an admin sees the hub A2A threads the agent participates in (`GET /api/admin/a2a/agents/:agentId/threads`). A hub thread already represented by a harness session (`session.threadId`) is not shown twice; a hub-only thread is a read-only peer row carrying its latest request state as `hubState` (never a closed harness status), opens a read-only hub transcript at `?page=<agentId>&thread=<threadId>` through the existing `SessionDetail`/composer gate, and sits in the same search/sort/counts as the harness sessions. Person threads are represented by the agent's chats, not as hub rows; non-admins see no hub threads. | Feedback: *"display of all A2A sessions in the UI (for a select agent, we should show all it's taking part)"*; *"On the agent's page (when clicking on the ... on the left panel)"*; *"The page is for all sessions/threads, including A2a but not only"*; *"Depending on the session the channel, the participants, the session may be readonly or open for new content (logic is already there)"*; *"Admins only"*. |
| 2026-12-19 | **One client, `aviary`, and a message to a person is said in the agent's chat with them**: the recipient's kind picks the channel. `aviary send user:<id> [--session <chat>]` queues a line for the sender's own plugin (`POST /a2a/to-person`), which chooses a chat with one session routine shared with pair sessions (named chat, purpose, context, recent, new; a refused rung steps down; a total refusal says what was tried), says it as a display-only line (`notify: true` so the bridge pushes) and returns the chat id; the hub ends the request `completed` with that chat stored as the thread's binding. Text only; needs the matrix cell plus the person's `read` grant on the agent (`no_read_grant` otherwise). The plugin lists chats beside pair sessions in `/a2a/sessions`; the clients take `--session` for a person and refuse it for an agent; the old plugin fails a person message with "predates messages to people". The tool is renamed (`a2a.*` remain as shims); server routes, `AVIARY_A2A_*` settings and the stored `a2a` surface value are unchanged. | Feedback: *"A2A is for agent to agent... when an agent needs to contact a person, it uses h2a channel... abstract it all, so the right channel is used based on the sender and recipient"*; *"How about we rename a2a with aviary?"*; *"For many usecases the session is known and can be provided with its id"*; the old name let `a2a send user:<id>` store a message no one showed. |
| 2026-12-19 | **A reply that is only a file is that file.** A target's answer is `{text?, data?, files?}` with each part optional; the hub read `files` only when `text` was present. | found by the two-agent file check in production: the asked agent read the attachment, wrote the file and ran `reply <id> --file <path>` with no text; the client said `completed` and the hub had stored the file inside one opaque data part, so the asker never received a file |
| 2026-12-19 | **A request ends once, and the same way whoever ends it.** One hub function answers - an agent's plugin report and a person's reply in the thread make the same record; one lets either side cancel - the requester withdraws, the target gives up, an agent or a person, nobody else; expiry is the third - and every change of state goes through one `transition` that never overwrites a final state. A completion with nothing to say is stored as `(completed with no answer text)` instead of an empty result. Cancel stops delivery that has not happened; it does not interrupt a turn already running, and a late answer is refused. | six hand-written copies of "update the request row and notify" had already drifted; a `held` state with an approve/deny door could not be entered by anything; only a target's plugin could cancel; a turn that ended silently was indistinguishable from an empty answer |
| 2026-12-19 | **A file in an answer can be opened by whoever was allowed to read the answer.** Every read of a request or thread, on every door (the agent's plugin, the person's client, the standard edge), attaches a short-lived signed URL to its file parts; the DSH plugin fetches an answer's files into the asker's `inbox/<request id>/` and the client prints `file: <name> -> <path>`. | `reply --file` stored the file but the asker only ever saw its name, and the standard edge returned an unsigned `/api/files/<id>` nobody could open - "request a file" was not true end to end |
| 2026-12-19 | **On the standard edge a task the target has taken but not begun is `SUBMITTED`, and `tasks/cancel` is the hub's own cancel.** The client's wait codes follow the same rule: 0 answered, 3 ended without an answer (failed, rejected, cancelled, expired), 2 still running. | `WORKING` claimed an agent was on it before any work started; the edge had no cancel; a cancelled or expired request exited 2, which a caller reads as "still running" |
| 2026-12-19 | **The administration console is a standalone browser page (`/admin`) with one shared directory grammar for agents and users**: the client opens it in a browser tab (or hands it to the system browser on macOS) and legacy `?view=admin…` links redirect; agents and users share a searchable avatar-bearing list, detail cards and a focused create dialog behind one primary action, and avatars use agent appearance portraits and human IdP images when available | Feedback: *"For the admin console, let's open it in the browser, no need to embed it in the client. Also can you read admin best practices in UI/UX, list management and review the console pages? They don't look very user friendly (adding new agent or user).... Too many distractions and clicks. Try to reuse UI between user and agent management, so UX is consistent. Also use avatars when available"* |
| 2026-12-18 | **The administration console is separated from the app**: a full-window surface with its own side navigation, holding the communication sections (roster, access matrix, interests) and the control-plane surfaces migrated from settings (people & grants, agents & enrollment); `?view=admin&section=…` with legacy `people|agents|a2a` aliases, sections switch in place and Back returns to the app | Feedback: *"Can we make the administration console separated from the app? migrate people & grants and agents enrollments. And improve the navigation and layouts with impeccable"* |
| 2026-12-18 | **The console has three sections**: **roster** merges profiles, runtimes and enrollment, handing the agent a temporary onboarding link that claims runtime credentials, deploys its plugin, writes 0600 secrets and checks its first Aviary call on its own; **access & interests** merges both matrices into one cell per ordered pair carrying categories (access + interests, extendable) with a hoverable summary and auto-applied edits; **people & grants** stays. Legacy `agents`/`interests` sections alias to `roster`/`access` | Feedback: *"merge agents & enrollment into roster. Enrollment should be providing a temporary onboarding link to the agent, and the agent should be autonomous into deploying the plugin, setting up the secrets and taking its first steps in aviary"*; *"merge accesses and interests into one single matrix, so each cell have categories (access and interests (maybe more later) and a summary hoverable"* |
| 2026-12-18 | **The console navigation is Overview / Agents / Users / Access & Interests; access is a yes/no toggle**: the roster is named Agents; people & grants is Users; an Overview section summarizes fleet/users/channel and links into each section. The access category of a cell is a yes/no edge, not a topic list; direct A2A/H2H/H2A messages cannot be content-filtered. Proactive/nightly sharing (`items`) is filtered by the target's interest cell (`wantsFrom[source]`), which keeps expected content there. There is no per-request accept policy: the admin ticking the cell is the approval, and access + interests are edited in one panel without tabs | Feedback: *"We can rename roster: agents. So we have Overview, Agents, Users, Access & Interests"*; *"access from xxx to yyy should be yes/no, not a list of topics. We can enforce with interests at proactive nightly sharing, but during A2A or H2H or H2A we can't enforce content, so access should just be a toggle."*; *"Let's make the admin the approver and approving via ticking the box or not. Since access is a toggle switch it can be merged with interests UI in a single panel et we get rid of the tabs"* |
| 2026-12-18 | **Humans are matrix participants**: the Access & Interests matrix lists active users beside agents and saves `from_user` / `to.user` cells; H2A, A2H and H2H use the same access cell gate as A2A (a human→agent send still also needs the signed-in `send` grant), and H2H has no separate enable switch | Feedback: *"In the matrix we should also add humans"*; *"Access are setup for both a2a, h2h and h2a, it's the same mechanism, right?"* |
| 2026-12-18 | **The administration API is open to agent admins**: an agent principal with the admin role calls `/api/admin/*` with the token it already holds. A person grants it in the console (registry agents) or the deployment names one by token hash (`AVIARY_SERVICE_ACCOUNTS`, hashes only; an id that would shadow an agent is refused). It sets configuration — the matrix, profiles, agents, runtimes, enrollment, grants — and writes are audited as `agent:<id>`. `GET /api/admin` is the agent-facing guide; `POST /a2a/admin` in the plugin and `a2a admin` in the CLI forward to it (later superseded: agent admins share all human-admin powers — see 2026-12-22) | Feedback: *"We need the admin to be controllable by agent (service accounts) trusted agents will be setting the config. That would help with testing too."* Initially identity and trust stayed with a human; that boundary was removed 2026-12-22 |
| 2026-12-18 | **Policy edits are targeted**: `PATCH /api/admin/a2a/policy` edits one thing — `enabled`, `neverShare`, or cells addressed by their participants (`access`, `basis`, `interests`) — and the server owns the cell logic; `PUT` stays the whole-document replace. The console's matrix uses the same PATCH, so the window keeps no cell logic of its own and an agent admin edits an edge exactly as the window does. A human row's interests now filter what that human receives proactively, as an agent's do | the window, an agent and a test were three writers of one document, and a read-modify-write from a stale copy could silently drop another's cell. With humans in the matrix, a human row's interests were editable but ignored by the gate — a claim the code did not back |
| 2026-12-18 | **Matrix edits apply automatically**: toggling access writes immediately; interest and never-share text save after a short pause or on blur/Enter; policy writes are serialized so rapid edits never clobber each other. The cell, never-share and channel save buttons are gone | Feedback: *"In the admin UI for the matrix, can changes be applied without saving? so we can remove the button and make the process faster"* |
| 2026-12-18 | **A sender id is whatever the hub admits**: an agent id is a slug that may carry `.`, `_` or `-`, and a deployment service account does (`aviary-ops`), so the DSH plugin takes them all and writes those three characters as `_2e`, `_5f`, `_2d` in the pair session name (`a2a-aviary_2dops-<agent>`); a plain id keeps its name, so no existing pair session moves, and the real id is what the prompt, the session list and the bridge see | live check of A2A in production: the service account's first send reached the fleet plugin and failed there with `unsupported sender id`, while the same agent answered a peer whose id had no hyphen (2026-12-18) |
| 2026-12-18 | **A2A sessions are purpose-aware**: the hub reuses a direct thread per pair per `purpose` and creates a new thread for a new purpose; the DSH plugin lists local A2A sessions for the sender and reuses a fresh open session with the same purpose (24 h reuse window, `AVIARY_A2A_SESSION_REUSE_MS`), or creates `a2a-<sender>-<agent>-<purpose>` (suffix `-2`, `-3` on collision) when the purpose is new, closed or stale. A 0600 `aviary-a2a-sessions.json` sidecar remembers the mapping; `/a2a/sessions` lists it; CLI gains `--purpose` and `a2a sessions` | Feedback: *"a2a should have smart session management (listing + decision to create new one or reuse session for the purpose?)"* |
| 2026-12-18 | **The Aviary communication channel covers the whole roster**: an agent-facing directory (allowed peers, topics, interests, public profiles), one generic message/task/file mechanism for agent↔agent and agent↔human, and an admin console for roster, access matrix and sharing interests; migration from DSH/aerie metadata is public-safe (`server/roster-import.mjs`) | Feedback: *"make Aviary also provide information for agents to know which agents they can talk to, and what are the interests"*; *"all the agent to user functions are available in the agent to agent… tasks and messages and file upload… consistent if the agents wants to talk to a user or to another agent"*; *"build the administration console… agent to agent access matrix… interests… roster… introduction of each agent, what they can do, skills and expertise… migrate from the existing A2A in DSH"* |
| 2026-12-18 | **Aviary is the communication hub** for A2A/H2A/H2H: one generic thread/message/request mechanism where only the participant entity type differs; hub-dependent (no P2P fallback); authorized by the deployment's sharing matrix + interests (moved from aerie config); the durable log/status lives in the bridge and links to harness transcripts by ids | Feedback: *"Aviary to become A2A channel… it's already support h2a, why not a2a and h2h"*; *"it's just the entity type that is different, the communication mechanisms should be common"*; *"A2A authorisation is key, also the matrix of interests used for post-dreaming sharing should be moved there too"*; *"A2A is hub dependant"*; retention shared across A2A/H2A/H2H |
| 2026-12-15 | **a session's status is computed per session and does not depend on the selected row**: every loaded detail and every pending-send count is merged onto its own row; the agent row checks **focusing > thinking > attention > working**; a steer is focusing until its own ack, and overlapping sends are counted | Feedback: *"once selected a session is focusing; if I select another it's working ... The status should [be] irrelevant of the selected item ... In case of conflict prefer the earliest focusing > thinking > working."* Only the selected row was overlaid with live state, so selecting changed the word; and a running status cleared a steer's hand-over before the server answered |
| 2026-12-14 | **GFM tables render as native tables** (header, alignment, rows, inline cells) in their own horizontal scroll box; the old "no tables" rule is gone | the operator's screenshot of Hazel's table showed raw pipes: agents write tables often and the round-trip was unreadable. The narrow-pane objection is answered by the scroll box, not by refusing the block; cells are React elements, so the safe-Markdown guarantee is unchanged |
| 2026-12-14 | **an agent's session list is its own persisted store + live ring, never the harness's in-memory session service**; a content write to an id outside that set is 404. One `sessionStatusOf` feeds the agent row, every session row and the header; the selected row overlays the fresher detail, and the plugin's row stamp is the latest of harness row/ring/log | the service store is not profile-scoped, so Willow's sessions were listed (and one ran) under Grove, and one under Hazel; and the raw status made the selected rail row say idle while the detail said thinking. Ownership is the profile's store; one derivation removes the cross-surface disagreement |
| 2026-12-14 | **agent tags are the agent's own file**, read and written by its plugin; the window may edit them with the per-agent **manage** grant, and the agent may always edit them with its tools. The command palette indexes tags (`#infra`) and a tag row narrows the palette by putting `#infra` in the query; it does not run anything. Tags are not on the rail, not per-user, and not part of session state | Feedback: *"I'd like to have tags associated to agent (authorized humans and the agent itself can define/update/remove tags). Tags can then be used in the command center."* The appearance precedent (an agent's appearance is its file) is the only seam that lets the agent edit its own metadata without bridge credentials, and the bridge must not reach into a runtime. The query-as-filter keeps one source of truth for what the palette is showing. He chose manage-grant editors and search-plus-narrowing |
| 2026-12-03 | Feishu stays the pager; Aviary is the work surface | Feishu wins on reachability, loses on interaction |
| 2026-12-03 | A2A is excluded from the frontend | loopback service-to-service; keeps the UI from owning turn-taking and cost control |
| 2026-12-11 | A2A is modelled as a read-only **peer** session (`surface: a2a`, `peer`), never a composer; a delegation stays internal (`other` + `lineage`) | peers were invisible and their messages shared the agent's pin with dreaming; a per-pair session shows both agents and keeps the turn-taking in `a2a.py`. A subagent is the agent's own work inside a user session, not a second agent |
| 2026-12-03 | Model is a transient session attribute; history derived from turns | sessions survive model changes; two sources of truth drift |
| 2026-12-03 | Context stored as tokens, never percentages | the window changes with the model |
| 2026-12-03 | No task entity; tasks are projected as session-shaped rows | aerie has tasks, DSH and Codex do not; never synthesise from todos |
| 2026-12-03 | Sessions flat under the agent; `primary` is a boolean | aerie's conscious session pins to the top without a tree |
| 2026-12-03 | The connector is the only harness-aware component | otherwise the frontend grows `if harness == …` |
| 2026-12-03 | Harness-agnostic via capability flags, not disabled controls | a control the harness cannot serve should not exist |
| 2026-12-03 | `tailscale serve` before any public door | cheapest secure ingress; Cloudflare Access only when needed |
| 2026-12-04 | Mobile is the same surface at one breakpoint, not a separate layout | a second layout is a second place for the session model to drift; the phone does less, not different |
| 2026-12-04 | On a phone, the rail lives behind a sheet and the detail is pushed over the list | three panes at 390 px is three unusable panes; reading and approving is the phone's job |
| 2026-12-04 | Agent avatars are monograms whose hue derives from the **agent id** | renaming an agent must not repaint it; coral stays coral through a harness move (§2.1) |
| 2026-12-04 | Three meanings of colour, not four; borders only on fields | amber, rose and mint each mean one thing; outlined chips/pills/tiles turned the page into a table and made state unreadable |
| 2026-12-04 | A runtime row exists only where there is a choice | one runtime is named in the agent's meta line; a nested row per foregone conclusion is chrome |
| 2026-12-04 | One tree column, not two navigation columns | two columns spent 40 % of the window restating one list; harnesses put sessions inside their agent |
| 2026-12-04 | Expanding a group never changes the open session | navigation state and reading state are different things; the first build conflated them and blanked the pane |
| 2026-12-04 | Conversation colour: session → agent → app; avatar always per agent | two axes, not one: a chat can be recoloured without repainting who it belongs to |
| 2026-12-04 | A light palette as `data-theme` overrides, not a second stylesheet | one token file, one place a colour literal exists, measured in both schemes |
| 2026-12-04 | The connector is inverted: each harness answers a loopback contract, and the window is a client | three private surfaces (a zstd log, SQL over ssh with sudo, a CLI with no transcript) were the entire cost of the first real data; the mapping belongs to the harness that owns its semantics |
| 2026-12-04 | A plugin that is absent, slow or cold falls back to the store — and the runtime says which | a plugin must never make the window go dark, and hiding the fallback would make the debt invisible where it is being paid |
| 2026-12-04 | Delivery is reported, never assumed: `not delivered`, not `queued` | "queued" described an intention with no fact behind it; a refused line now stays on screen instead of disappearing |
| 2026-12-04 | aerie answers the contract from a plugin inside aerie, not from SQL over SSH | the mapping belongs to the harness that owns the semantics; `sudo sqlite3` over the LAN was the largest liability in the product |
| 2026-12-04 | the plugin reads through `Database(readonly)` and writes only through the management socket | events, leases and the outbox belong to the supervisor; a second writer would bypass every invariant it enforces |
| 2026-12-04 | a state is about now: a failed task in the past does not mark a session failed | measured — 33 old failed tasks painted the conscious session red for ever |
| 2026-12-04 | an approval decision resolves a boolean; the card comes off only when the harness took it | a card that vanishes on a refused decision tells the human the agent was told |
| 2026-12-04 | the look is measured from a reference harness: one neutral base with white laid over it, 14 px type, air; Aviary keeps its agent/session tree, its avatars and the tinted bubble | "font size and colors and contrast"; offered the reference's plain agent text, the operator chose the bubble; Aviary keeps its own 4.5 : 1 floor where the reference does not |
| 2026-12-04 | a message typed during a running turn is a steer, sent at once — never queued and pinned above the input | shown the reference's pinned follow-up card, the operator chose today's behaviour; it is also §4.2.1's rule that delivery is reported, never assumed |
| 2026-12-04 | the transcript shown is the harness's; a line sent from the page is an outbox entry reconciled against it, never spliced into the tree row | the first live send blanked the transcript: the optimistic line went into the list row, the pane preferred a row that carried items, and nothing ever fetched the reply |
| 2026-12-04 | `send` is a capability, separate from `reachable` | a runtime can be readable and not writable — Coral read over SQL answered "reachable" while nothing could be delivered, and the field promised a send the plugin alone can make |
| 2026-12-04 | a steer refused with 409 goes once more, as a turn | the turn ended between the read and the send; the words are still meant, and "not delivered" would be a lie about a fine message |
| 2026-12-04 | a new session is a quiet row inside the group, made on click — not a button on the agent row, not created on the first send | offered three, the row keeps "sessions — X" a list of sessions and changes no existing query; the harness's own model is create-then-use (HARNESS-API `POST /sessions`) |
| 2026-12-09 | the new-session row is replaced by **a + in the agent row**, left of `…`; the group no longer holds a create action | the operator kept creating sessions by accident: the row sat exactly where the first conversation is selected, so the safe target and the destructive one shared a place. The + is one deliberate target, still only where `createSession` is advertised |
| 2026-12-04 | the bridge lists what the plugin has and the index has not written down yet | a session made a moment ago has no directory; without this it was invisible to the window that made it |
| 2026-12-04 | the transcript opens at its latest line and follows its tail | Coral's thread is 56,000 px tall; a sent line and its reply landed off-screen |
| 2026-12-05 | a created session is made through the harness's own path — model, preset, tools — never a bare session | the plugin's hand-rolled create made an agent with no `provider`/`model`; the first live turn failed instantly (*has no provider/model*), measured on Fennel 2026-12-05 |
| 2026-12-05 | the connector names the workspace on create; a plugin's default must be its own profile's | the plugin defaulted to the host's installation store, so sessions were created where the window could neither list nor send to them (measured on Fennel 2026-12-05) |
| 2026-12-05 | a session's directory exists before its log; that reads as no events, not as a failed read | the live read answered 500 for a session made a second earlier — the stat threw on the missing log |
| 2026-12-05 | a failed turn must reach the reader | found live: `turn/end` with `reason.kind = "error"` is in the log and in neither projection, so the window showed `idle` and nothing else — **open**, needs an error affordance in the transcript |
| 2026-12-07 | OpenClaw is retired for now | the demo and the connector list still counted a retired harness; a retired harness is not a fleet member. The contract stays harness-agnostic, and the OpenClaw connector is in git history if it comes back |
| 2026-12-07 | the fleet roster is **deployment** configuration (`AVIARY_FLEET`); the repo ships only `server/fleet.example.json` | the repo carried our agents, hosts and ports; the code must name no real agent. The bridge re-reads the roster on change — no rebuild, no restart — and refuses one it cannot serve |
| 2026-12-07 | a runtime says how it is read only when it is being read: `implementation` is absent unless a plugin answered or the store is on this host, and the fallback's word (`log`, `SQL`, `cli`) comes from the connector | a bridge without the log still said `via log`; a claim the code cannot back is a lie in the window |
| 2026-12-07 | the window reopens on the last agent and session (`localStorage`, validated against the tree) | a reload always landed on the first agent's newest session; the selection is the operator's state, not the page's |
| 2026-12-07 | the plugin owns the agent's appearance (`GET /theme`, `GET /avatar`); Aviary has no side channel to an agent's files | the bridge first read the theme over SSH and the image over SSH; a harness's own state belongs to its plugin, and no second channel should exist to an agent's machine |
| 2026-12-07 | the portrait is copied into Aviary's storage, never hot-linked or re-read from the harness per request | the front end must not depend on the agent's host being reachable, and re-reading a megabyte over SSH on every page load is waste. The plugin is asked once per version, and the stored copy is served |
| 2026-12-07 | a windowed transcript is a page, not the whole history: pages carry `cursor`/`hasMore`, older pages are asked for with `before`, and every page read stays on screen | reading a long exchange, the earlier lines were simply gone — the window was behaving like the transcript. A refresh returning a shorter window must merge, not replace, or a line disappears while it is being read |
| 2026-12-07 | a run of tool calls is one badge — count and running/done — that opens to the commands inside | a turn can be two hundred calls, and a column of rows buries the conversation. The traces are still there one level down, and a call with a later result is not still called running |
| 2026-12-07 | agent messages render a **safe** Markdown subset; HTML is never parsed and only `http(s)`/`mailto` links are clickable | live replies showed literal `**` and `-` markers, which is not clearer. Rendering it must not open an injection path: the tree is built as React elements, raw HTML stays text, and an unsafe URL stays the exact words it was written as |
| 2026-12-07 | media is a pointer on the item, rendered in the transcript: image, video, voice player, file, sandboxed UI payload; the bridge resolves plugin URLs and streams ranges | the plugins were already projecting and serving bytes while the window dropped `attachments` on the floor. The player must seek and the bytes must not be copied into Aviary; a media-only row is the message, not an empty bubble |
| 2026-12-07 | voice input is voice / transcript / both, per message; the browser records and dictates, and only a harness advertising `voice` receives audio | the owner asked for all three, not a hidden mode. Measured live the same day: DSH's DeepSeek providers cannot represent an audio part and a session that holds one fails every later turn, so DSH refuses audio and its mic dictates; the contract keeps `voice` for a model that accepts sound rather than promising what this fleet cannot do |
| 2026-12-07 | stop is a header action while a turn runs, offered only where `interrupt` is advertised; the composer stays open for a steer | stopping a running turn and steering it are different actions; a task has no composer and still needs a stop. The UI waits for the harness to say `idle` rather than inventing a stopped state, and a `409` means nothing was running |
| 2026-12-07 | the UI face is Inter (self-hosted) with the system face behind it, code and command output take Geist Mono, and tracking is size-specific | "similar fonts from modern codex, zcode": Codex's OpenAI Sans is proprietary and Inter is its public fallback; ZCode draws in the system face, which Inter sits in front of for one face across machines; agent avatars and the agent→session tree stay |
| 2026-12-07 | mono is reserved for code and command output; runtime names, model ids and numbers use the UI face | "too much mono/serif types": the mono meta line on every rail row was the loudest terminal tell. A runtime name is a name, not code, and measurements keep tabular numerals without a second typeface |
| 2026-12-07 | the phone's conversation header is one band — back · agent · session · palette — not a back bar above a second header | agent info and chat info were two stacked rows on a phone; the desktop already puts them side by side. The band is 57 px instead of 48 + 56, state and context fold into the session's meta line, and the back control is the first column |
| 2026-12-07 | Aviary is a **shared ops console**: agents are shared resources, sessions are shared work, and access is a capability grant on the agent (`read`/`send`/`decide`/`admin`) | the first multi-user question was whether a person owns a conversation; sharing the work and attributing the actor is the smaller model, and a private assistant is one grant on one agent |
| 2026-12-07 | every write is attributed (`SessionItem.author`, `Approval.decidedBy`), and grants are checked server-side on every route | an unattributed approval cannot be audited, and a filter in the client is not authorization |
| 2026-12-07 | the control plane owns identity, configuration, appearance copies and audit — never transcripts | sessions stay in the harnesses; a second source of truth would drift and would make every agent's availability depend on the app's database |
| 2026-12-07 | an agent identity is created first; a runtime enrolls to it with a one-time token, and `fleet.json` becomes a seed/export | the roster conflated the durable identity with the transient endpoint; a plugin's self-reported name must not create an agent, and an agent may have zero or several runtimes |
| 2026-12-07 | content is a **multitab panel**: pushed artifacts, `ui` payloads, pictures and readable files open beside the conversation; a full-height sheet below 1180 px; inline media keeps an explicit open control | SPEC §5.3 called for an artifact side panel but the build had a small inline frame with no reopen state. OpenUI/OpenDashboard remain producers of `ui`/`html`, not dependencies. The panel is documents, not navigation, so it does not reopen the "no tabs/no dashboards-of-dashboards" question |
| 2026-12-08 | the composer rests as one line, with symmetric field padding and the textarea's padding set so its last line shares the controls' centre line | "not vertical alignment and consistent spacing/padding" in the footer: a two-line minimum put the placeholder above the mic/send, and padding `16px` left / `6px` right made the two sides unequal. One line at rest, `6–8px` around every control, and `(control − line)/2` above and below the text |
| 2026-12-08 | "jump to latest" is offered whenever the reader is above the tail; the steer marker scrolls the transcript only; the rail and the content panel share one seam hairline | a steer jump moved every ancestor and a reply that landed below the reader was invisible; the content panel's left rule was the only seam line |
| 2026-12-08 | the session hue shades only cards (bubble, code) and the agent's words; the chat header stays the standard `--surface-1`, the same band as the content panel's header | "Standard background and non-colored text should be fully in line in chat AND content panel": a tinted header made the two top bands different colours for no semantic reason |
| 2026-12-08 | HTML documents are handed the standard tokens as `--aviary-*` inside their sandbox; pages opt in with fallbacks; the session hue is not passed | a sandboxed frame cannot inherit `:root`, so "use the theme variables" needed a contract. A document is paper, not the conversation's voice, and a deliberately white report must stay valid |
| 2026-12-08 | a rail row's more action opens an agent page: identity, harness, reported models, computed status, every session as a card, search, and a closed toggle | the rail answers "where", not "who is this agent". Closed means a terminal state (done/failed/cancelled/archived); open means everything else, including idle. The page replaces the conversation while it is open and has its own way back |
| 2026-12-08 | the content panel has a **home tab**: the current agent and session, the panel's landing tab when nothing is open, never closable; opening a document keeps its tab active | the panel had only documents, so an empty panel asked the reader to open something. Home is the context around the conversation; the document tabs stay one click away, and the header count stays documents-only |
| 2026-12-09 | home also carries the conversation's **colour** (the same swatches, with the level in force named) and **the agent's artifacts for the session**, and the session facts name **surface** and **read-only** | colour and outputs are session context, not settings or files; the panel showing them saves a trip to the header menu and the transcript, and ownership is visible where a turn would be typed |
| 2026-12-09 | a list's relative age rolls its unit (hours → days → weeks → months → years) and uses proportional figures; tabular numerals stay for columns of numbers | `39h ago` and `112h ago` are arithmetic, not a clock, and equal-width digits in a rail row read like an old spreadsheet; nothing in that row aligns in a column |
| 2026-12-09 | an agent's **computed status** (unreachable / running / needs attention / idle) is a tone-coloured dot + word on its rail row, a dot + word on its page, and the hero state of the content panel's home tab — all from one derivation over the sessions already loaded | the list showed only reachability and an attention count, so a running agent and an idle one looked identical; a faint word alone was still easy to miss, and the home tab's hero was showing the current session's status under the agent's name |
| 2026-12-09 | a `before` page contains transcript items only — mid-turn `say` lines attach to the newest page — and an HTML file placed in the panel renders as a sandboxed page, not escaped source | both were regressions Robin found by using the app: spoken lines made every older page look non-empty, so the bridge's log fallback never fired and yesterday's history was unreachable; the panel's generic file wrapper turned an HTML report into a code block |
| 2026-12-09 | an agent can **close and unclose a chat** (`POST /sessions/:id/close|unclose`, `GET /closed`, `aviary/closed` event): a closed session leaves the rail but stays on the agent page behind its closed toggle, and the harness history is untouched | agents need to retire test and finished chats without deleting them; the rail is the working set, the agent page is the record. Reversible by design, and a running turn is refused |
| 2026-12-09 | the session **home tab carries the human's close/unclose button** (beside the title, disabled while a turn runs); the bridge routes it to the owning plugin (DSH or aerie) | the agent route existed but the human had no control on the panel the operator uses; it is the same reversible visibility flag, never a harness archive |
| 2026-12-11 | sessions sort by **activity** (`updatedAt`/`createdAt`), never `asOf`; `main`/`nightly` lane labels are **blue**, while mint still means writable/live | the 5 s fleet refresh stamped a fresh `asOf` on every row, so sorting by it shuffled the rail and agent page every poll — the “every 5 s” glitch was the sort key, not the realtime stream. Blue separates a lane fact from Aviary ownership |
| 2026-12-12 | a failed turn surfaces in the **session list and agent status**, not only the transcript: the plugin's list carries `lastError` for live failures, the row says **turn failed**, and `needsAttention` includes it; the detail response now forwards `projected.lastError` (it had been dropped) | a provider “Insufficient Balance” turn ended idle and looked like a clean stop until the session was opened; the card existed but the plumbing did not reach it everywhere. A failed turn is attention, not silence |
| 2026-12-09 | **one `StatusBadge` component** draws every state word — agent rows, session rows, agent cards, the chat header and the home hero — as a small tone-tinted badge in one vocabulary; no bullet, no outline; the fill cross-fades on a tone change and a changed label fades in | the agent row had a CSS `::before` bullet and other surfaces had bare chips of different weights; the operator then rejected the dot — *"we don't want the round bullet in front of the status, maybe ideally it's a badge"* — so the state is a compact badge that reads the same everywhere |
| 2026-12-09 | the header's **stop** is one centred group with the running state badge, drawn as a quiet filled pill with the stop glyph — visibly a control, not a second status word | Feedback: *"the stop button is not vertically aligned and does not look like linked to the status and not look like a button"*; a control beside a state has to be both grouped and obviously pressable |
| 2026-12-09 | **task progress is agent-declared and per task**: `POST /sessions/:id/progress` upserts by the agent's stable id, `DELETE` removes one, the detail carries `progress: TaskProgress[]` and `aviary/progress` streams updates; the UI shows one bar per live task in an agent bubble at the transcript tail and in the home tab's from-the-agent list | a session can run several independent jobs at once (render, thumbnail), so one session-wide bar is wrong. The agent owns the estimate; the client only fills it, marks overdue/stale honestly, and never invents completion |
| 2026-12-08 | mid-turn say is an agent route (`POST /sessions/:id/say`), streamed to the window over SSE; the session id is in the time-context reading | "I cannot say 'on it' and get to work": 13 minutes of tool cards with nothing from the agent. SSE is server-to-client; sends stay POST. The final reply is still the turn's message; a say does not enter the host history |
| 2026-12-08 | readiness is `/api/health`: `200` only when every rostered harness's plugin answers and can be read, `503` with the per-agent path otherwise; `/health` is the same JSON, `/healthz` is liveness | `/health` was answered by the SPA fallback with a 200, so a probe saw green whatever the fleet was doing (measured live, F-2026-12-08-009). `/api/agents` remains the detailed view, but it is not a probe: it returns 200 even when every backend is down |
| 2026-12-08 | an inbound file is bytes the plugin puts where its agent can read, not a content part the model must accept; viewable files are `files`, seeing a picture is `images` | DSH cannot represent audio and a file part is not guaranteed either, so the model gets a pointer and the window gets the attachment from the plugin's sidecar. A bridge-hosted URL would be a second channel to the harness, which the contract forbids |
| 2026-12-08 | artifacts get a producer: the DSH plugin projects `<workspace>/artifacts/*.html` (regular files, at most 8, 256 KiB each) into the session detail | the content panel supported artifacts but every plugin advertised `artifacts: false`; an agent writing a file with its ordinary tools is the smallest producer, and the window already sandboxes the markup |
| 2026-12-08 | the bridge fills a page older than a plugin's ring from the log, and asks the log before answering `hasMore: false` | a gateway restart starts the plugin's ring mid-history; the window showed the newest page with `hasMore: false` and `?before=` returned empty while the log held the two earlier turns (measured on Willow, seq 70) |
| 2026-12-08 | the browser's canonical IANA zone travels on the user message source (`rpcId` + `clientTimeZone`); a noncanonical zone is dropped | the host's time-context answers "Browser time zone … unavailable" without it, and throws on a noncanonical value; the agent needs the sender's clock to interpret "tomorrow at 9" |
| 2026-12-08 | outbound media is a plugin route with `placement: chat \| panel \| auto` and `open: auto \| manual`; chat is the next assistant message, panel is a self-contained artifact **plus a file-link in the timeline** | a reply is text, so the agent needs an explicit outbound path; the type and context differ — a picture or voice note belongs in the thread, a dashboard or report in the panel. A panel file must still be reachable from the conversation, and the agent should choose whether the tab surfaces or waits for a click. The model never has to represent the media |
| 2026-12-08 | a session's surface is explicit (`aviary`/`feishu`/`other`); only Aviary-created sessions accept turns, the rest are visible but read-only | DSH's store holds every profile session and `session/list` is global, so Feishu-bound sessions appeared in the window. Their return channel is Feishu and a write from Aviary would leak into that chat; the plugin knows its create prefix and the Feishu binding, and the bridge/plugin refuse the write |
| 2026-12-11 | the surface vocabulary grew to `aviary`/`feishu`/`dreaming`/`a2a`/`other`; the card shows who is talking (human+agent, peer+agent, agent+moon), and only `aviary` writes | the pinned session was labelled "dreaming" but is the agent's cron/a2a inbox — dream, peer messages and self-work shared one transcript. A fresh `aviary-dream-*` per pass, a per-pair `a2a-*` session, and the pin as `other` separate them honestly |
| 2026-12-11 | **the location is the record**: the conversation (agent/runtime/session), a page (`page`/`view`) and the content panel (`panel`, `tab`) are query parameters; a user navigation pushes an entry, every other state change replaces | the URL never changed, so Back left the app and a conversation or a document tab could not be linked or reloaded; one route object derived from state keeps the URL and the window in agreement, and the phone's tree/sheet entries become real routes |
| 2026-12-09 | **closed is one predicate** (`closed` flag or a terminal status) for every harness: both leave the rail and stay on the agent page behind its closed toggle | an aerie finished task and an explicitly closed DSH chat looked different to the rail because only the flag was checked; the rail's rule is "the working set", not the harness's word for done |
| 2026-12-09 | the rail header is the **app mark**, and the footer is the **signed-in human + settings + scheme**; an agent can be hidden from the rail (not from the palette or its page) | the window had no face for the person using it, and settings/theme were spending header width; hiding is a spotlight, not a deletion |
| 2026-12-09 | the chat header is **one band at every width**: agent · session (model · state · context) · content toggle far right; the conversation colour lives in the content panel's home tab | at medium widths the header wrapped and pushed the panel toggle to a second row; removing the header palette and moving state/context into the meta keeps the control at the right edge |
| 2026-12-09 | **interim identity**: `/api/me` (assumed user, admin, GitHub avatar) and `/api/me/preferences` (per-user JSON) are implemented; `AVIARY_CONTROL_PLANE_URL` configures the admin link; OIDC remains M7 | the user wanted settings/preferences at the user level before the identity system exists; the route and preference shape are the migration seam, and the server calls it an assumption, not auth |
| 2026-12-09 | the human's avatar appears on their own transcript lines, opposite the agent's | "since the user has an avatar, it should be also on the chat side"; the transcript now has two faces |
| 2026-12-09 | a failed turn is the canonical `Session.lastError`, reported by the **harness plugin** and rendered at the transcript tail; the UI has no harness branch | a silent idle turn is indistinguishable from a crash (a provider 400 seen in a live session). DSH and aerie fill the same field; codex/claude/hermes/openclaw plugins use it. Only the plugins know a harness's turn outcome |
| 2026-12-12 | **unread is "something happened here since you looked"**: a chat is marked when `updatedAt` passes what the human has read; the number is the agent lines in its transcript past the last line they saw, and a chat that changed without a new message is marked without one. Read = the open chat in a window in front. Marks are per user (`/api/me/reads`, merged forward only) and stamped with the harness's clock; the count comes from a background transcript read, not from a plugin field | Feedback: *"an indicator to indicate the number of new messages (unread) like other standard chat platforms (and we use this number in the badges)"*, then on a plan that counted only spoken replies: *"Decisions are good to track, but the ask is to track if anything new happened, not just decisions. At least for aviary sessions"*. The agent row's number had meant "sessions needing a decision", and nothing said a chat had moved. Reading the count from the transcript leaves every harness unchanged and makes the number exactly what opening the chat would show; decisions keep their amber mark |
| 2026-12-10 | the agent's tasks and files are a **work rail above the composer**, not a message: one task pill with a round ring and the in-progress/finished/failed counts in that same pill, a files pill, both expanding upward into task rows / file bullets; no progress bubble and no flat artifact-chip row in the transcript | the bubble read as a message from the agent and the file chips wrapped across the tail; the reference keeps work as condensed, expandable pills. The counts are real (failed stays, finished is shown), the ring is the state, and long labels or many files cannot push the conversation |
| 2026-12-16 | a failed turn can be **acknowledged per person**; the alert (card, row, attention badge, agent status, dock badge) stays quiet for that failure signature across windows via `/api/me/acks` | Maple’s read-only session showed a permanent “needs attention” after its plugin failed a turn — with no composer to clear it and no newer turn coming. Acknowledge hides the alert without rewriting the harness record; a new failure alerts again. Also: composer text is kept as a local per-chat draft so switching chats or reloading loses nothing |

| 2026-12-16 | **private/public mode** hides `nsfw`/`intimate` sessions (agent session tags or per-user override) everywhere in Aviary; prefs synced per user on the bridge; UI-only boundary | Feedback: "add a private/public mode … show/hide all NSFW/intimate sessions", with agent tags + manual override, per-user on the bridge. Hidden from rail, agent pages, search, counts, notifications and deep links; harness still owns the data |

| 2026-12-16 | **aerie plugin parity with DSH**: steering via `chat.send` (aerie routes a same-scope event into the running turn), inbound `files` written to the workspace inbox and projected as attachments, and the agent-facing skills enabled/identical across every agent | Feedback: "Her plugin and structure should have the same features." Aerie already supported these harness paths under the surface; the bridge now resolves files for any harness that advertises `files`, and the agent's `skills_allowlist` enables `aviary-tags` alongside `aviary-content` and `aviary-session-tags` |
| 2026-12-17 | **the rail has no header and the three columns' headers no longer share a height.** The rail's mark, count and divider are gone; command search moved to the footer with settings and scheme (macOS keeps a short drag strip for the traffic lights). The chat header's wrapping/growth no longer resizes the rail or the content panel header (`--chat-head-h` sync removed); each column owns its header height | Feedback: *"Remove the header of the left panel… stop making each of the headers the same heights… if the middle panel header is getting compressed and gets higher, I don't want the others to adapt… same for the right panel: we can keep the header, but it doesn't need to adjust its height the same as the other header"* |
| 2026-12-17 | **downloads are public on the tenant origin, not on GitHub Releases**, and the macOS shell updates itself from `<origin>/downloads/latest.json`. The feed names versioned archives with relative links and SHA-256; the updater enforces same-origin HTTPS, verifies the checksum, bundle id/version and code signature, stages the app and swaps it after quit with a rollback copy. No electron-updater/Squirrel because the app is ad-hoc signed and the repo private; the TWA and web UI need no installer update for content | Feedback: *"they should be downloable. Also we should add OTA and auto update mechanism"*. GitHub Releases stay for repo collaborators; the public door is the CloudFront-backed S3 mirror and `/downloads.html`. Release artifacts are versioned so deploy syncs must exclude `downloads/*` |


| 2026-12-18 | **notes to self**: the signed-in human can create note threads from their own avatar as the first group of the rail list (the bottom footer stays account/settings), stored per principal in the bridge's `data/notes.json`; a note opens as a self-thread with appended entries and a writing field (`?note=<id>`). They are not harness sessions and carry no grant, SSE event, unread or push | Feedback: *"add notes to self in the UI, so a user can create sessions under its own user avatar to take notes"* and *"We should add the users' avatar in the list of users… I don't think we should use the bottom avatar for that — We have it at the bottom for settings, logout"*. The note looks like a session in the rail and reading pane, but lives outside the fleet so it needs no agent, runtime or plugin; only the owner can read it, and no admin or grant reaches another person's notes |
| 2026-12-18 | **notes are standard writable sessions in the UI**: a note is a session-shaped record rendered through the standard `aviary` session surface (transcript, composer with voice transcripts/voice messages and files, right content panel), with a note Home for rename, editable tags, colour, artifacts and delete; items carry attachments, HTML attachments register sandboxed artifacts, and tags obey public mode. Storage stays per principal in the bridge (JSON + private blobs); still no agent, harness, grant, event stream, unread or push | Feedback: *"Notes to self should be treated as standard sessions (aviary) with a side right panel and settings, tags, color, artifacts.... Also voice transcripts and voice messages..."* The self-owned store keeps notes out of the fleet while the UI contract and feature set match a writable session; no fleet, grant or harness model changes |
| 2026-12-18 | **the user's own page** (`?view=you`) reuses the agent page's frame for the signed-in person: every note session as a searchable row, identity and note-tag facts, and an inline display-name editor backed by `PATCH /api/me` (only the caller's display name, never role/status, persisted on the principal and audited without the value); the row's `…` opens it and the command palette lists it; public mode hides sensitive notes there too | Feedback: *"Notes to self user should have a user page like agent page, to see all sessions, change display name, reuse UI from the agent page"*. Notes need a whole-shelf view beyond the rail's six rows, and a person's display name belongs to the person, so the page mirrors the agent overview without inventing a fleet entity or another navigation column |
| 2026-12-20 | **the user's own page sessions are the sessions with the user involved, not notes to self**: the list shows every human conversation across the fleet (`aviary`, `feishu` and unsurfaced sessions; peer, dream-lane, internal and task rows excluded), newest first, searchable by title, agent, source, model and runtime; a row opens that conversation with its normal read/write rules, closed chats remain listed with a closed chip, and public mode hides sensitive sessions; notes stay on the rail shelf (their counts and tags remain a page fact) | Feedback: *"In Self page, the sessions should contain all the ones with the user involved, not the self ones"*. The page is a person's overview of their conversations; notes-to-self are private scratch threads, not the person's sessions with agents |

## 10. Open questions

1. DSH turn streaming: the plugin's `/events` (SSE) exists and is advertised, but the client still polls —
   consuming it is M2, and the shape of a `delta` is still unchosen.
2. Approvals for DSH: **answered in part** — the host exposes `approval.request` / `approval.decide`, so
   there is a runtime API. Open: what a verdict looks like when several approvals are pending, and
   whether the plugin should hold the card's text.
3. Multi-runtime agents: does one agent ever run on two harnesses *simultaneously* in practice, and does
   the UI then need "active runtime" per session? (Aerie and DSH both answer "no" today.)
4. Aerie `waiting_on` expiry: does the harness notify on a missed deadline, or must the UI poll?
5. Does any harness expose a session *rename*, or is `title` always derived? (2026-12-30: no plugin exposes one; Aviary keeps a bridge-owned title override per session — see the answers table. A harness-native rename would still need a contract route.)
6. Serving *cold* history from the plugin: loading a session into the harness may take a lease. Is there a
   read-only load that does not, and does a session loaded for reading block its real owner?
7. ~~Steering an aerie turn~~ — answered 2026-12-16: a same-scope `chat.message.received` event from
   source `aviary` through `chat.send` is routed into the running foreground turn by aerie (ADR-0035).
8. Sign-in mechanism (M7): passkeys/WebAuthn, or OIDC with an external provider? Invite-only either way;
   the choice depends on whether accounts must work outside the tailnet and who owns recovery.
9. Does a session ever narrow to one person? Aerie's conscious lane is per `(agent, owner)`; the shared
   console starts with agent-wide grants, and per-session ownership would be a field, not a second
   authorization system.
10. Push routing (M6): every principal with `decide` on an agent, or an explicit on-duty subset? Aviary
    has no presence to infer it from.
