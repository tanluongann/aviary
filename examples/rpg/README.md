# The Lantern Vault

A small agent-run RPG that validates Aviary's content channel end to end. The board is one artifact;
the player's buttons are artifact→session messages; Hazel is the game master; every beat rewrites the
board. It is a demo and a test fixture, not part of the app.

```
panel (game.html) --MOVE: …--> user turn --> Hazel --> engine.mjs --> state + game.html --> panel
       ^                                                                                  |
       +--------------------- turn / ack state, via the panel ----------------------------+
```

## What it exercises

- an artifact that auto-opens, follows the light/dark theme, and is rewritten in place;
- the opt-in artifact channel (`docs/CONTENT-BRIDGE.md`): a button becomes a real user turn, the
  frame gets `running`/`idle` and an ack, and a read-only session is refused;
- mid-turn `say`, per-task `progress`, and `media` in the chat, all through Hazel's plugin;
- the 256 KiB artifact cap and the absence of a byte/asset route: CSS, JS and art travel inline;
- state surviving a reload, a tab switch and a theme switch because it lives in the agent's files,
  not in the frame.

## Local checks

```bash
node --test examples/rpg/engine.test.mjs
npm run typecheck && npm test && npm run build
```

A smoke run writes nothing outside a temporary workspace:

```bash
mkdir -p /tmp/lantern-vault
node examples/rpg/engine.mjs new  --session smoke --workspace /tmp/lantern-vault --seed 7
node examples/rpg/engine.mjs move --session smoke --workspace /tmp/lantern-vault --move search
node examples/rpg/engine.mjs move --session smoke --workspace /tmp/lantern-vault --move onward
node examples/rpg/engine.mjs move --session smoke --workspace /tmp/lantern-vault --move attack
```

The last command prints the beat JSON; open `/tmp/lantern-vault/artifacts/smoke/game.html` to see the
board (the Aviary theme variables are absent there, so it uses the fallbacks).

## Art

The scenes are drawn by `engine.mjs` as inline SVG, so every beat has art without an image model. The
one shipped picture, `art/portrait.svg`, is sent through the media route on the opening turn. `--art`
accepts a generated image (PNG/JPEG/WebP/GIF/SVG, ≤160 KiB) when a GM has one; this deployment has no
image generator, so the procedural scenes are the default.

## Install on the host

The kit belongs at `<workspace>/games/rpg` so the engine's default workspace (`../..`) and the
`games/rpg/state` path agree. For Hazel on this deployment:

```bash
install -d ~/.dsh/hazel/games
rm -rf ~/.dsh/hazel/games/rpg
cp -R examples/rpg ~/.dsh/hazel/games/rpg
```

Do **not** copy `examples/rpg` into the workspace's `artifacts/` root; the plugin only projects
`artifacts/<session-id>/*.html`.

## Start a session

Create a new session in Aviary with Hazel (a session Aviary owns — Feishu and other surfaces are
read-only), then send this, replacing the two bracketed values:

```text
You are the game master for The Lantern Vault. Read `games/rpg/GAME.md` and start a new game for this
session. Your workspace is `[workspace]`; this session's Aviary plugin base is `[plugin-base]` (for
example `http://127.0.0.1:9213`). The board is an artifact; the player's moves arrive as `MOVE:`
messages from its buttons.
```

The plugin port is the `plugin` number next to `hazel` in the deployment's fleet file; the workspace is
her DSH profile (`~/.dsh/hazel` by default). The setup message is the only place the port belongs — the
kit itself is deployment-agnostic.

## Validation checklist

1. The opening beat auto-opens the board in the right panel; it is readable in dark and light.
2. A button sends `MOVE: …`: the line appears in the thread immediately and the session goes running.
3. While the turn runs, a `say` line appears over SSE and the board's controls are disabled.
4. On an art/slow beat, the work pill shows the `beat` task; it finishes.
5. The board updates after the turn — HP, focus, gold, foe, log and scene all agree with the reply.
6. The opening picture (or the Warden's) appears in the thread and the Files pill opens the board.
7. Stop a turn mid-beat: the board is unchanged, the line is marked, and the controls re-enable when
   the session is idle.
8. Close the panel and reopen it; switch tabs; switch theme; reload the page. The board returns with
   the current state.
9. Try a Feishu or other-surface session: the buttons and the composer cannot write; the frame gets
   `ack: false` and says so.
10. On a phone-width sheet: the board fits, the buttons are reachable, the log scrolls.

## What this validated

Fill this in after the run: timings (send→line, send→new board, poll latency), anything that failed,
and the follow-ups (an artifact-changed event instead of the 5 s poll, an artifact asset route, player
attribution).
