# The artifact's line back

A document in the content panel is agent output in a frame with scripts and an **opaque origin**
(`sandbox="allow-scripts"`, never `allow-same-origin`). It cannot read the window's DOM, storage or
cookies, and it cannot call the bridge API: a request from the frame is cross-origin with no cookie
and no CORS response. For a document that needs input — a game, a form-like board, a decision — the
only safe return path is a `postMessage` through the window that already holds the session.

That path is opt-in, text-only, and scoped to the artifact's own session.

## Opt in

The document includes the marker in its head:

```html
<meta name="aviary-input" content="1">
```

Only an **artifact** tab (`artifact:…`, not a `ui` part, a fetched file or a URL tab) with that marker
gets the bridge. An ordinary dashboard stays one-way.

## The helper

Before the document's own scripts, Aviary inserts one small script:

```js
window.aviaryContent.send(text)  // → parent.postMessage({ aviary: 1, type: "send", text }, "*")
```

The page may use it from its first script. A page that already defines `window.aviaryContent` keeps
its own object; the helper does not overwrite it.

## Messages

Frame → window:

```json
{ "aviary": 1, "type": "send", "text": "MOVE: attack" }
```

- `text` is a string, trimmed, 1–4000 characters. Anything else is ignored.
- The window accepts it only from the mounted artifact frame's own `contentWindow`, only with the
  frame's opaque origin (`"null"`), and only when the session can take a write.

Window → frame:

```json
{ "aviary": 1, "type": "turn", "state": "running" }
{ "aviary": 1, "type": "ack", "ok": true }
```

- `turn` is posted on load and whenever the session's status changes. The page uses it to disable its
  controls while the agent works — the panel's next artifact read can take up to the poll interval.
- `ack` answers every accepted `send`: `ok: false` means the line was refused (a read-only surface, an
  unreachable runtime, or a session that does not accept turns). The page should say so, not pretend
  the move happened.

## What a send becomes

The line is sent through the composer's own path as a normal user message for that session. It appears
in the transcript immediately, attributed to the reader; if a turn is already running it is a steer,
exactly as if it had been typed. There is no game-specific or artifact-specific route, and no new
harness contract field: any harness that can take a user message can play.

The same gate as the composer applies: `composerState(session).enabled` and the runtime's availability.
A session Aviary does not own (Feishu, another surface's, a task report) refuses the line and answers
`ack: { ok: false }`.

## State and reloads

The panel replaces the tab's HTML when the artifact changes and reloads the frame; a theme switch
rebuilds the `srcdoc` too. The frame has no storage that survives, so the document must carry its own
state in its markup, and the agent must rewrite the whole artifact after a move. Do not rely on page
state between turns: the authoritative state belongs in the agent's files, and the artifact is a view
of it.

## Trust boundary

Artifacts are agent output. An opted-in artifact can therefore emit user turns for the session the
agent already writes to — it is a channel to its own agent, not a second API surface. The existing
guards still hold: only a writable session, only the mounted frame, only text, never HTML or objects,
and the line is visible in the transcript. Multi-user attribution (who authored a line, and whether a
turn came from a person or from a document) is the M7 design in `MULTI-USER.md`; until then a line
sent this way is the reader's.

## What is not here

- No artifact asset route: CSS, scripts and images travel inline (256 KiB per artifact).
- No server push that an artifact changed; the panel learns on its next session read.
- No `ui`-part input: inline payloads in the transcript do not get the helper.
- No direct HTTP from the frame: no cookies, no CORS, no bypass of the window's checks.

## Where it lives

- `src/lib/content.ts` — `hasArtifactInput`, `artifactSendFrom`, `withArtifactBridge`.
- `src/components/ContentBody.tsx` — `ArtifactFrame`: the ref, the source/origin check, the turn/ack
  posts.
- `src/components/ContentPanel.tsx`, `src/App.tsx` — the gate and the composer path.
- Tests: `tests/content.test.ts` (message rules), `tests/content-bridge.test.tsx` (source check and
  acks).
