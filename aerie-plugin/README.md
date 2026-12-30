# aviary (aerie side) — the harness API for aerie

An aerie plugin (a directory under `/opt/aerie/plugin/` with a `plugin.yaml` and an entry class) that
answers [the Aviary contract](../docs/HARNESS-API.md) over the outbound **runtime channel** it opens to
the bridge (a loopback port is opt-in debug only). It replaces the window's ugliest surface:
`ssh coral sudo sqlite3 -json /var/lib/aerie/aerie.db`, mapping a schema the window did not own.

Status: **contract 1**, live on aerie-host (`coral`) since 2026-12-04.

## Where it sits

```
/opt/aerie/plugin/aviary/plugin.py            the plugin (root-owned, 644 — aerie runs as aviary)
/opt/aerie/plugin/aviary/plugin.yaml          manifest: entry plugin.py:AviaryPlugin
/etc/aerie/agents/coral/plugins/aviary.yaml  per-agent config: host, port, bridge, token
```

`PluginManager` (`aerie/plugins.py`) spawns one `aerie.plugin_runner` child per configured plugin when
the **agent** starts, so a new plugin or a config change needs `agents.restart <id>` on the management
socket — not a supervisor restart:

```bash
/opt/aerie/.venv/bin/python -c "
from aerie.config import load_config
from aerie.mgmt.client import MgmtClient
c = load_config('/etc/aerie/aerie.yaml')
print(MgmtClient(c.mgmt_socket).call('agents.restart', {'agent_id': 'coral'}))"
```

## The runtime channel

With `bridge` and `token` in `aviary.yaml`, the plugin opens one outbound WebSocket to
`<bridge>/api/runtimes/channel` and answers the routes below there. The bridge never connects to port
9218 and holds no SSH key to this host. The channel is bidirectional: calls down, replies and `/events`
frames up; the loopback server stays for local debugging.

```yaml
# /etc/aerie/agents/coral/plugins/aviary.yaml
host: 127.0.0.1
# port: 9218                                    # debug-only; production is channel-only
bridge: https://agent-host.example.ts.net   # or http://192.0.2.20:4173 on the LAN
token: avr_REPLACE_ME                             # node server/admin-cli.mjs runtime-token --agent coral
runtime: aerie-main
```

`websockets` must be importable in aerie's venv (15.x here). Without it the plugin logs a warning and
stays on the loopback API instead of failing the agent.

## What it answers

| route | what it does |
|---|---|
| `GET /describe` | handshake: contract 1, the agent, `primarySessionId` (the `scope='conscious'` session), what it implements |
| `GET /sessions` | every session (root, dreaming lane, and `child:` sessions as read-only a2a) plus the tasks attached to them, as session-shaped rows (SPEC §3.4) |
| `GET /sessions/:id` | the windowed transcript from `session_items` joined to `events`, with inbound media's blob pointers, chat media aerie attached to the item, and pending approvals for that session's tasks |
| `GET /sessions/task-<id>` | one task: objective, result ref, error |
| `GET /health` | the same payload as `/describe`; answers on the adapter-only door too, like `/describe`, so a watchdog can probe the discovery URL |
| `GET /attachments/:session/:id` | inbound voice-note / image bytes and queued chat media from the content-addressed blob store, after a SHA-256 and size check, with `Range`; also serves panel files this plugin copied and files a human uploaded into the workspace inbox |
| `POST /sessions/:id/messages` | `chat.send` on the management socket — conscious session only; `mode: turn` starts a turn, `mode: steer` joins the running foreground turn (aerie routes a same-scope `chat.message.received` into it); optional `files` are written to `<workspace>/inbox/<session>/` and the model gets their paths |
| `POST /sessions/:id/interrupt` | `tasks.cancel` for the running task in that session |
| `POST /sessions/:id/say` | display-only mid-turn line; never enters aerie history or model context |
| `POST /sessions/:id/media` | chat: `sessions.media` on the management socket, so aerie attaches it to the next reply; panel: copy the workspace file into a session-scoped artifact |
| `POST /sessions/:id/close` / `unclose` | Aviary visibility flag, not a harness archive; refused while a turn is running |
| `GET /closed` | the session ids this agent has closed in Aviary |
| `GET\|PUT /tags` | the agent's own tags, from `aviary-tags-<agent>.json` in the state dir; read per request, so the agent's own edit needs no restart |
| `GET /voice` | the agent's own read-aloud/call voice, from `~/.aviary/voice.json` (`{voiceId, modelId?}`); read fresh, validated, `{voice: {}}` when none (docs/AGENT-VOICE.md) |
| `GET /schedules` | the agent's recurring schedules from the `schedules` table, with the next armed occurrence and last firing from `timers`; dreaming carries its session id, digests their peer target |
| session `tags` | optional per-session tags from `aviary-session-tags-<agent>.json` in the state dir (`{"sessions": {"<id>": ["nsfw"]}}`), read fresh on the list and detail; see `docs/SESSION-TAGS.md` |
| `GET /events` | SSE: `aviary/say`, `aviary/closed`, `aviary/progress` |
| `GET|POST /sessions/:id/progress` | display-only task progress (per task id), persisted in a per-agent sidecar |
| `DELETE /sessions/:id/progress/:task` | remove an obsolete progress task |
| `POST /approvals/:id` | `requests.answer` with the option id (`approve`, `deny`, …) |
| `POST /a2a/requests` | Aviary communication adapter: an idempotent hub-delivered request sent as `chat.send` into the conscious session; `turn_end` reply detection and explicit `reply`/`progress`/`cancel` report back to the hub |
| `POST /a2a/to-person` | Aviary adapter: an idempotent hub-delivered line of this agent's to a person, said in the conscious session as a display-only line (no running turn needed) with `aviary/say` `notify: true`; returns that session as `sessionId` |
| `POST /a2a/send`, `GET /a2a/requests/<id>`, `POST /a2a/requests/<id>/reply\|progress\|cancel`, `GET /a2a/threads` | local agent-facing adapter door; the plugin holds the runtime token and the hub derives identity |

Capabilities advertised: `sessions`, `transcript`, `approvals`, `steering`, `interrupt`, `attachments`,
`files`, `artifacts`, `media`, `progress`, `stream`, `theme`, `tags`, `schedules`, `a2a`. **Not** `create` (aerie has no way
to make a session), not `voice` or `images` (the message write takes text; files are pointers into the
agent's workspace, never model content parts).

**The dreaming report is published.** The dreaming session (`workflow:dreaming`, titled **dreaming**)
carries the latest finished pass as an HTML document (`Dream pass — <date>`) built from its own last
reply — headings, bullets, bold, italics and inline code, rendered in the Aviary theme. The id is
stable, so each night updates the same document; the report sits in the dreaming session's files and
content panel, and the lane's transcript keeps every pass. Dreaming is its own session, not a file in
the main conversation.

Session rows and details carry `model: {provider, model}` from the agent card's `pinned_model`.
Aerie records the model that actually served a turn (and the turn index) on its reply event
(`effect.chat.reply`, or `effect.feishu.send` with `auto: reply`); the transcript item surfaces it as
`servedBy` when present. The session-level field stays the configured model; an item with no reply
event (a message, a model's own send) carries no per-turn model.

Media has two directions. **Inbound** (a Feishu voice note or picture) is an
`events.payload.attachment` with a `blob_ref`; the transcript row carries the words, and the plugin
joins the event to serve the bytes. **Outbound chat media** is queued by this plugin through the
management command `sessions.media`: aerie validates the workspace file, copies the bytes to its own
blob store, and attaches the pointer to the next assistant `session_items` row when that reply is
recorded (aerie ADR-0050). The plugin no longer copies chat media or projects it by timestamp; it
reads `session_items.attachments` and serves the bytes from the `session_media` registry row. Panel
artifacts remain the only file copy this plugin keeps. It never writes the database itself.

The media mapping, stored item attachments, integrity check and range parser have a standalone test
that stubs the aerie imports:

```bash
python3 -m unittest discover -s aerie-plugin -p 'test_*.py'
```

## The two rules

- **Reads use aerie's own access layer**: `aerie.db.Database(path, readonly=True)` on the same WAL file
  the supervisor writes, queried through `Database.query`. A read-only handle cannot take a write lock,
  and there is no second schema to drift.
- **Writes go through the supervisor**: `chat.send`, `tasks.cancel`, `requests.answer` over
  `MgmtClient(config.mgmt_socket)`. The plugin never writes the database itself — events, leases and the
  outbox belong to the process that owns them.

## Reaching it from another host

The plugin dials the bridge — the runtime channel above — so the bridge never connects to this host,
holds no SSH key to it, and the harness stays invisible to the LAN. The loopback port is for local
debugging only; there is no tunnel any more.

## Deploying a change

```bash
scp aerie-plugin/plugin.py coral:/tmp/plugin.py
ssh coral 'sudo cp /tmp/plugin.py /opt/aerie/plugin/aviary/plugin.py && sudo chmod 644 /opt/aerie/plugin/aviary/plugin.py'
ssh coral '... agents.restart coral ...'   # the agent process reloads its plugins
curl -s 127.0.0.1:9218/describe               # prove it, do not assume it
```

Chat media needs the aerie side deployed first: `sessions.media` (and `session_items.attachments`)
ship in aerie migration 0035 / ADR-0050. Deploy aerie, then this plugin.

This directory is the source of truth. The aerie repo's `make deploy` now **excludes**
`plugin/aviary/` (and `config/skills/aviary-content`), so an rsync there cannot revert or delete the
installed plugin; install it with the commands above.

## Known gaps

- **A live approval has not been decided end to end.** The mapping (id, label, stale, bad option) is
  tested against a fake management client; the real `requests.answer` path needs a pending request, and
  none was pending at 2026-12-04 20:5x.
- **A live send has not been made.** `chat.send` is the command `aerie chat` uses, and the plugin calls
  the same thing; pushing a turn into her channel is a side effect, so it was left for the owner to
  trigger from the window.
