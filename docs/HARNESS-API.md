# Aviary harness API — contract 1

A harness that wants to be read by Aviary implements this contract on a loopback port of its own.
Aviary never reads a harness's files, database or CLI once a plugin answers this.

The payloads are the canonical types in `src/types.ts` (`Agent`, `Runtime`, `Session`, `SessionItem`).
Where this document says "session", it means that object.

```
GET  /describe                      → { contract: 1, agent, runtime, capabilities }
GET  /health                        → the same handshake (a watchdog probe; never 404)
GET  /sessions                      → Session[]            (projections, no items)
GET  /sessions/:id?before=<cursor>  → Session + items + artifacts (windowed; `before` = the page older than this line)
GET  /sessions/:id/artifacts         → { artifacts: Artifact[] } (full payloads)
GET  /sessions/:id/artifacts/:artifactId → { artifact: Artifact } (one full payload)
POST /sessions                       { cwd? }              → Session (201, when `create` is advertised)
POST /sessions/:id/messages         { text?, mode, audio?, files?, clientTimeZone?, voice? } → { accepted: true, mode }
POST /sessions/:id/media            { path, mime?, title?, caption?, placement?, open? } → 202 { placed: "chat" } | 201 { placed: "panel" }
POST /sessions/:id/interrupt        → 202
POST /sessions/:id/close            → { ok: true, sessionId, closed: true }
POST /sessions/:id/unclose          → { ok: true, sessionId, closed: false }
GET  /closed                        → { ids: string[] }
POST /sessions/:id/progress         { id, label, percent?, etaSeconds?, state? } → { ok: true, task }
DELETE /sessions/:id/progress/:taskId → { ok: true, removed: true, taskId }
POST /approvals/:id                 { verdict, note? }     → { ok: true }
GET  /attachments/:session/:id      → the bytes (or a `ui` part's markup), range-capable
GET  /theme                         → { hue?, avatar: { hue?, initials?, image?: "/avatar", version? } }  (when `theme` is advertised)
GET  /avatar                        → the agent's portrait bytes (image/gif, image/png, …)
GET  /voice                         → { voice: { voiceId, modelId? } }                      (the agent's own voice file; `{}` when none)
GET  /tags                          → { tags: string[] }                                   (when `tags` is advertised)
PUT  /tags                          { tags: string[] } → { tags: string[] }                 (the full list replaces the old one)
GET  /schedules                     → { schedules: Schedule[] }                             (when `schedules` is advertised)
GET  /events                        → text/event-stream: status | item | approval
GET  /debug                         → what the host offers right now (diagnostic, optional)
```

Rules:

- **Artifact reads can be deferred.** With `artifacts=0`, session details may return HTML descriptors
  without the body. File-backed descriptors and their full payloads carry the same optional
  `revision` string, which changes when the file is edited without changing its ID.
- **`/describe` is the handshake.** `contract` is an integer; a client refuses a major it does not know.
  `capabilities` is an array — `sessions`, `transcript`, `steering`, `interrupt`, `approvals`,
  `artifacts`, `progress`, `stream`, `create`, `attachments`, `files`, `images`, `voice`, `theme`, `tags`, `schedules`, `a2a` — and a missing
  capability means the endpoint may answer `501`, never a lie. `voice` means a message may carry an audio
  part (below); without it the window may still dictate text, but it does not promise the sound will
  arrive. It also returns `accepts: {text, images, files, audio}` and a `routes` map of the shapes it
  serves, so a client or an agent can discover the contract at runtime instead of guessing paths.
- **An absent field means "the harness does not know", not zero.** `title` and `createdAt`/`updatedAt`
  are optional: a plugin that has not seen a title must omit it rather than echo the id, and a plugin
  without a real timestamp must omit it rather than send `now`. The client already has an index with
  both, and an invented value overrides a good one — measured 2026-12-04, when a plugin echoing the id
  renamed every row in the window to a uuid.
- **An agent's voice is its own file too.** `GET /voice` returns `{voice: {voiceId, modelId?}}` from
  the agent's home (`~/.aviary/voice.json` in aerie, `aviary-voice.json` in the DSH profile; see
  `docs/AGENT-VOICE.md`). The bridge normalises it onto `Agent.voice` in `GET /api/agents`; the window
  reads that agent's replies aloud and calls it in that voice/model, overriding the person's default
  read-aloud voice and the bridge-wide call voice. A missing or malformed file is `{}`, never an error.
- **`/health` and `/describe` answer on every loopback door**, including the ephemeral adapter-only
  door: watchdogs probe the discovery URL from `.aviary.json` while no harness session route is exposed.
- **`/sessions` is what the harness can name, not what exists.** A harness may hold only what it has
  touched since it started; the client's index is the authority on the full list, and the plugin is the
  authority on a session's *live* state and transcript. A miss is `404`, never an empty session.
- **A session made a moment ago is the exception, in the index's favour.** Until the harness has written
  it to its store, the client's index does not have it — so the bridge lists every row the plugin has
  that the index lacks, and reads a session from the plugin (named by the client) when the index does
  not know its id. The index still wins where both have a session.
- **Appearance belongs to the plugin.** The agent's avatar and colour are the harness's own state: the
  plugin reads them where the harness keeps them (a file in the agent's home, a table, whatever it is)
  and answers `GET /theme` and `GET /avatar`. `avatar.image` is the plugin's own route (`/avatar`) and
  `avatar.version` is any string that changes when the picture does; the client copies the bytes once
  per version and serves them itself. **A client never reads the agent's machine** — no paths, no SSH,
  no second channel to the harness's host.
- **Session tags are optional and session-scoped.** A session row and detail may carry
  `tags: string[]` — the same tag syntax and limits as agent tags (1–12 tags, each 1–24 characters,
  letters/numbers plus `. _ -`; `#` is stripped). A plugin drops invalid or duplicate entries as it
  reads them. Aviary treats `nsfw` and `intimate` as sensitive: in the person's public mode those
  sessions are hidden from every Aviary surface and suppressed from push notices; private mode shows
  them again. Each plugin reads its own per-session tags file (see `docs/SESSION-TAGS.md`); the bridge
  relays the field and never requires it.
- **Tags are the agent's own file too.** The plugin answers `GET /tags` from the file the agent can
  write with its normal tools, and `PUT /tags` replaces the list atomically; the agent itself is a
  writer, so the plugin reads the file fresh rather than caching it across a restart. The contract's
  limits: 1–12 tags, each 1–24 characters, letters/numbers plus `. _ -`; a leading `#` is a search
  sigil and is not part of the tag; duplicates are case-insensitive. A read **drops** an invalid entry
  (an agent may have hand-edited the file); a write **refuses** it with `400` and the reason, so a
  human's editor can say what to fix. The bridge validates again and reports the reason; a plugin
  without the route is an agent with no tags, never an empty list invented by the client.
- **Scheduled work is read-only.** A plugin that advertises `schedules` answers `GET /schedules` with
  `{ schedules: Schedule[] }`; one without the capability answers `404`. Each row is the agent's active
  scheduled work: `id` and `title` are required, and `kind`, `cadence`, `nextAt`, `lastAt`, `enabled`,
  `sessionId` and `target` are optional — an absent field means the harness does not know, never a
  guess. `cadence` is the harness's own readable rule (`daily 17:00 · Asia/Shanghai`,
  `cron 0 4 * * *`, `every 5m`, `one-shot`), the times are ISO 8601 with an offset, `enabled: false`
  marks a stored schedule that is switched off, and `sessionId` names the session a reminder delivers
  into when it is bound to one. The plugin filters to this agent's own work (DSH's schedule domain is
  host-wide, keyed by session id; aerie's rows are per agent) and omits finished one-shots. The bridge
  normalises the answer onto `Runtime.schedules` in `/api/agents`; absent means this harness cannot
  report schedules, `[]` means it reports none. Aviary reads schedules and never writes them.
- **`create` answers `201` with the session as it is**: empty, and without a title until the harness
  chooses one. It must be in the plugin's own `/sessions` from that moment, or the window that made it
  loses the row on its next refresh. **Create through the harness's own creation path** — the one that
  resolves the default model and composes the agent's preset and tools — and default `cwd` to the
  plugin's own profile workspace. A hand-rolled create measured live (2026-12-05) made an agent with no
  `provider`/`model`, so its first turn died at the provider check, and a plugin default of the host's
  installation root put sessions where the window could neither list nor send to them.
- **`mode`** on a message is `turn` (start one if idle) or `steer` (deliver into the running turn).
  A harness that cannot steer answers `409`, it does not queue silently. A client told `409` for a steer
  may send the same words once more as a turn — the turn ended before the message arrived.
- **A session has a surface: who it is between.** `aviary` (a human, through this client) and `feishu`
  (a human, through a Feishu chat) are user sessions; `dreaming` is the agent's nightly lane; `a2a` is a
  peer conversation between two agents (it carries `peer = { id, name? }`); `other` is the agent's own
  system session (its pinned address for cron/timers), a delegation/subagent — work inside its parent
  user session, named by `lineage = { parentId }` — or anything unattributable. `acceptsTurns` is true
  only for `aviary`. The others are visible and readable, but message, steer, interrupt and media writes
  must be refused with `409`; a client must not send where `acceptsTurns` is false, and a plugin must not
  mark another surface's session writable. The store persists them alike; the binding and its return
  channel are the difference. A DSH pair session or a chat that came through the A2A hub also carries
  an optional `threadId = "thr_…"`: the hub thread it belongs to. A harness with no hub mapping
  omits it; the bridge passes the field through and the window uses it to link a thread to its session.
- **A spoken turn is `voice: true` on a text message.** It asks the harness for a reply suitable to be
  read aloud and lets the DSH plugin attach its voice-turn instruction as non-user context
  (`source.kind: "voice-call"`) instead of inside the human's transcript text, which stays clean for the
  session and dreaming. A voice turn sent while a turn is running supersedes it (the plugin cancels the
  running turn and queues the spoken turn as a new turn). This flag is **not** the `voice` capability:
  the capability means a message may carry an `audio` part, which DSH still refuses.
- **A voice note is `audio` on a message**, and at least one of `text`/`audio`/`files` is required:
  `audio = { mime: "audio/…", data: "<base64>", durationMs? }`. The audio is one content part beside the
  text part, so "both" delivers the sound and the words; a harness that advertises `voice` accepts it.
  The body cap is raised for this route only (12 MiB envelope, 8 MiB decoded audio); other requests keep
  the 64 KiB limit. A harness that accepts text only is sent text only. **Do not advertise `voice` for a
  model that cannot represent audio**: DSH's providers reject the part with `UNSUPPORTED_CONTENT`, and
  because the part remains in the session history every later turn in that session fails too (measured
  live 2026-12-07). DSH therefore answers `415` and its window dictates instead.
- **Files are bytes the harness makes readable to its agent**, not a model part by themselves:
  `files = [{ name, mime, data: "<base64>" }]`, at most 8 files and 8 MiB decoded in total. A harness
  that advertises `files` accepts them in the same message; the plugin writes them where its own agent
  can read them (DSH uses `<workspace>/inbox/<session>/…`) and includes the absolute path in the text
  the model sees. The plugin also projects the files back onto the item so the window shows them, and
  serves their bytes through `GET /attachments`. `images` is a stronger claim: the model itself sees an
  image part. A harness that has not measured a vision model must leave `images` false; an image is then
  delivered as a file the agent can inspect with its tools.
- **The browser's zone rides on the message.** `clientTimeZone` is a canonical IANA name (`Asia/Shanghai`,
  `UTC`). A plugin may put it on the user message source with an `rpcId` — `{kind: "user", rpcId,
  clientTimeZone}` — which is the shape the DSH host's time-context reads; without it the agent is told
  the zone is unavailable. A zone that is not canonical is **dropped**, not passed through: the host's
  validator throws, and a bad client must not fail the turn. Aerie ignores the field.
- **An agent can choose the surface for a file.** `POST /sessions/:id/media` takes a regular file inside
  the agent's workspace (8 MiB) and places it:
  - `placement: "chat"` — attach it to the **next assistant message**, so the window renders a picture,
    audio/video player or file chip in the thread. This is the default for images, audio and video. The
    harness owns the association: aerie queues the file with `sessions.media` and writes it onto the next
    assistant `session_items` row when that reply is recorded (ADR-0050), so every transcript reader sees
    it; the plugin no longer guesses a target or keeps its own copy.
  - `placement: "panel"` — write a self-contained HTML artifact (data URI, 256 KiB artifact cap) that
    appears as a content-panel tab. This is the default for `text/*` and JSON. A file that cannot render
    there is refused with `415`; one whose wrapper exceeds the cap is `413`. The timeline **also** gets a
    file-link attachment on the next assistant message; that link carries the artifact id and its open
    control targets the artifact tab, so the file is never only in the panel.
  - `open: "auto" | "manual"` chooses whether the panel tab joins the strip when it is created
    (default `manual`). `auto` adds the tab quietly in the session the file was sent from —
    it never pulls the panel open and never changes the selected tab; a closed tab stays closed; the link in the
    timeline remains the durable way in after the tab is closed. A closed tab is never reopened
    automatically.
  - `placement: "auto"` is the default and picks by type. A path outside the workspace is refused with
    `403`. The model never has to represent the media: the agent writes or reads the file and calls the
    route before its reply. A panel artifact belongs to the session it was sent from; another session
    never inherits it. An **HTML file** placed in the panel is rendered as that page in the artifact
    sandbox, not escaped into a `<pre>` code block; other text files keep the text card.
- **An agent can speak mid-turn.** `POST /sessions/:id/say` with `{text}` (up to 4000 characters)
  records an assistant line for the session and streams it on `GET /events` as `aviary/say` with
  `{sessionId, item}`. The window appends it to the open transcript immediately; the next transcript
  read includes it too, so a dropped stream loses nothing. It is an interim line, not a turn message:
  it does not enter the host's session history, and the turn's final reply still arrives normally.
  The stream **flushes its headers immediately**, before the first event or heartbeat — an idle stream
  is still an open one, not a hung request. **Spoken lines belong to the newest page only.** They have no seq, are not history, and must not ride
  along on a `before` page; counting them as a page's contents stopped the bridge's log fallback and
  hid older history (fixed 2026-12-09).
  The browser zone's time-context reading carries `Session id: <id>.`, so the agent can address the
  route without guessing among sessions.
- **A failed turn is a field, not a fabricated message.** `GET /sessions/:id` may return
  `lastError: { message, at?, code?, turn? }` when the last turn ended in an error — a provider refusal,
  a timeout, a transport failure. A newer `turn/start` or a successful turn clears it; a paged read
  (`?before=`) must not carry it, because it is a fact about the live tail. A plugin that cannot see turn
  outcomes omits the field. The **list** (`GET /sessions`) carries the same field for a session whose
  failure is in the plugin's live ring, so the rail can mark it without opening the transcript; the
  detail remains the authority after a cold start. The window renders it at the transcript tail as a
  failed turn and as **turn failed** in the session row, for every
  harness; the bridge forwards whatever the plugin says and never invents one.
- **Progress is per task, never per session.** `POST /sessions/:id/progress` upserts a task by the
  agent's own stable `id` (`render-main`, `thumbnail`); a session may carry several at once. `label` is
  plain text, `percent` is clamped 0–100, `etaSeconds` is capped at 24 h, and `state` is `active`
  (default), `done` or `failed`. `GET /sessions/:id` returns `progress: TaskProgress[]`; updates stream
  on `GET /events` as `aviary/progress` with `{sessionId, task}`, removals as
  `{sessionId, taskId, removed: true}`. A finished task is kept for ten minutes and then pruned.
  `DELETE /sessions/:id/progress/:taskId` removes one. The client fills from `percent` when present,
  otherwise from elapsed/ETA capped at 95%; a passed estimate says so without claiming completion.
  Progress is display-only and never enters the model's history.
- **Closing is Aviary visibility, not deletion.** `POST /sessions/:id/close` stores a per-profile
  `aviary-closed.json` flag, streams `aviary/closed` on `GET /events` with `{sessionId, closed}`, and
  marks the Session `closed: true` (list and detail). The window drops it from the rail but keeps it on
  the agent page behind the **closed** toggle; `unclose` brings it back. Harness history is untouched.
  A running turn is refused with `409` — finish or stop first. `GET /closed` lists the ids, so a client
  can hide them even when the plugin's live list is cold after a restart. A plugin without these routes
  simply closes nothing (the bridge falls back to an empty set).
- **Media is a pointer, not a payload.** `attachments` on a `SessionItem` may carry `image`, `video`,
  `audio`, `file` or `ui`; a media-only row has `text: ""` and is still a row, never dropped. A `file`
  part whose MIME is `video/*` (or `audio/*`, `image/*`) is presented by that kind. `GET /attachments`
  serves the bytes and honours `Range` (206 + `Content-Range`), because a browser seeks a clip by byte;
  a `ui` part travels inline and is rendered in a sandbox. A cold session read from a fallback log may
  have no bytes; the client shows the text it has rather than inventing a picture.
- **Artifacts are session content.** `GET /sessions/:id` may return `artifacts` — `{id, kind, title,
  html?|url?, open?, sessionId?}` — and the bridge forwards the array unchanged from whichever plugin
  answered. `html` is inline markup, rendered in a sandbox (`allow-scripts`, opaque origin); `url` must
  be **absolute http(s)**, because the bridge has no artifact byte route and a relative URL would hit the
  SPA shell. `open: "auto"` asks the window to add the tab to the strip quietly, scoped to `sessionId` when
  present (no panel opens, no selection change); absent means the reader opens it. A closed tab stays
  closed. An artifact may exist before
  any transcript item does. Advertise
  `artifacts` in `/describe` only if the plugin can produce them; the client also consumes `ui` parts and
  pictures/files from message attachments, so a harness without artifacts still has a content surface.
  A `file`/`link` attachment may carry `artifact`: the id of the panel artifact its open control should
  target. The DSH plugin's producer is a directory: regular `.html` files directly under the profile
  workspace's `artifacts/<session>/` (at most 8, 256 KiB each) are projected for that session; the
  agent writes them with its ordinary tools. A cold session served from a fallback log has no artifacts:
  the plugin projects them when it serves the session, and the log does not carry them. `GET /sessions`
  is a projection and carries no artifacts; `GET /sessions/:id` is the authority on them. The directory
  is per session: a new session starts empty, and an artifact from another conversation never appears
  in it. An artifact that opts in with `<meta name="aviary-input" content="1">` may also send one text
  line back to its own session through the window; that is a client channel, not a route a harness
  implements — see [`CONTENT-BRIDGE.md`](CONTENT-BRIDGE.md).
- **HTML content can be theme-aware.** Before an `html` artifact or a `ui` part is handed to its
  sandbox, the window prepends a `:root` block with the current standard tokens under `--aviary-*`
  names (`--aviary-surface-0`, `--aviary-text`, `--aviary-accent`, the fonts and radii). The page opts
  in by using them with its own fallback; nothing is overridden, and the session hue is not passed.
  See [`CONTENT-THEME.md`](CONTENT-THEME.md) for the list, the fallback rule and the agent skill.
- **A send to a session the harness has not loaded loads it first**, through the harness's own resume
  path, and only then delivers: after an instance restart every session is cold, and a `409` there made
  every message look undelivered (measured 2026-12-08). `409` now means the harness could not load the
  session either. The first send to a cold session can take a few seconds while it is resumed.
- **Times are ISO 8601 with an offset**, `asOf` is when the harness produced the answer, `updatedAt` is
  the last write to the session. They are different facts and the UI shows both differently.
  **`updatedAt` and every line's `at` are the harness's clock, to the millisecond**, because a client
  derives unread from them (SPEC §5.2): a chat is new when `updatedAt` passes the moment the person last
  saw, and the new messages are the agent lines after the last line they saw. `asOf` must never stand in
  for `updatedAt`: a row that looked freshly written on every read would be unread on every read.
  Measured 2026-12-12 on both harnesses — `2026-12-12T12:14:48.327Z`.
- **The transcript is windowed by the harness**, not the client: the last few turns, a bounded number of
  tool rows, output clamped. A client may ask for more with `before`; it must not be handed megabytes.
  The response carries `cursor` — the oldest line this page shows — and `hasMore`, which says whether
  a `before=<cursor>` page would contain anything. `before` is a sequence number, not an item id; a page
  explicitly older than the cursor may legitimately be empty, with `hasMore: false`. `hasMore` counts
  rows that become items: a run of turn markers behind the cursor is not a page, and a mid-turn `say`
  line is not history on an older page. **A plugin's ring starts
  at its oldest event, not the session's**: after a harness restart an older page may be empty even
  though the transcript log has it. The bridge fills that page from the log and consults the log before
  answering `hasMore: false`; the plugin's own answer stays a window over what it currently holds.
- **Handlers never throw into the harness.** A broken client must not stop an agent.
- **Loopback only.** The plugin binds `127.0.0.1`; Aviary's backend is the only thing that talks to it,
  and it is the only thing on the LAN.
- **`a2a` is the optional communication adapter.** A plugin that advertises `a2a` serves
  `POST /a2a/requests` (hub→plugin delivery, idempotent by request id), the agent-facing local
  `POST /a2a/to-person` (hub→plugin delivery of this agent's line to a person, said in a chat and
  returned as `sessionId`), `POST /a2a/send` (including workspace `files` upload and `sessionId` for a
  person), `GET /a2a/agents` (the directory), `GET /a2a/sessions` (pair sessions and chats),
  `GET /a2a/requests/:id`, `POST /a2a/requests/:id/reply|progress|cancel` and
  `GET /a2a/threads`, and reports lifecycle transitions to the hub with its runtime token. It maps
  the hub request into its harness and never talks to another runtime directly. The wire contract,
  lifecycle, policy and standard-A2A edge mapping are in [`AVIARY-MESSAGES.md`](AVIARY-MESSAGES.md). The
  agent's client (`aviary.py` / `aviary.mjs`; `a2a.py` / `a2a.mjs` are the same client under its older
  name) is a thin client of these local routes; there is no `--from`, because the hub derives identity
  from the runtime token.

## Who implements it

| harness | implementation | transport | what it serves |
|---|---|---|---|
| DSH | `harness-plugin/` (`dsh-aviary`, cordis) | runtime channel; opt-in debug loopback | the profile's **complete persisted session list** (titles/status from the harness's own `session/list`), transcripts including **cold sessions after a restart**, steering, interrupt, create, attachments (range), files (workspace inbox), artifacts (per-session folder), media (outbound chat/panel), failed-turn `lastError`, schedules (from `@deepseek-ai/dsh-schedule`, filtered to the profile's sessions), `a2a` adapter — approvals not wired; no `voice` or `images` (its providers accept text, and vision is unmeasured) |
| aerie | `aerie-plugin/` (`aerie`, python) | runtime channel; opt-in debug loopback | sessions, transcript, approvals, steering, interrupt, attachments (inbound + outbound media + uploaded files), files (workspace inbox), artifacts (panel), media, say, close/unclose, progress, failed-turn `lastError`, schedules (the `schedules` table + armed timers), SSE — no create, no audio input |

The transport is the **runtime channel**: the plugin opens one outbound WebSocket to
`<bridge>/api/runtimes/channel`, authenticates with a per-agent runtime token, and answers the same
routes on it. It is bidirectional — calls down, replies and events up. The bridge never connects to the
harness host and holds no SSH key to it; the loopback port is for local debugging only. A token is
minted with `server/admin-cli.mjs runtime-token --agent <id>`, and only its SHA-256 is stored.

The **plugin owns the harness's persisted store**: DSH reads its profile's store, compressed log and
its own `session/list`; aerie reads its SQLite. The bridge has no store reader, log reader or RPC
credential, so moving a runtime to another host needs no bridge change.

## Why this exists

Three side channels were shimmed to get the first real data (2026-12-04): a zstd session log read off
disk (DSH), SQL over SSH with sudo (aerie), and a CLI with no transcript. Each of those is a
private format that the window does not own. The contract moves the mapping to the harness that knows
its own semantics, and leaves Aviary as a client.

The bridge marks every runtime with how it is being read — `plugin`, `cli` or `file` — so the debt is
visible in the product instead of living in a commit message.

## Fallback ladder

1. `plugin` — this contract, preferred.
2. `cli` — a harness CLI that emits JSON (no harness today; the tier stays for one that does).
3. `file` — a private store read (DSH's session log, aerie's SQLite).

The bridge prefers 1, falls back to 3 when the plugin is absent or unreachable, and says which one it
used. A plugin that is down must never make the window go dark.
