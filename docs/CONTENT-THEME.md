# The content theme contract

Aviary shows two kinds of HTML in a sandbox: an **artifact** in the content panel, and a **`ui`
payload** inline in the transcript. Both run in their own document, with an opaque origin
(`sandbox="allow-scripts"`, no `allow-same-origin`). That isolation means they **cannot inherit the
window's `:root`** — a page that writes `var(--surface-0)` gets nothing.

Before the HTML is handed to the frame, Aviary prepends one style block to its `<head>` (or before a
fragment's markup):

```css
:root {
  color-scheme: dark;
  --aviary-surface-0: #161616;
  --aviary-surface-1: #202020;
  /* …the rest of the table below… */
}
```

The page **opts in**: it uses the variables where it wants the app's standard theme. Nothing is
overridden, so a document that deliberately looks like white paper still does.

## Variables

All names are namespaced; the raw app tokens are not exposed.

| variable | what it is |
|---|---|
| `--aviary-surface-0` | the page: the pane and the app background |
| `--aviary-surface-1` | the card: a header, a panel, an input, the composer |
| `--aviary-surface-2` | the one step above the card: a hover, a raised control, a popover |
| `--aviary-surface-3` | the same step as `surface-2` (kept for compatibility) |
| `--aviary-surface-rail` | the rail; it shares the card tone |
| `--aviary-text` | body text |
| `--aviary-text-muted` | secondary text |
| `--aviary-text-faint` | metadata |
| `--aviary-line` | an input or popover border |
| `--aviary-line-strong` | a stronger border |
| `--aviary-accent` | the live/send colour (the human's accent hue) |
| `--aviary-accent-ink` | text on an accent fill |
| `--aviary-warn` | wants a human |
| `--aviary-danger` | late or broken |
| `--aviary-font-sans` | the UI face (Inter with the system fallback) |
| `--aviary-font-mono` | the code face (Geist Mono) |
| `--aviary-radius-sm` | 6 px |
| `--aviary-radius-md` | 8 px |
| `--aviary-radius-lg` | 12 px |
| `--aviary-radius-xl` | 16 px |

The values are read from the live table in `src/tokens.css` when the frame is built, so they follow
the app's dark/light selection, text scale and accent hue. There is no second palette to maintain.

## Use it with a fallback

```html
<style>
  body {
    margin: 24px;
    background: var(--aviary-surface-0, #ffffff);
    color: var(--aviary-text, #1a1a1a);
    font: 14px/1.5 var(--aviary-font-sans, system-ui, sans-serif);
  }
  .card {
    background: var(--aviary-surface-1, #f5f5f5);
    border: 1px solid var(--aviary-line, #dddddd);
    border-radius: var(--aviary-radius-lg, 12px);
    padding: 12px 16px;
  }
  .run { color: var(--aviary-accent, #0a7f5a); }
  .late { color: var(--aviary-danger, #b3261e); }
</style>
```

The fallback is not decoration: the same file may be opened directly in a browser, where Aviary's
style block does not exist.

## Rules

- **It is opt-in.** Aviary never rewrites the page's background, type or colours. A report that is
  deliberately white paper is valid.
- **The session hue is not passed.** A document is paper, not the conversation's voice; the chat's
  agent tint stays in the chat.
- **A theme switch rebuilds the frame.** The `srcdoc` changes, so any state inside the document
  (scroll, form values, a running chart) is lost. Persist nothing important in the page; an
  interactive artifact keeps its state in the file the agent rewrites.
- **A `url` tab is a website**, in its own origin, and is not themed. Only inline `html` and `ui`
  payloads receive the variables.
- **No parent access.** The frame has scripts but an opaque origin: it cannot read the window's DOM,
  storage or cookies. The variables are the only way in; a document that opts into `aviary-input` may
  send one text line back — see [`CONTENT-BRIDGE.md`](CONTENT-BRIDGE.md).

## Where the agent is told

The developer contract is this file. The agent-facing instruction is the skill at
[`docs/skills/aviary-content/SKILL.md`](skills/aviary-content/SKILL.md); install it in each agent's
own skill directory (`~/.dsh/<agent>/skills/aviary-content/SKILL.md`) when that agent is expected to
write Aviary content. The app does not read that file; it is the agent's authoring guidance.

The implementation is one hook: `useContentTheme()` in `src/lib/useContentTheme.ts` reads the current
scheme and tokens, observes `<html data-theme>`, and returns the wrapper used by
`ContentBody` (panel) and `Media` (inline `ui`). The pure helpers — `CONTENT_THEME_VARS`,
`contentThemeCss`, `withContentTheme` — live in `src/lib/content.ts`.
