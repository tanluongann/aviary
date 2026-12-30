# dsh-aviary — the Aviary harness API for DSH

A cordis plugin, mounted in a DSH profile like `dsh-feishu-mini`, that answers
[`docs/HARNESS-API.md`](../docs/HARNESS-API.md) over the outbound **runtime channel** it opens to the
bridge (a loopback port is opt-in debug only). It owns the profile's persisted session index and cold
transcripts, and replaces the two things the bridge was doing to DSH from outside: decompressing
`~/.dsh/sessions/*/session.v4.jsonl.zstd`, and pushing a message through the RPC with no answer.

Status: **contract 1**, live on DSH instances on agent-host since 2026-12-04.

## What it answers

| route | what it does |
|---|---|
| `GET /describe`, `GET /health` | the handshake: agent, runtime, `primarySessionId`, capabilities, and which services the host actually offered; both answer on the adapter-only door too, so a watchdog can probe the discovery URL |
| `GET /sessions` | every session in the profile's persisted store, plus the live ring; titles/status/model come from the harness's own `session/list` when the `rpc` port is configured |
| `GET /sessions/:id` | the live transcript when the ring has it, else the persisted log (a cold session after a restart) — projected from the harness's own events |
| `POST /sessions/:id/messages` | `{ text, mode, voice? }`: `turn` starts one (`agent.followup`), `steer` goes into the running one (`agent.steer`), and `409` when there is no turn to steer. `voice: true` injects a short spoken-reply instruction as next-step context (`source.kind: "voice-call"`, hidden from Aviary's transcript projection) and, for a running turn, cancels it and queues the spoken turn as a fresh turn instead of steering. An `audio` part is refused with `415`: DSH's providers cannot represent it |
| `POST /sessions/:id/interrupt` | stops the running turn (one method, never both `interrupt` and `stop`) |
| `POST /sessions` | creates a session (`aviary-<uuid>`) when the host's `agents` service can |
| `GET /attachments/:session/:id` | the bytes of an image / video / file / voice part, or a `ui` part's markup; honours `Range` (206) so a clip can seek |
| `GET /events` | `text/event-stream` of `status` / `item` / `approval` events, 15 s heartbeat |
| `GET /debug` | the discovery seam: what the host offers right now (keys, prototypes, store size) — this is how the mapping was measured instead of guessed |
| `GET\|PUT /tags` | the agent's own tags, from `aviary-tags.json` in its profile; read fresh on every request, so the agent's own edit needs no restart |
| `GET /voice` | the agent's own read-aloud/call voice, from `aviary-voice.json` (`{voiceId, modelId?}`) in its profile; read fresh, validated, `{voice: {}}` when none (docs/AGENT-VOICE.md) |
| `GET /schedules` | the profile's active scheduled work (daily, weekly, cron, every, one-shot reminders), read from `@deepseek-ai/dsh-schedule`'s host-wide catalog and filtered to this profile's sessions; advertised only when the profile mounts the schedule service |
| session `tags` | optional per-session tags from `aviary-session-tags.json` in the profile (`{"sessions": {"<id>": ["nsfw"]}}`), read fresh on the list and detail; see `docs/SESSION-TAGS.md` |
| `POST /a2a/requests` | the Aviary communication adapter: an idempotent hub-delivered request mapped into the `a2a-<sender>-<agent>` pair session; lifecycle events (`started`, `progress`, `completed`/`failed`) report back to the hub with provenance |
| `POST /a2a/to-person` | the other half of the adapter: an idempotent hub-delivered line of this agent's to a person, said in a chat chosen by the same session routine (named chat, purpose, context, recent, new) and returned as `sessionId`; its `aviary/say` event carries `notify: true` so the person's window gets a push |
| `POST /a2a/send`, `GET /a2a/requests/:id`, `POST /a2a/requests/:id/reply\|progress\|cancel`, `GET /a2a/threads`, `GET /a2a/sessions` | the local agent-facing adapter door; the plugin supplies its runtime token and the hub derives the sender (no `--from`). `/a2a/send` takes `sessionId` for a message to a person (the chat to say it in); `/a2a/sessions` lists pair sessions and chats with their ids. The thin client is `aviary.py` (or `aviary.mjs`; `a2a.py` / `a2a.mjs` are the same client under its older name), reading `.aviary.json` — falling back to `.aviary-a2a.json` — from the workspace |
| `POST /a2a/admin` | the administration door, for an **agent admin** only: `{method, path, body}` is forwarded to `/api/admin/*` with the plugin's runtime token and nothing else is. The hub decides whether this agent holds the tenant admin role — a member agent's call comes back `403`. `aviary admin` prints the guide (who the agent is, what it may set, every route); `aviary admin PATCH /api/admin/a2a/policy --data '{"cells":[{"from":"planner","to":"builder","access":true}]}'` edits one cell. The admin switch is in the agent's console details panel; a deployment token account is named by token hash (`AVIARY_ADMIN_TOKENS`) |

A `file` part whose MIME is `video/*` (or `audio/*`, `image/*`) is projected as that kind, so a host
that calls a clip a file still gets a player. Media-only messages (`text: ""` plus a media part) are
rows, not gaps. **No `voice` capability:** DSH's DeepSeek providers answer `UNSUPPORTED_CONTENT` for an
audio part, and the part stays in the session history, so every later turn fails too (measured live
2026-12-07). Aviary's mic therefore dictates for DSH; the contract keeps `voice` for a harness whose
model accepts audio.

## Two rules it obeys

- **It never invents a field.** A title the plugin has not seen and a timestamp it does not know are
  *absent* from the payload, not the session id and not "now". The client's own index knows the real
  title, and an invented one overrides it (measured: every row in the window was renamed to its uuid
  until this changed).
- **It never throws into the harness.** Every route is wrapped; a broken client cannot stop an agent.
- **It never asks the bridge to reach it.** With a `bridge` and `token`, the plugin opens the one
  outbound WebSocket and answers on it; the bridge does not dial the loopback port.

## The runtime channel

One outbound WebSocket per instance to `<bridge>/api/runtimes/channel`, authenticated with a runtime
token. It is bidirectional: the bridge sends calls down, the plugin sends replies and `/events` frames
up. The routes below are unchanged — the same handler answers the loopback server and the channel.

```yaml
- insert:
    - id: aviary
      name: 'dsh-aviary'
      config:
        host: 127.0.0.1
        rpc: 9207                    # the harness's own session/list port
        bridge: https://agent-host.example.ts.net
        token: avr_REPLACE_ME        # node server/admin-cli.mjs runtime-token --agent fennel
        agent: fennel               # optional; the token already names the agent
        runtime: dsh-fennel
        # debug_port: 9211           # opt-in loopback API for local curl
```

The loopback port is debug-only; production binds nothing and uses the channel. The plugin reads the
profile's persisted store and its compressed log itself, so the bridge never touches `~/.dsh`. `ws` is
the plugin's one dependency: install the aviary checkout with `npm ci` (the profile links it).

## Install

In a profile directory (`~/.dsh/profiles/<agent>/`):

```jsonc
// package.json
"dependencies": { "dsh-aviary": "link:/home/aviary/repos/aviary/harness-plugin" },
"dsh": { "profile": { "bundles": ["@deepseek-ai/dsh-base", "dsh-feishu-mini", "dsh-aviary"] } }
```

Then add the row to the profile's `cordis.patch.yml` (or let the bundle's own patch carry it):

```yaml
- insert:
    - id: aviary
      name: 'dsh-aviary'
      config: { host: 127.0.0.1, rpc: 9207 }
```

The debug port is opt-in (`debug_port`), one per instance if you use it (9211–9216); production needs
none. The `rpc` port is the harness's own, 9201–9207.

```bash
sudo systemctl restart dsh-<agent>     # the plugin loads with the profile
curl -s 127.0.0.1:9211/describe | jq .
```

## Enroll into Aviary (admin invitation)

The Aviary admin creates the agent — its id must be this DSH profile's name — and gives it the
one-time onboarding link from its **Agents** details panel. The agent (or its operator) runs the
bootstrap command printed on the link page:

```bash
d=$(mktemp -d) && curl -fsSL https://<aviary>/api/onboarding/enroll.mjs -o "$d/enroll.mjs" \
  && node "$d/enroll.mjs" "https://<aviary>/api/onboarding#<token>"; rm -rf "$d"
```

The bootstrap inspects the link, installs this plugin into the DSH profile from the bundle (a failed
install leaves the one-time link unused), claims the link at `POST /api/onboard` for an active runtime
and its runtime token, writes `~/.dsh/<profile>/aviary-enroll.json` (0600) and verifies the first
directory call. It then prints the exact plan for the profile: restart it so the plugin opens the
runtime channel, test with `aviary.mjs agents`, set the agent's avatar (`aviary-theme.json` plus a
portrait beside it), and announce success in a new Aviary chat with the administrator
(`aviary.mjs send user:<admin-id> "…" --purpose onboarding`). The legacy pending-runtime
`/api/enroll` flow remains for compatibility.

## What it deliberately does not do

- **No approvals round-trip yet.** The host exposes `approval.request` / `approval.decide` and the
  plugin reports them in `/debug`, but the contract's `POST /approvals/:id` is not implemented — the
  window still advertises `approvals: false` for DSH. Wiring it is the next step, not a guess.
- **No history for a cold session.** A session that has emitted nothing since boot is not in the ring,
  so `/sessions/:id` answers `404` and the bridge falls back to the log. Serving cold history would mean
  asking the harness to *load* a session, which can take a lease — a decision, not a shortcut.
