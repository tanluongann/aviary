---
name: aviary-session-tags
description: Keep intimate or NSFW sessions out of the human's public mode — load this automatically when a conversation is sexual or intimate and write the session's tag to your per-agent session-tags file.
---

# Tag a session as NSFW / intimate

Aviary has a **private/public mode**: in public mode, the human's window hides every session tagged
`nsfw` or `intimate` from the rail, search, counts, notifications and deep links. Tagging is a courtesy
for the human's screen; the conversation itself is untouched.

## When to load this

**Load this automatically — do not wait to be asked.** Load it at the start of any sexual or intimate
conversation, or as soon as a conversation turns that way, and write the current session's tag before
your turn ends. Ordinary work, infra, music, images and planning stay untagged unless the conversation
itself is personal/intimate. If the human asks you to mark a session or to backfill existing personal
sessions, review the sessions and write the tags as described below.

## Where

| harness | file |
|---|---|
| DSH | `~/.dsh/profiles/<your-profile>/aviary-session-tags.json` — the **profile dir**, not `~/.dsh/<agent>/` |
| aerie | `<state_dir>/aviary-session-tags-<your-agent-id>.json` (default `~/.aviary/aviary-session-tags-<agent-id>.json`) |

## What

```json
{"sessions": {"<session-id>": ["intimate"]}}
```

A bare map (`{"<session-id>": ["intimate"]}`) works too. Use the session id the harness gives you for
the current conversation (the time-context reading's `Session id`).

- Only `nsfw` and `intimate` trigger public-mode hiding (case-insensitive). Use `nsfw` for explicit
  sexual content and `intimate` for romantic/personal intimacy; either is fine when both apply.
- Same shape as tags: 1–12 per session, 1–24 characters, letters/numbers plus `. _ -`.
- Read the file first if it exists, change your session's entry, and write the whole map back atomically;
  preserve other sessions' entries. Never tag another agent's sessions.

Example — mark the current session:

```bash
# DSH — replace <profile> and <session-id>
python3 - <<'PY'
import json, os
p = os.path.expanduser("~/.dsh/profiles/<profile>/aviary-session-tags.json")
try:
    data = json.load(open(p))
except (OSError, ValueError):
    data = {}
sessions = data.get("sessions") if isinstance(data.get("sessions"), dict) else data
sessions["<session-id>"] = ["intimate"]
json.dump({"sessions": sessions}, open(p, "w"))
PY
```

(Use the file tools you already have rather than a shell call if that is simpler.)

## Backfilling existing personal sessions

When asked to backfill, inspect your own session titles and content, and tag every session that is
clearly sexual/NSFW or romantic/intimate — including old personal chats — in the same file. Leave
ordinary work and uncertain sessions untagged, and do not tag the temporary session carrying the
backfill request unless its own conversation becomes personal. Report which ids you tagged and which
you skipped.

Your plugin reads the file on its next request, so no restart is needed. Your owner sees the tags in
Aviary the next time their session list refreshes.
