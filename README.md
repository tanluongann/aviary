# Aviary

**The web front door for agent harnesses.**

An aviary is where you keep and *look at* many birds — which is what this is for a fleet of agents: one
place to see them, read what they've done, and talk to the one you mean. It is the frontend for the
`aerie` harness first, and deliberately not only for it: DSH answers the same connector contract, and
whatever comes next plugs into the same seam.

Status: **running** (2026-12-04). The UI, the bridge and the harness plugins exist, and the app reads
a live fleet (DSH instances and aerie). It writes too: a new session can be started on a DSH agent from its
group, a message sent into it, and the reply is read back while the turn runs — proven against a stub
harness on a laptop and on agent-host. `SPEC.md` is the contract everything is built
against, `TESTPLAN.md` maps every clause to the test that holds it, `docs/HARNESS-API.md` is the plugin
contract.

## Media, voice, and stopping

The transcript is not text-only. A harness may attach an **image**, **video**, **voice note**, **file**
or a sandboxed **UI payload**; Aviary renders it inside the message, plays voice notes in place, and
serves the bytes through the bridge with HTTP ranges so a clip can seek. The bytes stay with the
harness's plugin — Aviary copies nothing. A media-only row is still a message.

The composer's mic has three modes: **voice** records/sends the audio note, **transcript** dictates
editable words, and **both** sends the note with its words. The choice is remembered. The mic and a
linked drop arrow form one split control: the arrow selects the mode and the button's icon changes
with it (mic, transcript, both, or — on the macOS shell — the phone for a voice call). Clicking the
button is a toggle — it starts recording and clicking again stops/sends; transcript leaves the words
in the field for review. While recording — and in voice call mode — the button carries the chat's
accent and pulses, and the field becomes one clean status bar; in a call, clicking it again ends the
call (no separate stop button on the call bar). `MediaRecorder`
captures the note. In
Chrome/Safari the Web Speech API produces live words; the macOS desktop shell's Chromium has no speech
service, so the shell records the clip, converts it to a 16 kHz mono WAV, and transcribes it on release
with a bundled macOS Speech-framework helper (`SFSpeechRecognizer`, on-device when supported). No
Aviary transcription server is involved; without the helper the desktop shell records voice notes only. If
browser recognition fails mid-recording the note continues without it; a failed macOS helper
transcription reports the reason (and `both` falls back to sending the recording).
A harness advertises whether it accepts an audio part. **This fleet does not**: DSH's DeepSeek
providers cannot represent audio and aerie's write is text, so where the harness takes files a
recording travels as an audio file beside its transcript; a text-only harness disables the audio modes
and still offers dictation. Recording stops itself at 120 seconds and never leaves the microphone open
when the session closes.

On the macOS shell, the composer's voice popover also offers **voice call**: a hands-free local loop
(`AviarySpeech.app` AEC/VAD/on-device ASR + barge-in) sends each spoken utterance as a text-only session
message marked `voice: true`; DSH gets a short spoken-reply instruction as hidden context, replies are
read aloud through the bridge's ElevenLabs call stream (progressive PCM into the native helper), and a
new spoken turn interrupts a pending turn. Because the turns are ordinary session messages, the
transcript stays in the session the agent and its dreaming read.

A **paperclip** appears when the harness advertises `files`: the plugin writes each file into the
agent's own workspace and the model gets a pointer, so a file arrives without pretending the model can
represent a part it cannot. Eight files, 8 MiB in total; an image or a clip is still an attachment in
the transcript.

An agent can put a file in the thread or the panel: `POST /sessions/:id/media` with `placement: "chat"`
attaches it to the next reply, `placement: "panel"` creates a self-contained artifact tab **and** leaves
a link in the timeline, and `auto` picks by type. `open: "auto"` adds the tab to the strip quietly
(no panel opens and the selected tab does not change; a closed tab stays closed); `manual` leaves it
to the click. A path outside the agent's workspace is refused.

A running turn shows **stop** beside its status, for sessions and tasks alike. The composer stays open
for a steer. Stop is offered only where the harness advertises it, and the UI waits for the harness to
say the turn ended rather than inventing a stopped state.

**A failed turn is visible.** A harness plugin reports the last turn's failure as
`Session.lastError` — the harness's own message, code and turn — and the transcript shows a failed-turn
card at the tail, where the reply would have been. A newer or successful turn clears it; the UI has no
harness branch. DSH and aerie fill the same field, and a future codex/claude/hermes/openclaw plugin uses
the same contract (`docs/HARNESS-API.md`).

**Work is a rail above the composer, not a message.** The agent's live tasks and the files it produced
sit in condensed pills: one task pill with a round ring and the in-progress/finished/failed counts in
the same pill, and one files pill. Both expand upward into a bounded work panel — task rows with rings,
and file bullets that open the content panel. The transcript no longer carries a progress bubble or a
flat artifact-chip row, so a long task label or a pile of files cannot push the conversation around.

## Content panel

Generated UI and documents have their own surface. A session's **artifacts** — inline HTML or an absolute
URL — become tabs in a right-hand panel; so do `ui` payloads, pictures, and Markdown / text / HTML files
opened from a message, a URL entered by hand, or a link in an agent's reply. Tabs close individually and
the panel reopens with them; its width is remembered. Inline media still reads in the message, with an
explicit **open** control for the panel.

On a wide window the panel is a third column. Below 1180 px it is a full-height sheet: back or its X
closes it and returns to the same conversation. Inline payloads run with `sandbox="allow-scripts"` and no
same-origin, so a dashboard works but cannot touch the window; a website keeps its own origin and is
embedded only if it permits framing. OpenUI and OpenDashboard are producers of `ui`/`html`, not
dependencies. Plugins push session-level content by returning `artifacts` in the session detail; message
attachments work everywhere. A DSH agent produces an artifact by writing a regular `.html` file under
`artifacts/<session>/` in its own workspace — the plugin projects it for that session, and the panel
sandboxes it.

## Downloads, releases and updates

Installers are published from version tags (`v0.3.4`, …) or a manual version by
`.github/workflows/release.yml`: the macOS arm64 DMG/zip, the signed Android APK, `SHA256SUMS` and
`latest.json` are attached to a **GitHub Release** on this repository.

- [Releases](https://github.com/tanluongann/aviary/releases/latest) — current DMG, zip, APK and
  checksums.
- A hosted deployment may also mirror the same files under its origin:
  `https://<origin>/downloads.html` (linked from Settings → *download apps*) and
  `https://<origin>/downloads/latest.json` — the update manifest (version, relative links, SHA-256
  checksums) the macOS shell polls; `SHA256SUMS` sits beside it.

The web UI loads live from the origin, so its content updates on deploy. The **Android app** is a native
WebView shell around that same web client (see [`mobile/README.md`](mobile/README.md)): it keeps every
web feature and deploy while adding native safe areas, themed bars, Back handling, file uploads,
downloads, sharing and a bridge-address screen; it keeps the same package and signing key, so it upgrades
in place. **iOS** in the same `mobile/` project remains the native Compose Multiplatform client with
browser-approved device sign-in; device signing/TestFlight is deferred. Deploying a hosted instance is a
separate private CD; it is not part of this repository. The macOS shell has a built-in self-hosted
updater: it checks `<origin>/downloads/latest.json` on launch and every 6 hours, downloads and
SHA-256/codesign-verifies the new zip, stages it, and offers **Restart to Update**; a normal quit or the
menu installs the swap. Until an Apple Developer ID is configured the macOS build is ad-hoc signed, so
the first DMG launch needs *Open Anyway* in Privacy & Security. See
[`desktop/README.md`](desktop/README.md) for the feed and install details and
[`mobile/README.md`](mobile/README.md) for native builds and updates.

## The problem

Feishu is excellent at *reachability* — a message lands on a phone from anywhere, and no agent is
exposed to the internet. It is poor at *interaction*: one chat per agent, tables and rich content
render badly, long tool traces bury the answer, and there is no first-class notion of a session.

Aviary keeps Feishu as the pager (one-way, out of band) and adds the surface where work actually
happens: a web app that renders sessions, shows which harness each is running on, and can display
generated UI (dashboards, artifacts) next to the conversation.

Feishu's own sessions are not hidden — DSH keeps one store and the window lists it. They are marked
`feishu` and read-only: Aviary never writes into another surface's conversation.

## Principles

1. **Agents are the root; sessions are the unit of work.** Neither is a chat thread by definition, and
   a model is a *transient* attribute of a session, never a structural one.
2. **The connector is the only place that knows a harness.** Aerie's `scope="conscious"`, DSH's
   profile ports — none of those words reach the UI.
3. **Nothing inbound to a harness.** Connectors dial out to loopback/tailnet endpoints. The frontend
   never speaks to an agent runtime directly.
4. **Optional by capability, not by branch.** If a harness lacks a thing, its connector says so and
   the UI degrades; there is no `if harness == aerie` in the frontend.
5. **Feishu stays as the pager.** Notifications keep going out the existing path; Aviary does not try
   to replace push on day one.

## Repo layout

```
SPEC.md                    the contract — model, connector API, UI, security, milestones
DESIGN.md / PRODUCT.md     the visual world, and who this is for (one page each)
TESTPLAN.md                every SPEC clause → the test that holds it
docs/DEPLOY.md             deploying the bridge server: Node, systemd, TLS, auth, fleet, runtime tokens
docs/HARNESS-API.md        the harness plugin contract (contract 1)
docs/CONTENT-THEME.md      the --aviary-* theme handed to HTML content, and its skill
docs/CONTENT-BRIDGE.md     the one text line an opted-in artifact may send back to its session
docs/MULTI-USER.md         authentication, people, grants, agent admins, threat model
examples/rpg/              The Lantern Vault — an agent-run RPG that exercises the content channel
src/                       the frontend (React + Vite, fixtures-first, one token file)
server/                    the bridge: dist/ and /api on one origin — no CORS, no browser credentials
harness-plugin/            dsh-aviary — DSH's side of the contract (a cordis plugin)
aerie-plugin/              aviary — aerie's side (a python plugin); outbound runtime channel, debug port 9218
deploy/                    sample systemd unit and harness plugin configs
tests/                     Vitest cases; a fixture is the same object a connector returns
```

## Run it

One Node process serves the built UI and the API on the same origin, so the browser never holds a
harness credential. It needs **Node 22.12+, 24, or 26+** (the Vite 8 / Vitest 5 toolchain does not ship
Node 23/25 builds) — the DSH log fallback decompresses zstd with Node's own `zlib`, and on anything
older the bridge fails at import, before it listens:

```bash
npm ci
npm run build
AVIARY_AUTH=off AVIARY_FLEET=server/fleet.example.json node server/app.mjs 4173   # http://127.0.0.1:4173/
```

`AVIARY_AUTH=off` is a loopback development door and is refused when `NODE_ENV=production`. The
production setup — a systemd service behind an HTTPS reverse proxy, Better Auth/passkeys, the fleet
roster, runtime tokens for outbound harness plugins, backups and upgrades — is documented in
[`docs/DEPLOY.md`](docs/DEPLOY.md).

Voice input needs a secure context (`getUserMedia` does not exist on plain `http://`), so a deployment
serves HTTPS (a TLS reverse proxy, or `tailscale serve` on a private host). The browser's own speech
recognition is Chrome/Safari; Firefox has no dictation. The macOS desktop shell has no Chromium speech
service either, but its bundled helper transcribes recordings on release with the system Speech
framework (first use asks for Speech Recognition permission), while the browser/PWA keeps live Web
Speech dictation.

## Sign-in and the human in the window

The bridge authenticates people with its own local identity provider (Better Auth over SQLite:
discoverable passkeys, admin-minted one-time sign-in links and, when SES is configured, emailed
six-digit sign-in codes), or an external OIDC IdP when `AVIARY_AUTH=oidc`. The first admin and any
seeded people are configured with `AVIARY_BOOTSTRAP_*`; after first boot, people, grants and sign-in
links belong to the admin console (`/admin`). `GET /api/me` returns the signed-in person — their
profile, role and preferences — and the window hydrates that user's preferences before it mounts.
See [`docs/DEPLOY.md`](docs/DEPLOY.md) for setup and [`docs/MULTI-USER.md`](docs/MULTI-USER.md) for
the access model.

Preferences — scheme, text size, accent, rail and panel widths, the last selection, per-session colours
and the agents hidden from the rail — live in `data/preferences.json` keyed by user id;
`PUT /api/me/preferences` is the durable copy and `aviary.user.<id>.*` in the browser is only its cache.
The old unscoped `aviary.*` keys are read once as the migration source. The rail footer carries the
person, settings and the scheme toggle; when the bridge serves notes (SPEC §2.8), the rail list opens
with the signed-in person's avatar as the **notes-to-self** group (`+` for a new note, a `…` for the
person's page, the note rows underneath, rendered with the same session row as a chat's sessions).
A note is a self-addressed session — the signed-in human is both sender and recipient — and rides the
same session pipeline as a chat (the fleet poll, browser cache, detail retries, transcript cache and
outbox) through the bridge's self source (`/api/self/sessions*`), rendered as a standard writable
`aviary` session with the person in the header, the standard composer with dictation/voice messages
and files, and the standard content panel Home (person hero, title rename, tags, colour, files and
delete); the command palette lists notes in the sessions group. Its storage stays private: `data/notes.json` (`AVIARY_NOTES`) and
`notes-blobs/` (`AVIARY_NOTE_BLOBS`) keyed by user id, atomic at 0600, never an agent session and never
shared. The person's page (`?view=you`, also in the command palette) reuses the agent page's frame to
list the person's sessions with agents (notes stay in the rail group) and to edit their display name
inline; `PATCH /api/me` changes only the caller's own display name (trimmed, 1–200 characters, audited
as `profile.update` without the value). Settings has the account and the show/hide choice per agent (hidden agents stay in the
command palette and on their page). Only an admin sees a control-plane link, and only when the host
sets `AVIARY_CONTROL_PLANE_URL`. The conversation colour lives in the content panel's home tab; the
chat header is one band at every width.

## The fleet is configuration, and it is the deployment's

The repo contains **no roster of anyone's agents**. The deployment owns a file — `AVIARY_FLEET`, normally
`/etc/aviary/fleet.json` — describing its agents: each DSH agent's id, name and display host; each other
agent's runtime (kind, host, instance, runtimeId). Legacy `rpc`/`plugin`/`endpoint`/`sshHost` fields are
optional and validated if present. Add or retire an agent by editing that file: the bridge re-reads it
when it changes, so there is **no rebuild and no restart**. A malformed roster — bad JSON, a duplicate or
unsafe id, an invalid port, a harness kind the bridge has no connector for — is refused loudly, and a
later broken edit keeps the last good roster.

`server/fleet.example.json` is the shape, with two placeholder agents. Nothing in the code names a real
agent, host or port; runtime tokens are minted separately and each plugin dials out to the bridge over
the runtime channel ([`docs/DEPLOY.md`](docs/DEPLOY.md)).

The fixtures under `tests/fixtures/` are test data: the tests load them, and the app never does.

## An agent's appearance is its file

An agent owns its avatar and its chat colour, and the surface is a file in its own home — one it can
write with the tools it already has:

- **DSH** — `~/.dsh/profiles/<profile>/aviary-theme.json`
- **aerie** — `~/.aviary/theme.json`

```json
{ "hue": 288, "avatar": { "hue": 24, "initials": "C", "image": "avatar.gif" } }
```

`hue` colours the conversation; `avatar.hue`/`initials` are the monogram; `image` names a file beside
the theme (gif/png/jpg/webp, ≤ 4 MB — an animated gif animates). **The harness plugin reads it** — the
plugin is part of the harness, so that file is its own business — and answers `GET /theme` and
`GET /avatar`. Aviary then **copies the bytes into its own store** (`data/avatars/`, or
`AVIARY_AVATARS`) the first time it sees a version, and serves `/api/agents/<id>/avatar` from it. The
bridge never reads an agent's files and never SSHes for a picture; the window never depends on the
harness being reachable, and if the harness goes away the last copy stays. Anything invalid — a hue
outside 0–359, an image name that is not a bare file, a broken file — is "no theme", never an error; the
roster's hue is the default. The human's per-session pick still wins for the conversation, and never
moves the avatar.

[`docs/AGENT-APPEARANCE.md`](docs/AGENT-APPEARANCE.md) is the version written for the agents themselves.

**Tags are the agent's own too.** A short list in a file beside the appearance (`infra`, `media`,
`research`) that the agent can rewrite with its normal tools; the plugin serves it, and a human with the
per-agent manage grant edits it through the same plugin. The agent page shows it as words; the command
palette indexes it, so `#infra` finds that agent and narrows the palette to its conversations. See
[`docs/AGENT-TAGS.md`](docs/AGENT-TAGS.md) and the
[`aviary-tags` skill](docs/skills/aviary-tags/SKILL.md).

**Private/public mode hides sensitive sessions.** A session can be tagged `nsfw` or `intimate` by its
agent (a per-session file read by the plugin) or marked by the human in the session header; public
mode removes those sessions from every Aviary surface, counts and notifications. See
[`docs/SESSION-TAGS.md`](docs/SESSION-TAGS.md) and the
[`aviary-session-tags` skill](docs/skills/aviary-session-tags/SKILL.md).

HTML content can follow the app's theme too. Before an artifact or `ui` payload is handed to its
sandbox, Aviary injects the current standard tokens under `--aviary-*` names; a page opts in with a
fallback of its own. See [`docs/CONTENT-THEME.md`](docs/CONTENT-THEME.md), and
[`docs/skills/aviary-content/SKILL.md`](docs/skills/aviary-content/SKILL.md) for the agent-facing
skill.

## Harness plugins

Two harnesses answer the contract today, each in its own harness's plugin system:

- `harness-plugin/` — **`dsh-aviary`**, a cordis plugin for DSH. It owns the profile's persisted
  session index, reads cold transcripts from its own store, and opens the runtime channel to the bridge;
  a loopback port (9211–9216) is opt-in debug only. Sessions, transcript, steering, interrupt, create,
  attachments.
- `aerie-plugin/` — **`aviary`**, an aerie plugin for aerie-host. It reads aerie's SQLite and opens the
  runtime channel to the bridge; port 9218 is opt-in debug only. Sessions, transcript, approvals,
  steering, interrupt, inbound files, artifacts and media; no session creation.

The plugin is the contract and owns the harness's data: aerie reads its SQLite, DSH its profile's store
and `session/list`. The bridge holds no store reader, log reader or RPC credential; the runtime's
`implementation` is `plugin` or absent.

```bash
# per DSH profile (~/.dsh/profiles/<agent>/package.json)
"dsh-aviary": "link:/home/aviary/repos/aviary/harness-plugin"
# plus "dsh-aviary" in dsh.profile.bundles — the plugin's cordis.patch.yml carries the row and the port
```

A plugin change loads on that instance's next restart, and nothing else is needed. A plugin that is down
must never make the window go dark.

## Non-goals

- **A2A is a hub-dependent channel, not a chat product.** Agent↔agent and agent↔human traffic runs
  through Aviary's authenticated communication hub (`docs/AVIARY-MESSAGES.md`): one message/task/file
  mechanism, an agent-readable directory (`GET /api/a2a/runtime/directory`, client `aviary agents`) and a
  separated administration console at `/admin` (a standalone browser page) with a merged roster
  (profiles, runtimes and autonomous agent onboarding links), one combined access & interests matrix
  (categories + hover summary) and people & grants, with shared list/detail management and avatars. The same administration API is open to an **agent admin** — any agent an administrator
  marked as admin in its details panel (including a deployment admin token account listed as a
  no-runtime row) — so an agent admin (or a test harness) manages people, agents and configuration
  through the same routes the console uses and reads its own contract at `GET /api/admin`
  (`docs/MULTI-USER.md` §2.1). There is no peer-to-peer path; A2A, H2A and H2H share the same
  matrix-gated channel. Existing harness peer sessions stay readable. An agent has one client,
  `aviary`: a message to another agent goes to that agent's plugin as a request, and a message to
  a person (`aviary send user:<id> --session <chat>`) goes to the sender's own plugin, which says it
  in the agent's chat with that person — the person's next turn there is the reply.
- **No task entity.** Aerie's tasks are projected as session-shaped rows (see `SPEC.md` §3.4).
- **No chat-platform features** — no presence, federation, channels, threading-of-threads, or E2EE.
  Those are a chat product's problems and they are why Slack/Matrix were rejected as the base.
- **No OpenUI dependency.** Generated UI is a pane; OpenUI is one possible producer of its content.
- **No CLI wrapping.** If a harness only exposes a terminal, it is out of scope.

See `SPEC.md` for the model, the connector contract, and the milestones.
