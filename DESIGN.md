# Aviary — design system

Impeccable v4.13.1 (Apache-2.0) is installed as a local skill and governs taste and verification; this
file is the project's own contract. **Mode: Operate** — precision over expression.

## The world

A dark workspace with **two columns** — one toned tree of chrome (agents, each opening its own sessions)
and the reading pane — plus an optional **content panel** on a wide window. Almost no rules — **a pane is
a tone, not a box** — with one hairline at each column seam (the rail's right edge, the content panel's
left edge), so the third column is not the only seam that has a rule.

**The administration console is a standalone browser page (`/admin`), not embedded in the client.**
The client's administration entry opens a new browser tab (or hands the URL to the system browser in
the macOS shell); legacy `/?view=admin…` links redirect there. Its quiet flat side navigation — **overview**,
**agents**, **users**, **access & interests** — sits on the rail tone, with one section at a time on the
page tone and its own scrolling body. Like the client rail, the side navigation collapses to a 72 px
icon strip (brand mark, section glyphs with tooltips, back, avatar and scheme toggle) through the
sidebar toggle in the brand row; the choice is remembered per person and ignored on the phone-width
top strip. The overview summarizes fleet, users and channel counts.

**Agents and users are one directory grammar.** Each is a page header with one primary action (add
agent / add user), a searchable master list with a count and avatar-bearing rows, and a detail pane of
titled cards beside it. Creating a record is a focused dialog with only the required fields (the id is
derived from the name unless typed); the list is never crowded by a permanently open form. Rows carry
the portrait when one exists — the agent's own appearance file image, or a person's identity-provider
photo — falling back to the monogram on the agent/seed hue. Status is a small text badge, not a colour
alone; errors sit inline in the dialog or detail. A list's empty, loading and filtered-no-results states
are distinct, and the no-results state offers a clear-search action. Detail cards hold the profile,
the participant's own from/to access & interests matrix slices, runtime & onboarding and service-account
trust for an agent, or the profile, the same matrix slices, sign-in link, agent access and status &
removal for a person (disable/re-enable plus an inline-confirm remove, with the last active admin
protected); the save button stays with its card and is disabled until something changed. The sign-in
link uses the same link box as agent onboarding and keeps the one-time link for copying when mail is
unavailable.
The access &
interests matrix has one cell per ordered pair of agents and users carrying category summaries
(`access yes` / `access no`, `interests 5`) with a hover summary and one editor panel (access is a
yes/no toggle; interests are expected topics) whose edits apply automatically without a save button —
each one a targeted server patch, so the window never rewrites the matrix from a copy of its own.
Editing panels are tones, not bordered boxes. Its rows use the
same wash for selection as the app. On a narrow window the side navigation folds into a scrollable top
strip and the back control stays at the right edge.

**The neutrals are one graphite base with white laid over it** (measured 2026-12-04 from a harness the operator
called good — *"font size and colors and contrast"*): a `#161616` page, a `#202020` card shared by the
rail, headers, session cards and inputs, a `#2b2b2b` hover, a selected row at +10 % white, ink at
`#f5f5f5`, and no blue in the greys. The first palette was a tinted
near-black, so the text was legible but the regions never separated. One thing is deliberately **not**
copied: the reference's secondary text sits at 2.2–3.6 : 1 and its placeholder at 2.2 : 1. Every token
here clears 4.5 : 1 on every surface it is used on, so Aviary's secondary text is a step brighter than
the reference's.

**Borders.** A 1 px stroke costs two more to make it read and turns a page into a table. Rules survive
only on the things that are genuinely fields — the composer, the sheet edge, the popover — and on
**list cards** (2026-12-29): a list in settings, the agent page or the content home is one bordered
card holding its rows, with one 1 px rule between items; it is the card that groups the list, not a
border around every row. Everything else separates by tone step and air. The operator, 2026-12-04: *"too many borders, objects don't use space
wisely, colors are not harmonious"* — the version before this one had 30-odd outlined chips, pills and
tiles and four competing hues. The lines themselves were softened 2026-12-10 (*"the borders are too
contrasty with the backgrounds"*), then reduced to one rule: **every edge is the text colour at
`--border-luminosity` (4 %)** — a field, a popover and a column seam all use `--border`; `--border-strong`
(8 %) is only for a focused field. A tinted edge would mix its hue at the same luminosity
(`color-mix(in oklab, var(--accent) var(--border-luminosity), transparent)`), so no border can read
louder than another. The tree's active thread is a *state*, not an edge, and keeps its own token.

**Colour carries three intent meanings and no more.** sunset coral = live / writable / the thing you
send and unread; mint stays the running/thinking and agent-category status colour; amber = it wants a
human; rose = late or broken. One **structural blue** marks the `main`/`nightly` lane labels (rail,
header, agent page) — a lane fact, deliberately distinct from the sunset accent that says a session is
writable. Neutrals do all the rest. No gradients, no glass, no one-sided accent bars, no kickers above
headings, no unicode glyphs standing in for icons.

## Tokens are the theme (`src/tokens.css`)

The only file allowed to contain a colour literal. Components ask for semantic names:

- surfaces, three tones: `--surface-0` (page), `--surface-1` (card: rail, headers, cards, inputs) and
  `--surface-2` (hover/raised); `--surface-3` is the same step as `--surface-2`, and `--surface-rail` is
  the card tone
- overlays `--fill-hover`, `--fill-selected`, `--bubble-user`: a wash of the text colour over whatever is
  underneath, so one token is a hover on the rail, in a menu and on a button
- lines `--border` (the only edge), `--border-strong` (focus), `--border-luminosity` (the one knob)
- text `--text`, `--text-muted`, `--text-faint`, `--text-accent`
- intent `--accent` (default: the V mark's `--sunset-hue` 44), `--warn`, `--danger` plus their `*-ink`
  for text on fills; `--text-unread`, `--unread-dot` and `--tint-unread` pin unread to that sunset hue
  even when the accent is recoloured, while the fixed status hues stay put
- tints derived with `color-mix()`: `--tint-accent`, `--tint-warn`, `--tint-danger`, `--tint-unread` — a
  theme change propagates without editing a component
- space on a 4 px rhythm (`--space-1..6`), radii (`--radius-sm|md|lg|xl|pill`), a type scale with no
  in-between sizes (`--text-xs..xl`), `--head-h`, `--composer-min`, `--focus-ring`, `--shadow-pop`, `--tap`

`tests/tokens.test.ts` fails if any `#hex`, `rgb(`, `hsl(` or `color-mix` literal appears outside this
file. That is how "no hardcoded colours" stays true after I stop looking.

**One size for almost everything.** The scale is 12 / 13 / 14 / 16 / 18 px off one multiplier: 14 is the
body, a row, a control and a heading; 13 is a secondary row or a command; 12 is metadata. A step is a
pixel, not a statement — hierarchy comes from colour and weight, not from shrinking the type. Before the
restyle the scale ran 11 / 12 / 13 / 15 / 18, and the tree was set in 12 px titles over 11 px meta.

## Component system (`src/ui/`)

Small, owned primitives with one API each — `Surface`, `Stack`, `Button`, `Chip`, `Tag`, `Banner`,
`Icon`, `Meter`. They are consumed by feature components (`AgentRail`, `SessionList`, `SessionDetail`)
and never the reverse. Radix primitives (Popover, Tabs, Tooltip) are the documented next step when this
needs menus, dialogs or comboboxes; the token layer does not change when they arrive.

**Icons** are authored SVG in one stroke weight (`Icon`, 16 px, `currentColor`) — never unicode glyphs.

## Rows: one anatomy for both navigation columns

The agent rail and the session list are the same kind of thing — navigation — so they share one row
system rather than two designs. A row is `lead · body`:

- **lead** — a 24 px monogram avatar for an agent (a circle, no ring, hue from the agent id) or a 16 px
  glyph for a session (task → branch, wants a human → alert, conversation → thread). No lead *box*: a
  filled tile with a border around a 14 px icon is furniture that costs 28 px per row and says nothing.
- **body** — a two-column grid: title and age on line one, one meta line spanning both on line two.
  The age (`5m ago`) is a column down the right edge; the meta line holds words, not pills — `main`, the status,
  `needs a decision`, the deadline — separated by 8 px of air and by colour, never by an outlined chip.
- **meta is a sentence, not a grid**: `task · waiting · needs a decision · approval · overdue by 4m`
  reads left to right in one line; adding separators made wrapped lines end in a stray dot, so the
  separation is space and colour.

**A closed chat leaves the rail, not the record.** The agent can close and unclose a conversation (a
test, a finished task); a session is closed when the harness says so explicitly or reports a terminal
status (`done`, `failed`, `cancelled`, `archived`…). Closed sessions are absent from the rail and stay
on the agent page behind its **closed** toggle, marked with the word. This is Aviary visibility, not a
harness archive — the transcript is untouched and unclosing returns the row. One predicate
(`isClosedSession`) decides for every harness, so an aerie task and a DSH chat leave by the same rule.

**Unread is what is new since the human looked** (2026-12-12). Three marks, in three places, one
meaning each:

- a chat that moved carries a **heavier title** (600) and a mark at the end of its meta line: the
  number of new messages in a small sunset-coral pill (`99+` at most), or a **point** when the chat
  changed without a new message — a failed turn, work in progress. A number is a claim about messages;
  the point says only that something happened;
- an agent's row shows the **total** for its open chats, in the badge slot. A decision that waits keeps
  its own amber pill beside it: two numbers with two meanings, never folded into one figure that would
  need explaining;
- the surfaces outside the window — the tab title (`(3) Aviary`), the installed app's icon, the Mac
  dock — show the total for the rail.

Sunset coral is the colour of what is new, matching the app icon and the default accent; it takes
nothing from the fixed status colours (mint thinking, amber waiting, rose danger). The pill is 16 px,
the meta line's own height, so an unread row is exactly as tall as any other. A screen reader hears
the count itself, not the capped pill. The open chat, in a window in front, is never marked: it is
being read.

**Selection belongs to the session, never to the group that contains it.** An agent row is a
disclosure: it opens, it does not select. The operator, 2026-12-04: *"nested selection highlight is not
great"* — the build filled the agent row **and** the session row inside it, two greys for one choice.
When a collapsed group hides the session you are reading, the caret alone turns accent (`holds-open`);
no second fill, no second dot.

States are shared overlays — `--fill-hover` (+5 % of the text colour) on hover, `--fill-selected`
(+10 %) when selected — on rows that *are* selectable, so they read the same on the tree, in a menu and
on a button. Two fixed line heights (20 px for a title, 16 px for meta) keep every row one height: an
agent row is 48 px, a session row 45 px. **An agent row is one hover
surface**: the row button and its two trailing actions (`…`, caret) are siblings, so the wash is painted
on their wrapper and runs from the avatar to the caret, not just under the title (2026-12-09, the operator:
*"the hover area stops before the three dots and arrow icons"*).

**The rail is the window's front door, and it carries the window's owner.** It has **no header**: the
tree begins at the top, with no app mark, title, count or divider; on the macOS shell a short drag
strip above the tree keeps the traffic-light buttons clear, not a full band. The footer is the human:
avatar, name, role, then the command search, settings and the scheme toggle. When the bridge serves
notes, the tree opens with the signed-in person as its own group: the same 48 px row wearing the user's
avatar, their name, a `notes to self` meta (with the note count), a `+` for a new note, a `…` for the
person's page and a caret; a click opens their note rows underneath (six, then "N more") using the
standard session row and tree guide — no separate note row component or glyph, and the same hover pin
and close actions, private lock and pinned state a chat row has. Closed notes leave the open list and
sit behind the same `closed (N)` switch an agent page uses. It is the owner's group,
not an agent group: no presence dot, status, unread or attention marks, and the row's meta line is the
newest entry excerpt. Each note is a self-addressed session (sender = recipient = the signed-in user)
loaded through the same session list/detail/outbox pipeline as a chat under the `note:notes` source.
Pinned notes share the pinned shelf (owner avatar, `notes to self`), and the bridge persists the same
`closed` flag for them.
The bottom footer is unchanged and stays the account block — the avatar there is for account/settings
(click or gear) and the private/public double-click; notes never hang off it. A bridge without the notes
routes shows no notes group. The rail's collapse toggle
sits in the top strip at a fixed top-left seat — clear of the macOS traffic lights, vertically centred
with the right-pane header controls — and stays in that same seat when the rail is folded; it is painted
above every pane so the chat header's drag region never swallows a click. The account does not belong inside the tree, and the window
controls sit at the bottom where the reference keeps them. The `agents` heading stays for the landmark and assistive tech, visually hidden. **An agent
can be hidden from the rail** in settings; it stays in the command palette and on its own page, so
hiding is a spotlight choice, never a deletion. The rail hides the agents; the agent page is still the
record. **The rail collapses to avatars only**: a 72 px strip of the visible agents' faces, with their
presence dots, unread marks and attention counts pinned to the corners and no names or session rows;
the human's avatar remains alone in its footer. The top toggle stays at the same top-left seat whether
the rail is open or folded, its icon switching between collapse and expand. Clicking an agent face
brings the tree back onto that agent; dragging the seam or keying the rail narrower than its 240 px
minimum folds it to the strip instead of squeezing the list. The strip is not used on a phone, where
the tree is the screen.

**While the first fleet read is in flight, the footer is still the owner's.** The rail shows six
placeholder agent cards — a monogram avatar, a funny shuffled name (Ada Byte, Sudo Sue, Kernel Panic…),
a shimmering meta bar and a status bar — under the quiet line *waking the flock…*. The names rotate on
each mount and are obviously placeholders; the real roster replaces them. The column takes the free
height, so the operator footer stays at the bottom instead of jumping up under the top of the window. A
`prefers-reduced-motion` reader gets the same cards without movement.

**Avatars** are monograms: initials from the display name, hue from the **agent id** (`lib/derive.ts`),
quantised to 24 steps at chroma 0.035 so an identity never competes with an intent colour. The hue is
passed to CSS as a number (`--avatar-hue`); the palette itself lives in `tokens.css` like every other
colour. When a connector can supply a portrait, an `<img>` replaces the monogram in the same 24 px box —
cropped to the disc, and an animated gif animates in place — and the monogram returns when it is gone.

## Hierarchy: nesting must be legible at a glance

- **The tree is drawn, not just indented**: a low-key vertical from the agent's monogram down its
  children and a short tick into the middle of each child row (an `├` for a middle child, `└` for the
  last), the way an outliner shows structure. The base is `--guide` and stays quiet. The one state the
  tree draws is the **active thread** — the path from the parent down to the row under the pointer or
  the selected row — 1 px, the guide's weight but **opaque** `--guide-active`, above the active row only.
  Its L is a real border box with a small rounded corner (the last child's base L shares it), and the
  highlight **appears at once** — no drawing and no fade, because the path is made of per-row segments
  and they cannot animate as one continuous line. It is never an intent colour:
  no accent, no session hue (2026-12-09).
- **The meta line is one line, always**: the facts are separated by the same middot as the agent row's
  `harness · instance`, and the tail fades rather than wrapping. A two-line meta makes every row a
  different height and the list stops reading as a list.
- **Agent → sessions** is indentation (32 px) and a type step down (`--text-md` → `--text-sm` for the
  title, `--text-xs` for the meta), opened by a twisty at the row's end that rotates 90° — no other
  element moves when a group opens.
- **Agent → runtime** is a muted step down inside the agent's own meta line (`dsh · fennel`), and it
  only exists where there is a choice: a second runtime lists under the group and each session row
  then names the one that answered.
- **Session → task** is *not* a tree and not an indent: sessions are flat inside their group, a task
  keeps the branch glyph and the muted title weight and carries its status and deadline, and the
  primary session is named `main`. (`main` identifies it; a second level of indent inside a group that
  is already nested under an agent was hierarchy for its own sake.)
- **A session's source follows its status**, as one quiet word: `aviary` in the accent (this window
  started it and can write), `feishu` / `a2a` / `dreaming` / `other` in `--text-faint` (read-only); it is
  the same component on the agent page and in the header. It is a fact, not a warning — no amber, no rose.
  The rail leaves the word out (every row would repeat it) and leaves every other surface out of the
  tree: the rail is the working set. The agent page is where the other kinds live, and a card leads with
  **who is talking** — a human and the agent, a peer agent and the agent, or the agent and a moon for
  its nightly lane. A delegation or a task is the agent's own work *inside* a user session, not a second
  agent: it stays behind the page's system view and carries a branch, never a second face.
- **A new session is a + in the agent row**, to the left of the `…` action: the same quiet glyph as
  the row's other actions, with the agent's name in its accessible name. It exists only where the harness advertises `createSession`;
  while the harness answers it is disabled and busy, so one click is one session. It is not a row in
  the group: the old "new session / start a blank conversation" row sat where the first conversation
  would be and was easy to hit while selecting, so it was removed (2026-12-09). An empty group still
  says `no sessions`; the + is the group's action, not a session.
- **Pane hierarchy** is one heading per pane; the tree's heading is `agents` with a count, and every
  agent row carries `kind · instance` a step quieter, so "which harness answered" is answered twice:
  per agent, and per session when an agent runs in two places.
- **The reading pane's header repeats the tree row** for the agent (avatar with presence, name,
  `kind · instance`) before the session title, from one shared `AgentIdentity`. On a phone the same
  block is compacted into that one header beside the title, with the back control at its left — the
  agent and the conversation are one row, never a bar stacked above a header.

## Type and rhythm

**The face is Inter, self-hosted**, with the system UI face behind it — the public fallback for OpenAI
Sans, the face modern Codex-style harnesses render with. ZCode itself draws in the system face; Inter is
here so the window is one face on every machine (San Francisco on this laptop, Segoe on the next) rather
than a different app per OS. Code and command output take **Geist Mono**, so a command is not Menlo here
and Courier there. Both are bundled with the build; nothing is fetched at runtime. **Mono is not a
costume**: a runtime name, a model id, a timestamp and a token count are text, set in Inter with
tabular numerals where the number moves. The mono meta line on every rail row was the loudest "terminal"
tell (2026-12-07, the operator: *"too much mono/serif types"*).

Tracking is **size-specific** rather than one positive value everywhere: 0 on 12 px metadata, then
−0.006 / −0.011 / −0.02 em as the type grows. Inter is drawn tight, so the old `+0.01 em` on headings
and `+0.04 em` on tags was the part that read like a 2015 dashboard, not the family. Optical sizing is on, so 14 px text and the 16 px phone title each get the cut drawn for their
size. Weights stay where the harness reference put them — 400 body, 500 rows and controls, 600 headings —
and the scale itself does not move.

- The transcript takes the pane's width, as the reference does; a message body is capped at 64 rem so a
  very wide window does not turn an answer into one line or a line into 130 characters.
- Tabular numerals only where figures line up in a column — a meter label, the model history's clock,
  a count. A list row's age is proportional: it is a word, not a table cell, and equal-width digits at
  12 px read like a spreadsheet (2026-12-09, the operator: the rail's clock "doesn't look standard and old UI
  style"). The age also rolls its unit past a day (`2d ago`, not `39h ago`): an hour count is arithmetic,
  not a clock.
- Space above a heading exceeds space below it; groups are tight, sections are generous.
- Monospace only for code and command output — never as a costume for "technical". A runtime, a model
  and a number are set in the UI face.

## Colour belongs to the conversation; identity belongs to the agent

- **The transcript is the only tinted text on screen.** The agent's voice (assistant items), its tool
  glyphs, its artifact icons and the send action take the conversation's hue; the header, the clock, the
  meter and the human's own words stay neutral. Theming the chrome would make every agent a different app.
- **The hue is a shade, never a standard surface.** It tints the agent's bubble and code cards, and the
  agent's words; it does not tint the chat header. That header is `--surface-1`, the same band as the
  content panel's header, and the pane behind both is `--surface-0` — so the non-coloured background and
  text line up across the conversation and the panel (2026-12-08).
- **Three layers resolve the hue**: the session's pick (the human's, remembered per session) → the
  agent's declared default → none, which means the app's own neutral text. `is-tinted` is what turns the
  derived tokens on, so "no theme" is a real state rather than a default green.
- **The avatar never follows the conversation.** The monogram is the agent's (its declared avatar hue and
  initials, else its hue, else its id). Identity and mood are different axes; a colour picker that
  repaints the tree is a colour picker nobody trusts.
- **Two palettes, one token file**: dark is `:root`, light is `:root[data-theme="light"]`, and
  `useColorScheme` writes the attribute. Both are measured for contrast (body text 12+ : 1, metadata
  4.8: 1 or better in each).

## A message is an avatar, a bubble, and a footer

The transcript reads like a chat, not like a log: the agent's monogram sits beside its bubble, the
other side of the conversation is right-aligned **with the identity it actually has** — the signed-in
human in an Aviary chat (a portrait, or initials when it does not load), the peer agent's own avatar in
an `a2a` exchange, a moon for the nightly lane, a branch for a delegation, a settings glyph for the
agent's own system prompt, and the chat glyph for a Feishu human whose face we do not know. A user-role
line is only "you" when the counterparty is human; each bubble carries a footer quiet enough to ignore —
the time, then the provider/model that served that turn when the harness reported one.

The agent's bubble is tinted with its own hue and **sits just above the page tone, not on a card** (6 %
of the hue into `--surface-0`; the untinted bubble is 3 % of the text colour over the page, derived in
tokens.css — 2026-12-10, *"closer to the background, less contrast"*); the human's stays a neutral 4 %
of the text over the page. The bubble is a shape and a tint, not a second surface. The sender is in the
footer for assistive tech (`.sr-only`), because the avatar and the alignment say it only to the eye.
Tool traces are not messages: no avatar, no bubble, indented under the conversation. **A run of them is one badge** — a quiet pill reading *N tool calls* and *running* or
*done* — because a turn can be two hundred commands and a column of rows would bury the words. The badge
opens to the command lines; each line opens again to its output, so the depth is there when asked for
and out of the way when not.

The bubble is 14 px on a 21 px line, with 8 × 16 px of padding and a 16 px radius. The operator, 2026-12-04,
offered the reference harness's plain (unbubbled) agent text: *"Keep the tinted bubble."*

**A failed turn is a card, not a reply.** The harness plugin reports the last turn's failure as
`Session.lastError`; the window draws it at the transcript tail — a rose-tinted card with the `failed`
badge, *the last turn did not finish*, the harness's own message, and its code/turn/age. It sits where
the missing reply would have been, is not an agent message and is not chrome. A newer or successful turn
clears it; a failed turn is never left as a silent idle. When the failed turn's last human line is
text-only and the session can take a turn, the card also offers **resend the message** — the same words
as a fresh turn, not a re-upload of files or voice. The same fact reaches the lists: a failed
turn adds **turn failed** to the session row (rose), makes the agent's computed status/attention count
include it, and is carried by the plugin's live session list as well as the detail, so the rail does not
look idle while the reply is missing. The card also offers **acknowledge**: it clears this failure's
card, the row's **turn failed**, the agent's needs-attention count/status for that
person, remembered across windows (`/api/me/acks`) without clearing the harness's record; a later
failure has a new signature and alerts again. The card is the same for every harness because only the
plugin knows the harness's turn outcome (2026-12-09; list plumbing 2026-12-12; resend 2026-12-13;
acknowledge 2026-12-16).

**An agent's words are Markdown; a human's are literal.** The same 14 px voice carries headings (weight,
then one larger step for h1/h2), lists with a 16 px indent, quotes with a single rule in the line colour,
and fenced code in the command block's own colours — no new type scale, no cards. Bold is weight 600,
inline code gets a faint well, and a link is underlined so it reads as one. Raw HTML is shown as words,
and an unsafe URL stays the text it was written as: the renderer builds elements, it never injects
markup. This is what makes Willow's `**Animated:**` a heading instead of punctuation in a bubble.

**A table is a table.** GFM tables render as native tables inside the bubble: hairlines between rows
and columns, no outer box, a muted 600 header and 13 px cells, per-column alignment from the delimiter
row. Inline code, emphasis and safe links work in cells; raw HTML stays words. The table sits in its own
horizontal scroll box — on a phone the cells stay on one line and the table scrolls sideways instead of
squeezing into unreadable wraps.

**The transcript opens at its latest line and follows its tail.** A reader at the end is kept there as
lines arrive; one who has scrolled up to reread something is left there, except by a message of their
own, which is where they just were. Coral's thread is 56,000 px tall — opened at its first line, a
sent message and its answer both landed off-screen.

**A mid-turn line arrives when it is said.** The agent can post an interim line (`POST
/sessions/:id/say`); the plugin pushes it over SSE through the bridge, and the transcript appends it
while the turn runs. It is not a turn boundary and not a queued follow-up — the tools below it keep
running, and the final reply still lands at the end. Polling is the fallback when the stream is absent.

**A reply that lands below a reader who scrolled up is one click away.** A quiet pill floats above the
composer — *jump to latest* — whenever the reader is not at the end; clicking it returns to the tail
without moving the document. The distance is re-read when the pane itself changes size — a growing
composer, the work pills, the content panel — so a layout shift with no scroll neither hides the pill
from a reader left above the end nor shows it to one still on the last line. The steer marker's *jump
to it* scrolls the transcript only, never an ancestor, so the line is found without the window shifting
underneath it.

**The window is a page, and the page before it is one click away.** The harness sends a bounded
transcript; when it says there is more, *load earlier history* sits at the top. Loading a page above the
reader must not shove them down, so the pane remembers the scroll height at the click and gives the new
content back as scroll — the line they were reading stays where it was.

**A line that was refused says so in its footer**: `not delivered`, in rose (`--danger`), beside the
time. The bubble itself does not change — it is still what was said — and the line never leaves on its
own. It carries **resend** (send the same words and bytes again, reusing this page's blobs) and
**cancel** (take the local line back, since it never reached the agent). Resend replaces the line with a
fresh attempt; cancel is the only way a refused line disappears.

**Media is the message, not an attachment rail.** A picture, clip or voice note sits in the item body
above its caption, bounded (32 rem wide, 24 rem tall for pictures and clips) so it cannot become the
window. Pictures are content, not a lightbox: the image is the link. A voice note is a compact pill —
play, seek, time — in the agent's voice colour, with the native audio element hidden behind it; a codec
the browser cannot decode becomes *open voice note*, never a dead control. A file is one line with a
glyph; a UI payload is a sandboxed frame. An SVG is a file: as a top-level document it is script with
the window's access. A media-only row has no empty bubble — the player or picture is the row, and the
footer still carries time and sender. Pictures, payloads, clips, PDFs and readable files also carry one quiet
**open** control: read it here, or open it beside the conversation. A voice note has no panel form and
no control. Every attachment can also leave the window: pictures and clips carry quiet
download and share buttons over their corner, a file's pill downloads on click and carries a share
button beside it, and a voice note carries both beside its time. Download saves the file with its
human name and extension through the macOS app's native save dialog, or through the browser/PWA's
download; share uses the macOS share sheet in the app and the Web Share API (sharing the bytes as a
File) where the browser implements it, and is absent where the device cannot share. The same content
can leave by **dragging it out as a file** — picture, clip, voice note, file, open document or home-list
artifact — and files dragged in from Finder/Explorer attach to the conversation when the harness takes
files, or open as local preview tabs when dropped on the content panel; a file drag is a copy, and a
quiet `drop files to attach` / `drop files to open` overlay names the target pane. Right-clicking an
image, message, link or document opens one quiet menu: **Copy image** writes the picture to the
clipboard as PNG, **Copy message** / **Copy document** / **Copy** copy text, and **Copy image
address** / **Copy link address** copy the address. Sandboxed HTML frames report their click to the
panel, which owns the menu and clipboard; inputs and editable fields keep their native menu.

## Content is a panel, not a second transcript

**Home is the first tab, and it is not a document.** The panel lands on it when nothing is open, and
it can never be closed. It is a **dossier read top-down**, not a dashboard: the agent is one line —
avatar, name, `harness · instance · host`, its computed state as a badge in that same line, and a quiet
**overview** link; then the session leads with its **editable title** — click it and type: a pause in
typing auto-saves the name (no save button), Enter or blur commits at once, Escape cancels, and a blank
field keeps a chat's current name (a note clears back to its derived title). A harness exposes no
rename, so the bridge keeps the human's title override beside its other state and returns it in the
session list and detail, which puts the renamed title on the rail row, the chat header, the agent page
and the palette alike; the harness's own title stays underneath (cleared through the bridge when the
override is removed). Beside the title is the **Close** pill, which becomes **unclose** once closed and
is disabled while a turn runs — closing is the same Aviary visibility flag
the agent uses: the session leaves the rail but stays here and on the agent page's closed list — and a
labelled fact grid: status, model, **harness**, **context** (meter + used / window + percent),
**started** from the harness's creation time or — when it reports only the last activity — the session
log's birth time on disk, and only when it reads differently from active (the latest activity is never
printed twice), active, and the kind/surface/read-only facts when they apply. The facts are a
key/value list, not a slab of text: one fixed label gutter, every property the same 20 px row height
(so a meter or badge never makes its row taller), and 4 px between every row — including between the
two groups (status/model/context, then harness/timing/surface), so the labels sit on one even rhythm.
The labelled row (`Fact` / `FactGroup`) is shared with the note home.
Values are 14 px in the reading tone and weight while labels are 12 px faint, so the eye lands on the
value first; secondary facts (started, active, surface, kind, send) step down to muted. Status is the
same `StatusBadge` the rest of the window uses; model prints its provider a step quieter than its
name (`ModelName`), and harness prints kind · instance · host with each part a step quieter
(`RuntimeFact`). Section headers (tasks, files, colour, tags) are 14 px semibold in the reading
tone with a quiet 14 px glyph in front (list, file, palette, tag), not small metadata labels. The state under the agent's name is the **agent's computed
state**, not the current session's. Under the facts, the agent's output is grouped by what it is:
**tasks** (the live progress stack) and **files** (the session's artifacts, with a count, each row
opening its tab; no files says so plainly). File rows read like session rows — a glyph, a 14 px
medium title, a right-aligned faint kind, then the transfer actions; each row is a constant 32 px
tall (shared with the note home's artifact list), the hover wash spans the whole row, and on
hovering pointers the download/share actions appear on hover or keyboard focus (touch screens keep
them visible) so a list of files stays quiet. The conversation's **colour** follows as a compact button:
a pill wearing the colour in force (a filled dot, or a hollow dot for the app default) and its name —
`your pick · 90°`, `the agent's 165°`, `the session's 180°` or `the app default` — with a chevron. It
opens a popover holding the whole wheel in 16 steps: the in-force step is ringed, the **agent's own hue
is ringed and marked by a bubble under its nearest step** when the agent declares one, and the reset
control (`use the agent's 165°` / `use the app default`) appears when the human has a pick. Picking
stays open so colours can be tried on; an outside click or Escape closes it. This is the only colour
control now, since the chat header's palette was removed. The
session facts name its **surface** and, when the harness refuses turns, **read-only**, so a Feishu or
subagent session never pretends to be writable. Opening a document keeps that document's tab active;
home stays first in the strip, one click away. The header's tab count is documents only — home is the
panel's own surface, not a file.


**The tab model is one rule: tabs are the reader's.** The saved state per session is the **open tab
list, the selected tab and the closed tab ids** — home is not a tab in the state, it is the **absence
of a selected document**. Opening a file card, media card, link or typed URL adds (or focuses) the
tab, selects it, clears its closed mark, and opens the panel. Closing a document tab removes it and
records its id in `closed`: the closed ids are the durable decisions, not the absence of a tab from
the snapshot. Restoring, polls, agent pushes and stale URLs never reopen a closed tab — only an
explicit open from a file card, link or the URL form clears the mark. An artifact the agent marks
`open: "auto"` joins the strip **quietly** whenever its session offers it (a saved visit included): it
never opens the panel, never changes the selection, and is skipped if its id is in `closed`. The X on
a document closes that tab and selects its neighbour (or home); the docked panel has no X of its own
(the session header's content toggle hides it and **keeps every tab**), while the phone sheet keeps
its X to close in place. Each session restores its open tabs, selected document and closed ids
across reloads. A URL that names a closed tab falls back to home; a URL naming an unclosed tab opens
or selects it.

The content panel is for documents, not navigation. A pushed HTML payload, a website, a picture, a
video, a PDF, a Markdown or text file each becomes a tab; the tab strip is horizontal and uses the
standard document-tab shape (2026-12-29): 32 px pills with a 16 px glyph and a 14 px medium title, a
filled active tab with a soft shadow, and the close control shown only on the active, hovered or focused
tab. Tabs size to their title up to one fixed ceiling (selecting a tab never changes the strip's widths),
a long title fades at its right edge, the strip scrolls with a fade at whichever side has more tabs
behind it, and `+` sits beside the strip. A tab closes on its X, by middle-click, or from its context menu
(**Close**, **Close other tabs**, **Close all tabs** — home is never closable). `+` opens the URL field;
Escape leaves the field (focus returns to `+`) instead of closing the panel. Only the active document
is mounted — a hidden dashboard does not keep running behind the
conversation. A clip plays in the panel's own `<video>` with controls and an *open original* caption; a
PDF renders in the browser's built-in viewer inside a framed document with the same way out; a clip that
cannot decode falls back to the file card. The
panel is chrome: `--surface-1` header and `--surface-0` document, neutral in both schemes. The agent's
colour stays in the transcript. An artifact's own page keeps its palette inside its frame — a report may
be white paper — while the panel chrome around it is the app's. An HTML document that *wants* the app's standard theme can use the injected `--aviary-*` tokens
(`docs/CONTENT-THEME.md`); the variables are opt-in, and the session hue is never passed to a document.

- **A pushed payload is a sandbox, not a page in the window.** Inline HTML and `ui` parts run with
  `sandbox="allow-scripts"` and no same-origin: a generated dashboard works, but it cannot read the
  window's DOM, storage or session. A website keeps its own origin and may use forms and popups; it
  cannot navigate Aviary itself. Both are one click from *open in browser*, because a site that refuses
  framing stays blank and the window says where the door is.
- **A document is written to be read.** Markdown sits at a 72 ch measure with the same type and code
  tokens as the transcript; plain text is monospace; a picture is centred on its surface with a caption
  and a link to the original; a file the window cannot preview is a card with its name, MIME and a way
  to open it.
- **A document can leave the panel.** The content toolbar carries a **download** and a **share**
  control for the active tab (the home file list repeats them on each artifact): an inline artifact
  saves as `.html`, a fetched document or picture saves with its name and extension, and a website tab
  is shared as a link rather than fetched into a file. In the macOS shell both go through native
  surfaces (save dialog, share sheet); in a browser/PWA the download is a normal file download and
  share is the Web Share API, hidden when the device does not offer it.
- **The panel is closable and re-openable.** Closing the panel keeps its tabs; as they change, the
  header control carries the count of open documents. Width is remembered (320–1600 px stored ceiling, default 420; on screen the panel also stops short so the conversation keeps at least 200 px).
  The open tabs, selected one and closed ids are remembered **per session in this browser**
  (`aviary.user.<id>.content`), so the macOS shell — which launches at the bare bridge URL every time —
  comes back to the same documents, and a close stays durable. Only descriptors are stored: an
  artifact's HTML is re-read from the harness, never copied into localStorage. A saved artifact or
  attachment tab whose descriptor the transcript has not resolved yet stays in the store: a transient
  detail without artifacts (a cold or restarting plugin) neither erases the open tabs nor the home
  files list, and a closed id is never re-added. After the saved selection is restored once, the
  reader's own tab choice is never overridden by a later poll.
- **The panel is live while it is open.** Its session is re-read on open and every 3 s, so a document or
  file that changed in place appears without closing the panel; anything a running turn writes is read
  at once from the session stream. A reader never has to refresh to see the agent's last file.
- **Below the wide breakpoint it is a sheet.** Full height, safe areas paid back, its own route
  (`panel=1&tab=…`): the back gesture returns to the route before it (the conversation, same tab) and its
  X closes it in place, with focus back on the header control. The sheet is **never restored on launch
  and never opened by selecting a chat or by an agent push**: it opens only when the reader opens a
  document or taps the content control; selecting another chat, returning to the tree or crossing into
  the sheet layout closes it. It is the one sheet in the product because it is a document surface, not a
  second navigation tree; the wide panel's open state is a desktop-only preference and is not
  overwritten by the sheet.

**A session the harness has not named yet reads `(untitled session)`**, in the muted colour at regular
weight, in its row and in the header. The words stand in for a title; they are not one, and an id is
never pressed into service (measured 2026-12-04: a plugin echoing the id renamed every row to a uuid).

## Work sits above the composer

The agent's live tasks and the files it produced are **chrome at the foot of the conversation, never
messages**. A work rail above the composer carries condensed pills, **centred on the input field**: one
**task pill** with a round progress ring and the three counts — *in progress · finished · failed* in the
same pill — and one **files pill**. The pills expand upward into a bounded work panel: the task rows
(ring + label + estimate, three at a time with a quiet *N more*) or the file bullets (dot · kind glyph ·
title), each opening the content panel. Long labels and twenty files never push the transcript; the
panel scrolls.

A task's ring is `--chat-accent` (tone), amber when overdue, rose when failed, and a spinner when the
agent gave neither a percent nor an ETA. Done tasks carry a check; the finished count is quiet. The
counts are real: failed tasks stay in the same pill until the agent removes them, and done tasks are
shown behind the finished segment, not silently dropped. In the expanded panel the rows are ordered
**open first, then failed, then finished**, so the three visible rows answer “what is running?” before a
finished row can push a live one behind *show more* (2026-12-12). The panel is display-only and never enters the
model's history. The content panel home tab keeps the same tasks and artifacts in its **from the
agent** list. (2026-12-10: the progress bubble and the flat artifact-chip row left the transcript.)

## The composer is one floating field

A rounded field (`--surface-1`, 16 px radius) with 16 px of air on every side, sitting on the pane
instead of banding across its foot: the text, then the send action at the foot of the text, and nothing
else. It is one of the two bordered things in the pane — a 1 px bottom edge (`--border`, the one edge
token), which takes the conversation's colour when the field has focus, because the accent means "the
thing you send".

- **It grows with what is typed** — one line at rest (`--composer-min`), never taller than 40 % of the
  pane, past which it scrolls. The textarea's vertical padding is half the gap between its line and the
  32 px controls, so the last line and the mic/send share one centre line; at rest that is the only
  line, and the placeholder is not stranded above the buttons.
- **Enter sends; Shift+Enter is a newline.** The Enter that commits an IME composition is not a send
  (`isComposing`, or `keyCode` 229 on Safari).
- **A draft belongs to its chat.** Typed but unsent words are kept locally per session
  (`aviary.user.<id>.draft.<scope>`), restored when switching chats or reloading, and cleared when sent
  or emptied. A draft never travels to the harness; attachments and recordings are not kept.
- **The send action is a square with an arrow**, 32 px — the weight of a line of text plus its air — and
  names itself "send" for assistive tech.
- When it cannot send, the same field stays where it is and carries the reason (SPEC §5.3) — held by
  another writer, the harness unreachable, or the harness only being read: `dsh on agent-host is
  read-only from here — nothing can be sent`. The last one gets no banner, because the transcript is
  right there; the field alone says that nothing goes out.
- **A session made a moment ago opens with the cursor already in the field**, and an empty transcript
  that can take a message is **an authored line scene, not a sentence**: a quiet desk with an open laptop,
  a plant and a mug, distant birds, and a speech bubble whose three typing dots are the one accent. It is
  centred in the reading area above the composer — the whole empty transcript, not just the drawing. The
  composer is the invitation; no text repeats it.
- **What you type during a running turn is a steer, sent at once.** The reference harness pins such a
  message above the field and waits; the operator chose today's behaviour (SPEC §9), so the field only says so
  honestly: *steer the running turn…*
- Because a steer is delivered where the turn already is, its line sits above the tool traces at the
  tail. A quiet marker pinned at the transcript's foot — *delivered into the running turn at 16:49 ·
  jump to it* — keeps it findable without moving it, for as long as that turn is running; once the
  harness says it is idle the marker goes, because there is no running turn left for it to describe. It
  points at the newest copy of the words in the transcript, not an older turn that said the same thing.
  The jump is a transcript scroll, not `scrollIntoView`: the latter also moved every ancestor and could
  shift the whole window. A steer the harness had to resend as a turn gets no marker — the words did
  not land inside a running turn.
- **Files arrive by paperclip or by paste.** Where the harness advertises `files`, the paperclip opens
  the picker and an image (or any file) pasted into the field becomes the same attachment; a clipboard
  image without a filename is given one. The batch is bounded by the contract, and a pasted image with
  no words is a message on its own. A harness without `files` has no paperclip and no paste attachment.
  A voice note where the model cannot carry an audio part but the harness does take files travels as an
  audio file beside the transcript; the thread renders its player, and the agent can play or transcribe
  it — the Feishu-equivalent path on this fleet.
- **The mic and its drop arrow are one split toggle, and the icon names the mode.** They sit inside the
  field before the words, only where the browser or harness can serve a mode. The drop arrow opens the
  mode menu (**voice / transcript / both**, plus **voice call** on the macOS shell) and the button's
  icon follows the selected mode (mic, transcript, both, phone); the setting is remembered. Each row
  carries its shadcn-style keycap shortcut (**⌥1** / **⌥2** / **⌥3** / **⌥4**) with a
  `toggle recording` / `toggle call` footer for **⌥Space**; the same keys work from the composer or
  the window (but never steal Option characters from another input). Clicking
  the button toggles — it starts recording and a second click stops/sends; transcript leaves the words
  in the field for review. Recording replaces the field with the same clean live status bar as a voice
  call: the split control on the left with its button coloured and pulsing in the chat's accent, one
  status line (`listening — speak anytime` or `recording — tap to send`) with the elapsed timer, the
  words being heard on the line below, and a quiet discard on the right. The paperclip keeps its slot
  (disabled) in recording and call bars, and attached file chips stay above the recording bar, so the
  mic never shifts when the bar appears. A
  text-only harness disables voice and both with the reason in the title, and still offers dictation.
  Electron's Chromium has no speech service, so the macOS shell instead records the clip and
  transcribes it on release through a bundled Speech-framework helper (`SFSpeechRecognizer`, on-device
  where supported); no Aviary transcription backend is hosted. Without the helper the shell disables
  dictation and records voice notes. If browser recognition fails mid-recording, the status bar stops
  saying *listening — speak anytime*: the audio keeps recording (voice/both) or dictation-only ends and keeps any partial
  words; a failed native transcription reports the reason, and `both` falls back to the recording as a
  voice note. Nothing records without a visible way to stop it.
- **A voice call is the same session, heard instead of typed.** On the Mac shell selecting **voice call**
  from the drop arrow changes the split toggle to a phone icon; clicking it starts a hands-free loop
  over `AviarySpeech.app` and the button pulses with the chat's accent colour, while clicking it again
  ends the call — the status bar carries no separate right-side stop control. The helper listens
  continuously with voice-processing echo cancellation and on-device recognition, a pause ends the
  turn, and its transcript is sent as an ordinary session message (text only, `voice: true`); the reply
  is auto-read and speaking interrupts it. While the agent works the helper keeps listening, and a new
  spoken turn interrupts the pending turn before sending a fresh one. The DSH plugin puts the short
  spoken-reply instruction in hidden `voice-call` context, so the transcript stays clean for the session
  and its dreaming. Call replies stream PCM from the bridge (`purpose: "call"`, ElevenLabs call
  model/voice) into the native helper progressively; normal read-aloud still uses the selected voice
  and audio tags. **A note has no agent to answer**, so voice call there is hands-free note-taking:
  each spoken utterance is saved as a note entry (with its recording when the helper supplies one) and
  the helper goes straight back to listening without waiting for or reading a reply.
- **Stop is in the header, not the field.** A running turn shows a small stop chip beside its `working`
  status, whether it is a session or a task — a task has no composer and can still be stopped. The
  composer stays open for a steer, because stopping and steering are different actions. While the
  request is in flight the chip says *stopping…*; a refusal leaves it in place with *could not stop the
  turn — it is still running*. The UI never invents a stopped status; it waits for the harness.

## Appearance is a preference, code is content

- **Preferences belong to the person.** Scheme, text size, accent, the rail and panel widths, the
  collapsed-rail flag, the last selection, per-session colours and the **hidden agents** are the user's:
  the bridge stores them under `/api/me/preferences`, the browser is a cache, and the old `aviary.*` keys
  are read once as the migration source. The rail footer names the signed-in human and holds settings,
  the scheme toggle.
  A hidden agent is absent from the rail only; the command palette and its agent page are the way back.
- **The location is the record.** The visible conversation (`agent`/`runtime`/`session`), a page
  (`page`/`view`) and the content panel (`panel`, `tab`) are query parameters on `/`; one user
  navigation is one history entry, so Back/Forward move through the real views and a document tab can
  be linked or reloaded. A bare `/` falls back to the remembered selection; a URL that names a
  conversation wins over it. A dead page or tab falls back rather than pinning a route that cannot render.
  **A session can open in its own window**: the header's window control opens another window on the
  same route with `popout=1` — a browser tab/window, or in the macOS shell another BrowserWindow sharing
  the session. A popped-out window has no left panel (no rail or rail resizer): the conversation is the
  window at every width, and the macOS traffic lights leave a padded drag area over the header instead
  of a rail strip. The URL carries the state, so no session state is passed between windows.
- **One multiplier for type, one hue for the accent.** Settings › text size sets `--scale`, which every
  type token multiplies; Settings › accent sets `--accent-hue`, and `tokens.css` decides lightness and
  chroma so any hue stays legible in both schemes. Nothing in a component knows about either.
- **Code is coloured, not decorated.** Commands collapse to a single mono line and open onto their
  output; keywords take the accent, strings the conversation's colour, comments the faintest step. The
  tokeniser guarantees the output is the input — a language it does not know renders plain, never
  truncated.
- **The tree's edge is draggable** (pointer, arrow keys, Home/double-click to reset) because the list is
  the one column whose right width is a matter of taste; shrinking past its 240 px minimum folds the rail
  to the avatar-only strip.

## The agent page is the whole agent

The rail's **more** action — the `…` just before a row's twisty — opens an agent-level page in the reading
pane, not a session and not a third navigation column. **The header is the chat header without the
session**: back · a 40 px avatar with presence · the agent's name over `harness · instance`, in the same
58 px band and on the same surface. The large avatar belongs to the page, not the chrome. **The body is
two columns**: on the left, a sticky dossier — a 72 px avatar beside the name, the computed state as a
`StatusBadge` pill, every `harness · instance · host`, one summary line (*N open · N closed · N need
you · active Nm ago*), harness, models, schedules and tags; on the right, **sessions as a list**, each row an
avatar/icon cluster plus two lines — title and age, then cue words and facts: needs-attention (`turn
failed` rose, `needs you` amber), the sensitive chat's `nsfw`/`intimate` word in the private tint,
closed, status, kind, source, runtime and model. An open row waiting on a human takes the matching
warm fill — rose for a failed turn, amber for a decision or overdue wait — and a closed one does not.
The dossier's section headers are 14 px semibold in the reading tone, each with a quiet glyph (cpu for
harness, layers for models, clock for schedules, tag for tags, thread for sessions), with 14 px medium values below and
more air between blocks; each model is on its own line with its session count aligned right, and the
harness prints as kind · instance · host through `RuntimeFact`. An a2a row names its peer once (the
source word) rather than twice. Session rows keep their 20/16 px two-line rhythm with 4 px between
lines and a meta line whose cue words carry their intent colour, so the model stays a readable second
line under the title. The search and the closed/internal/needs-attention toggles head the list and
stay at the top while it scrolls; the needs-attention filter shows open sessions only (internal work
included) and never counts a closed one. The status
pill is `width: max-content` and never stretched by the grid. The two columns stack at the phone
breakpoint; there is no third breakpoint. The computed state is one derivation (`agentStatusOf`) from the sessions already
on screen, so the rail, this page and the home hero cannot disagree; the avatar's presence dot still
says only whether the harness answers. **One status surface draws every one of these words**:
`StatusBadge` is a small tinted badge (`src/components/StatusBadge.tsx`) used by agent rows, session
rows, agent cards, the chat header and the home hero, in one tone vocabulary (focusing / thinking /
working / attention / offline / idle / done). The fill is the existing surface tint for the tone, so it
adapts to both schemes; there is **no bullet and no outline**. The fill cross-fades when the tone changes
and a changed label fades in (`prefers-reduced-motion` turns the fade off).

**A send has two phases before the work is the agent's.** `focusing` is the window handing the line to
the bridge — the optimistic line is already on screen and the POST is unanswered; `thinking` begins on
the bridge's acknowledgment and means the harness is processing the turn; `working` is a background task
that outlives its turn. Focusing is window-local, never a harness status, and it shows **no thinking
bubble** until the acknowledgment lands: the page must not claim the agent is thinking while the server
has not received the message. The three are one colour ramp — quiet/desaturated mint → mint → cooler
cyan — and `StatusBadge`'s existing tone transition carries the change. The cards share one fixed block (132 px tall), so a sparse
session and a busy one line up and the index reads as a grid; the age on the card is the same relative
age the rail shows, from one component, and a card with something new in it carries the same heavier
title and mark. Search filters the cards by title, state, origin and model;
**closed** sessions (`done`, `failed`, `cancelled`, `archived`…) stay hidden until the `closed`
toggle. A card opens that conversation; the page's back returns to the conversation on a laptop and to
the tree on a phone. The page uses the standard surfaces — a conversation's hue belongs to the
conversation, not to the agent's index.

The more action sits **beside** the disclosure button, never inside it, so opening the agent page
never toggles the group. Its accessible name includes the agent (`open Fennel overview`) and the
disclosure keeps `aria-expanded` and its own name.

**One status, one source, whatever is selected.** The agent row, the session row and the chat header
read the same `sessionStatusOf` per session: focusing (a message being handed over — turn or steer —
until its own acknowledgment), thinking (a turn), working (a background task that outlived it), then
the harness word. In a conflict the earliest phase wins: focusing > thinking > working; the agent row
checks them in that order, with a waiting decision after a turn. The state belongs to the session, not
to the selection: every loaded detail's status and tail and every pending-send count is merged onto its
own row, open or not, so clicking another session never changes this one's word. A tag is metadata and
never a status.

**Schedules are the harness's recurring work, read-only.** Beside harness, models and tags the dossier
carries a `schedules` fact when a harness reports one: each row is the schedule's title over its cadence,
next and last run in the same faint metadata as model counts (`off` when a stored schedule is disabled);
a row bound to a session is a quiet link that opens it, otherwise it is plain text. A harness that does
not advertise `/schedules` has no fact at all; one that reports an empty list says `none scheduled`.
The dossier's lists (harness, models, schedules, tags) and the sessions list are each one bordered
card (`list-card`) with a single rule between rows; the settings rows and the content home's facts,
tasks and files follow the same card, so a list reads as one grouped object everywhere.

**Tags are words, and an index.** On the agent page they are a third fact beside harness and models: a
wrapping list of plain `.tag` words — no pill, no colour, the same faint metadata as `main` or a model
id — each with a quiet 16 px × and a `+ tag` control only for someone the bridge says may manage the
agent. The editor is one field, not a modal: typing a tag and Enter (or a comma) adds it, Escape leaves,
and a refusal shows its reason in rose under the words while the list stays as it was. A viewer sees
the same words with no controls; a harness that cannot hold tags has no `tags` fact at all rather than
an empty one.

The **command palette** is where tags earn their keep: every tag is a row under `tags`, labelled
`#infra`, with the agents that carry it; every agent, new-session and session row carries its agent's
tags, so `infra` and `#infra` both find them. Choosing a tag row does not close the palette — it puts
`#infra` in the field and keeps it open, so the query itself is the filter and narrowing to a tag is
the same act as typing it. The rail shows no tags: its two lines are already identity and state.

## Notes to self are regular sessions in the UI

A note is a self-addressed session — the signed-in human is both sender and recipient — carried through
the standard session pipeline (list poll/cache, detail read/retries, outbox) and rendered through the
standard session components: its rail group is the first row of the tree, wearing the user's avatar
(the bottom avatar stays the account/settings door), and each note uses `SessionRow`. Opening
`?note=<id>` shows `SessionDetail` with the signed-in person as the identity in the header: the user's
avatar and name over `notes to self`, the note title (untitled reads `Untitled note`), the `aviary`
source tag, the entry count and "only you can see this". Turn-only chrome is absent — no status, model
chip, context meter, approvals, stale banner or stop control. Entries are the person's own `user` lines
in the transcript: right-aligned with the user avatar, rendered with the safe Markdown subset (raw HTML
stays text), with the standard attachments — voice messages play in place, pictures and files open in
the panel.

The composer is the chat's own, with files and voice enabled: Enter sends and Shift+Enter is a line
break; the mic records a voice message (hold to speak), dictates words into the field, or does both;
on the Mac shell **voice call** turns the note into hands-free voice note-taking (each utterance is a
note entry, listening resumes after each); files are picked, pasted or dropped onto the pane; a
refused line stays marked "not delivered" with resend and cancel; drafts are kept locally per note
scope. A note pins and closes through the same
controls as a chat (rail row hover, pinned shelf, content-home close/unclose); it has no agent reply or
turn status, and never appears on agent pages, unread, attention, badges, notifications or the agent
tree.

The right content panel is the standard panel over the note's own scope: the header panel toggle, tabs
from attached documents (images, PDF, Markdown, text, video, files) and HTML artifacts, URL tabs,
dropped previews, downloads and shares, docked or a sheet, with open tabs and the selected tab
remembered per note. Its Home is the same `ContentHome` as a chat's, with the signed-in person in the
hero instead of an agent: name and `notes to self · only you can see this`, session title rename in
place (Enter saves, Escape cancels), entry count and ages in the same fact grid, **tags** (editable
chips using the tag rules; `nsfw`/`intimate` mark the note sensitive for public mode), **files** (HTML
artifacts attached to the note, open/download/share, with an empty line saying how to add one),
**colour** (the conversation colour wheel stored under the note scope; the reading pane tints like a
chat) and a confirmed **delete note** (never one-click; removing the last note falls back to the
conversation). The command palette lists notes in the **sessions** group beside chats (`you · time`),
not in a separate notes section. Public/private mode hides a note tagged or overridden sensitive like a
session, and the header eye writes the same per-note override.

## The user page is the whole person

The more action on the signed-in person's own rail row — the `…` beside `+` and the caret — opens the
person's page (`?view=you`): the agent page's frame for a human, not a second navigation column. The
header is the same band — back, a 40 px avatar and the person's name over `you · sessions with agents`.
The body is the same two columns: on the left a sticky dossier with the 72 px avatar, the name (a quiet
`change name` control turns it into one inline field; Enter saves, Escape cancels, a refusal shows its
reason and the old name stays), role and email, the note/entry counts and latest activity, and the
**identity**, **notes** and **note tags** facts; on the right, every human-involved fleet session with
the person as the agent page's rows — the agent's avatar/name, the session title and age, source and
model — headed by a `search sessions` field that narrows by title, agent, source and model. Notes to
self stay in the rail group and are never listed here. Sensitive sessions are absent in public mode. The display-name editor is offered only when the connector can save it (`PATCH /api/me`), and the
saved name propagates at once to the rail group, footer, avatars and note owner. On a phone the columns
stack and the back control returns to the rail, exactly like the agent page.

## Private and public mode

Aviary has a **private/public** switch by double-clicking the user avatar in the rail footer, in
settings, and in the command palette. Private is the default and shows everything. Public hides every
session that is sensitive to this person — the rail, agent pages, the user page, search, unread and
attention counts, badges, desktop notifications and web-push notices never see it, and a deep link or a
selection that names one lands on a visible session or the empty public-mode message instead. A hidden session keeps
its harness state; public mode is a display boundary, not an access boundary. The rail has no header
and carries no mode control or label: the mode is read from the user avatar's particle ring (present in
private, absent in public), not advertised in words.

A session is sensitive when its agent tags it `nsfw` or `intimate` in its own session-tags file (the
plugin serves the field; the agent-facing `aviary-session-tags` skill says when), or when the person
overrides it with the eye control in the session header. In private mode the header shows the tag word
beside the title (`nsfw`/`intimate`, faint like `main`); the eye control toggles this person's override,
which wins over the agent's tag. The mode and the override map live in the person's bridge preferences
(`privacyMode`, `sessionSensitivity`), not in the harness and not shared with other users.

While private mode is on, the user's avatar in the rail footer carries a slow magenta-purple **particle
ring** (`--private`), and so
does every agent avatar whose roster (rail, agent page, chat header, content-home dossier) has at least
one open sensitive chat for this person; a single click on the user avatar still opens settings, a
double-click switches private/public. A sensitive chat carries a small padlock in the same `--private`
tint tucked onto its session glyph in the rail, and its `nsfw`/`intimate` word in the same tint on the
agent-page card's meta line (beside the cues, never a badge over the avatar); the mark is visible
wherever the chat is found, and a closed sensitive chat keeps both when shown. Its retired state does
not keep the ring on the agent. Public
mode drops the rings and hides the chats; settings and the command palette still name the current mode
and offer the switch.

## The chat header is one band

Identity (avatar, name, harness · instance) · the session (the title, then one meta line: model · state
· context, with the **stop** grouped with the state it acts on) · the content toggle at the far right.
The stop is a quiet filled control (`--surface-2`, pill radius) so it reads as pressable, and it never
becomes a second status. The band is `nowrap` at every width; the session block may wrap its meta when a
decision or a long wait needs the room, but the toggle never leaves the right edge. The conversation's
colour is not in this header — it lives in the content panel's home tab — so there is no second control
to push the band onto a second row. **On a phone it is the same band**, with the back control first and
the avatar at 30 px; the meta keeps the model id, state and meter. A 58 px band replaces a bar stacked
above a header.

The state is **one inline group in the meta**: the status and *needs a decision* share the line, what it
waits on can take the room it needs, and the whole block moves with the model and meter. The band has a
**minimum** height of `--detail-head-h` — room for the title and two wrapped meta rows — so a narrow
middle column fits three lines without resizing the header or jumping the transcript; a still taller
blocked/waiting state can grow downwards. The content toggle is `flex: 0 0 auto; margin-left: auto`,
so it never moves with the meta. Each column keeps its own header height: the rail has no header,
the content panel's header stays at its fixed `--head-h`, and the chat header reserves its taller
`--detail-head-h` (no measured-height coupling — 2026-12-17).

**One word of debt is allowed on the identity line**: when a harness is not answering its own contract,
its meta says `via log` or `via cli`. A plugin read says nothing — silence is the good path, and a
marker that is always on is furniture.

## The chat window is three regions

Header (fixed) · transcript (the only thing that scrolls) · composer (fixed). The body scrolls in its
own area so a long conversation never carries the title or the send block off-screen, and when the
composer cannot send it keeps its shape and shows the reason inside it — the window's structure does not
change because a lease is held.

The header is one line: the agent's identity left, the session's title and state right, both two lines
tall so the 30 px avatar sits level with the title block. Four stacked lines were a third of a laptop
pane spent on saying who and what.

**Scheduled work bound to a conversation sits at the top of the transcript, not in the header.** A
quiet `.list-card` strip — a small clock glyph and a faint label above title/meta rows — carries the
same facts as the agent page's schedules fact, scoped to what delivers here: next fire, cadence, last
delivery. An active schedule with no armed occurrence says `no next fire` in the amber warning tone
(`.chip-warn`) rather than quietly reading as active; an off row is muted, and a missing last delivery
says `no delivery yet`. It is a read-only fact like the dossier row, not a message and not a control.

## Browser surfaces are part of the design

Text selection, caret colour, scrollbars, focus rings and underline offsets are themed from the palette
(`::selection`, `caret-color`, `scrollbar-color`, `:focus-visible` with `--focus-ring`). The tab's
title says how many messages wait — `(3) Aviary` — and the installed app's icon carries the same number
through the Badging API; the Mac shell's dock and tray show the same unread mark only — the unread
message count, or a bullet when unread activity has no message count — while decisions waiting and work
in flight are words in the tray tooltip, never badge numbers. Settings' account block
links to `/downloads.html`, a standalone origin page that reads `/downloads/latest.json` and lists the
current macOS DMG/zip and Android APK with checksums; the macOS updater lives in the shell's menu and
tray, not in the web chrome.

## States

Every component ships hover, focus-visible, disabled, loading, empty and error. Empty is a sentence that
explains the state, not a spinner. Disabled controls are only used where the control must stay visible;
a capability the harness lacks is not rendered at all (SPEC §3.5). So a group with nothing in it says
`no sessions` — unless its harness can make one, in which case the row that does is the sentence.

The transcript's read is a state of its own: **“reading the transcript…”** while the detail read is in
flight, the empty-chat illustration only after it returns empty, and a retry when it fails. The thinking
bubble is a **tail** fact as well as a status: a recent user/tool row at the end reads `thinking` until the
assistant line lands, so the dots do not vanish a few seconds before the reply. A **focusing** send has
no thinking bubble: the dots appear only once the bridge has acknowledged the line.

## Viewports: one design, three arrangements

Two breakpoints, each declared twice on purpose — `useNarrow.ts` for behaviour, `styles.css` for the
visuals — with tests that fail if the numbers drift.

- **≥ 1180 px:** rail, reading pane, and the content panel as a third column when it is open. The panel
  starts at 320 px and defaults to 420 px, can be dragged up to 1600 px, and on any window stops leaving
  at least 200 px for the conversation; it resizes from its left seam, and the transcript keeps the
  rest (82 ch max, left-aligned so the rail, the list and the title share one edge). Hover states exist only under
  `@media (hover: hover)`, so a touchscreen never keeps a hover colour after a tap.
- **861–1179 px:** rail and reading pane; the content panel is a full-height sheet over them, because a
  third column there would leave the conversation too narrow to read.
- **≤ 860 px:** one column, two screens. The session detail is pushed over the tree, and its own header
  carries the way back; the content panel is the same full-height sheet. Rows are ≥ 56 px and controls
  ≥ 44 px (`--tap`), the composer pins to the bottom, and `env(safe-area-inset-*)` is paid back at the
  header, the sheet and the composer.
- The phone never receives a control it cannot use, and it never loses a fact: harness, runtime and
  pending attention stay in the header when the panes are gone.

## Verify

Screenshots at 1500×820, 900×700 and 390×844 before any UI commit — plus the phone's content sheet and
its detail screen, which are states the desktop cannot show. Contrast ≥ 4.5:1 for body text, metadata
**and the placeholder**, measured in the browser, not by eye: the faint token sits at 4.84 : 1 on the
selected row in dark and 5.01 : 1 in light, the clock included. Read the *computed* colours, not the
stylesheet — two signal rules (`.attention`, `.overdue`) went missing in a rewrite and every test stayed
green, because jsdom does not apply the cascade. Keyboard tab order through rail → detail → composer →
content toggle → panel. On the phone, the content sheet traps Tab; Escape and the back gesture close it.

**A screenshot is the only check that sees the cascade.** A custom property's `var()` resolves where the
property is declared; jsdom does not resolve it at all, so a green-everywhere avatar passed every test
and was obvious in the first image.
