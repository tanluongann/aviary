---
name: aviary-content
description: Use Aviary's --aviary-* theme variables when writing an HTML artifact or UI payload, and know the contract for delivering one (media route, placement, limits, refusals) so the page follows the app's theme and the delivery actually lands.
---

# Aviary content

When you write HTML that Aviary will show — an artifact in the content panel or a `ui` payload in the
transcript — use Aviary's theme variables instead of hard-coding the app's chrome.

Aviary injects this into your document before your own styles:

```css
:root {
  color-scheme: dark | light;
  --aviary-surface-0: …;
  --aviary-surface-1: …;
  --aviary-text: …;
  --aviary-text-muted: …;
  --aviary-line: …;
  --aviary-accent: …;
  --aviary-font-sans: …;
  --aviary-font-mono: …;
  --aviary-radius-md: …;
}
```

The full list is in Aviary's `docs/CONTENT-THEME.md`. The essentials:

- page background `var(--aviary-surface-0, #ffffff)`
- cards/bands `var(--aviary-surface-1, #f5f5f5)`
- body text `var(--aviary-text, #1a1a1a)`, secondary `var(--aviary-text-muted, #555)`, metadata
  `var(--aviary-text-faint, #777)`
- borders `var(--aviary-line, #dddddd)`
- links/live marks `var(--aviary-accent, #0a7f5a)`
- fonts `var(--aviary-font-sans, system-ui, sans-serif)` and `var(--aviary-font-mono, monospace)`
- radii `var(--aviary-radius-md, 8px)`, `…-lg`, `…-xl`

## Talking back

An artifact that needs the human's input can send one text line back to the conversation. This is
opt-in, artifact-only, and text-only:

```html
<meta name="aviary-input" content="1">
```

With that marker in the head, Aviary injects `window.aviaryContent.send(text)` before your scripts.
Call it on a button or a key press:

```js
aviaryContent.send("MOVE: attack");
```

- The line goes through the composer's path as a **user message for this session** (a steer if a turn
  is already running). It is visible in the transcript as the reader's line; it is not a hidden event.
- At most 4000 characters. Send one action per call; do not send narration this way — `say` is for
  that.
- Listen for the replies: `{aviary:1,type:"turn",state:"running"|"idle"}` disables controls while the
  agent works, and `{aviary:1,type:"ack",ok}` says whether the line was accepted. `ok:false` means the
  session is read-only or the line was refused; say so instead of pretending it was sent.
- The frame is **reloaded** when you rewrite the artifact (and on a theme switch), so page state does
  not survive. Keep the authoritative state in your own files and rewrite the whole view after each
  move.
- Feature-detect `window.aviaryContent`. If it is absent, the window predates the channel; ask the
  reader to type the move in the composer instead.
- Only a panel **artifact** gets the helper. A `ui` payload in the transcript and a website tab do
  not.

The full rules, including the source check and the trust boundary, are in
[`docs/CONTENT-BRIDGE.md`](../../CONTENT-BRIDGE.md).

## Media

`POST /sessions/:id/media` places a file already in your workspace. It is **one-shot and blind**:

- `placement: "chat"` (the default for images, audio and video) attaches the file to your **next assistant
  message**. Queue the media call as your **last tool call** in the turn, or it lands on a tool card or the
  following turn instead of the reply.
- `placement: "panel"` (the default for text/JSON) writes a 256 KiB HTML artifact and also leaves a file
  link in the timeline; `open: "auto" | "manual"` decides whether its tab joins the strip quietly
  (the panel is not pulled open and the selected tab does not change; a closed tab stays closed). An `.html` file is
  rendered as a page in Aviary's sandbox (scripts run, same-origin is not granted); any other text file
  is shown as text. To show markup as source, send it as `.txt`.
- There is **no recall and no render check** from your side. You cannot see the browser; ask the human to
  confirm the picture shows and the player plays. To correct it, send another file and say so.
- The path needs **your current session id**. It is in the time-context reading as `Session id: …`
  (and in the `<session-id>` segment of `<workspace>/inbox/<session-id>/…`); never guess between
  sessions that are running at the same time.
- The file must be inside your workspace (8 MiB cap); a path outside it is refused with `403`. A panel
  artifact belongs to the session it was sent from.

### What refuses it, and what silently does not appear

- **`409 this session belongs to another surface; it is read-only in Aviary`** (DSH) — the first gate,
  before the path checks. Only a session whose `surface` is `aviary` accepts media or `say`. A Feishu
  session (your `primarySessionId`), a cron session or an A2A session is refused no matter how correct
  the body is. On aerie, only the conscious session accepts a message from the window.
- `400` empty file or missing `path`; `404` no such file; `403` exists but resolves outside the workspace
  (a nonexistent outside path returns 404 first, so test containment with a file that exists);
  `413` over 8 MiB; `415` when `placement: "panel"` is asked for something that cannot render — panel
  accepts images/audio/video, `text/*` and `application/json`, nothing else.
- **8 artifacts per session directory, silently** — the plugin sorts the directory and slices, so a ninth
  `.html` in `artifacts/<sid>/` simply never shows. Prune old ones when a conversation produces many.
- The 256 KiB panel cap is measured **after** the document is generated: a non-HTML file is embedded as a
  `data:` URI, and base64 inflates by 4/3, so ~190 KiB of source is the practical ceiling, not 256 KiB.
- **`meta.json` is not a delivery receipt**: on DSH it is `{}` for a manual artifact and only holds
  `{"<name>.html":{"open":"auto","sessionId":…}}` when `open: "auto"`. To prove a delivery, stat the
  `.html` file itself.

## Speaking mid-turn

`POST /sessions/:id/say` with `{"text": "on it — checking now"}` while your turn is running. The line
appears in the Aviary thread immediately over the live stream; it does **not** end the turn and is not
part of the host's history, so keep it to a sentence. Use the session id from the time-context reading.
At most 4000 characters.

## Showing task progress

For a long job with a credible estimate (a video render, a batch, an upload), post progress so the human
sees it in the chat bubble and in the content panel's from-the-agent list. Progress is **per task**, not
per session — several jobs can run at once:

```
POST /sessions/:id/progress
{ "id": "render-main", "label": "Rendering the video", "percent": 35, "etaSeconds": 180 }
```

- `id` is **yours and stable** for that job (`render-main`, `thumbnail`, `upload`). Call again with the
  same id to move that bar; a new id is a new task. Do not make a new id for the same job.
- `percent` and `etaSeconds` are optional but one of them should be present for a useful bar. If only
  an ETA is given, the bar fills with time and stops at 95% — never call it complete for it.
- Update at real milestones, or when the estimate changes. Finish with
  `{ "id": "render-main", "state": "done" }`; `state: "failed"` if it failed. Remove an obsolete task
  with `DELETE /sessions/:id/progress/render-main`.
- Use it for work over ~30 seconds, not for ordinary thinking or a single tool call.
- It is display-only: it does not enter the model's history and does not change the turn.

## Closing a session

When a chat is finished — especially a test or a scratch conversation — close it so it leaves Aviary's
rail:

```
POST /sessions/:id/close     → { "ok": true, "sessionId": "…", "closed": true }
POST /sessions/:id/unclose   → { "ok": true, "sessionId": "…", "closed": false }
```

This is **Aviary visibility, not harness deletion**: the history stays, the session remains on the
agent page under its *closed* toggle, and `unclose` brings it back. A running turn cannot be closed
(`409`) — finish or stop it first. Use the session id from the time-context reading, and don't close
the session you are still working in.

## Rules

- **Artifacts are session-scoped.** Write a session's HTML under
  `<workspace>/artifacts/<session-id>/`, or use `POST /sessions/:id/media` with `placement: "panel"`.
  Never write the workspace's `artifacts/` root: a new session must not inherit another conversation's
  documents.
- **Always give a fallback** — the file may be opened directly in a browser, where the injected
  variables do not exist.
- **Do not tint the document with the conversation's hue.** Aviary does not pass the session colour;
  content is paper, not the chat's voice.
- **The frame is sandboxed** (`allow-scripts`, opaque origin). No parent DOM, storage or cookies.
  The only things crossing are the theme variables in and, for an opted-in artifact, one text line
  out (`aviaryContent.send`).
- **A theme switch reloads the frame**, so do not rely on page state surviving it.
- A plain website opened as a URL tab is not themed; this contract is for HTML you hand to Aviary.
