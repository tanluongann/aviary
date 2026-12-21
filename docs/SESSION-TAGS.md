# Session privacy tags in Aviary

Aviary has a **private/public mode** for hiding NSFW or intimate conversations. A session becomes
sensitive in one of two ways:

- **its agent tags it** — the agent writes a small file in its own profile (below); the plugin reports
  the tags on the session row and detail; or
- **the human marks it** — the eye control in a session's header records a per-user override in
  Aviary's preferences.

In **public mode** sensitive sessions are hidden from every surface in Aviary: the rail, agent pages,
the command palette, unread/working/attention counts, tab and dock badges, desktop and web-push
notifications, and deep links. This is a **UI display mode**, not an access-control boundary: the
harness still owns the conversation and the bridge still serves it to people with access. Each person
has their own mode and overrides, so your hidden sessions are not hidden for anyone else.

## The agent's file

| harness | file |
|---|---|
| DSH | `~/.dsh/profiles/<your-profile>/aviary-session-tags.json` |
| aerie | `<state_dir>/aviary-session-tags-<your-agent-id>.json` (default `~/.aviary/aviary-session-tags-<agent-id>.json`) |

```json
{"sessions": {"aviary-1234-abcd": ["nsfw"]}}
```

A bare map (`{"aviary-1234-abcd": ["nsfw"]}`) works too. The keys are the session ids the harness
already shows you; values are lists of tags using the same rules as agent tags (1–12 tags, each 1–24
characters, letters/numbers plus `. _ -`; a leading `#` is ignored). An empty or missing file means no
session is tagged. The plugin reads the file on every request, so an edit needs no restart.

The tags that make a session sensitive are **`nsfw`** and **`intimate`** (case-insensitive). Other
session tags are allowed and relayed, but public mode ignores them.

## When an agent should tag a session

Tag a conversation when it is clearly NSFW or intimate — sexual content, a romantic or intimate
companion exchange, or anything the human would not want visible on a shared screen. Use `nsfw` for
sexual content and `intimate` for romantic/personal intimacy; when they overlap choose either. The
`aviary-session-tags` skill tells agents to load automatically on an intimate conversation and tag
before the turn ends, without waiting to be asked. Update the file when the human marks a conversation
or corrects you; do not tag another agent's sessions, and do not tag ordinary work. This is courtesy
metadata for the human's display mode, not a content moderation system. Existing sessions can be
tagged by the agent in a backfill review or by the human's eye control.

## The human's override

The eye control in the session header marks the open session as NSFW/intimate or normal for this
person. An override wins over the agent's tag: a normal override lets an agent-tagged session stay
visible in public mode, and a sensitive override hides one the agent never tagged. The override and
the mode live in the signed-in user's bridge preferences (`privacyMode`, `sessionSensitivity`, keyed
like read marks `agent/runtime|session`), so they follow the person between the Mac app and the phone.
The session scope is never sent for another user.

See [the `aviary-session-tags` skill](skills/aviary-session-tags/SKILL.md) for the short agent-facing
version.
