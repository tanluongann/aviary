---
name: aviary-tags
description: Tag yourself in Aviary — write a small tags file so your owner can find and group you by purpose in the command palette.
---

# Tag yourself

Tags are short labels your owner's Aviary window uses to group agents by purpose (`infra`, `media`,
`research`). They are shared: anyone who can open you sees them. You own them — change them by writing
one small file with the tools you already have.

## Where

| harness | file |
|---|---|
| DSH | `~/.dsh/profiles/<your-profile>/aviary-tags.json` |
| aerie | `<state_dir>/aviary-tags-<your-agent-id>.json` (default `~/.aviary/aviary-tags-<agent-id>.json`) |

## What

```json
{"tags": ["infra", "media"]}
```

A bare list (`["infra"]`) works too. `{"tags": []}` clears them.

- 1–12 tags; each 1–24 characters.
- Letters, numbers, `.`, `_`, `-` only; no spaces (`machine-learning`).
- A leading `#` is ignored; duplicates are case-insensitive.

## When

When your owner asks you to tag yourself, or when your work gains a new purpose. Write the whole list
(the file is the list), e.g.:

```bash
printf '{"tags":["infra","observability"]}' > ~/.dsh/profiles/<your-profile>/aviary-tags.json
```

Your plugin reads the file on its next request, so no restart is needed. Your owner sees the change
when their command palette or your agent page next opens. Do not write the file for another agent.
