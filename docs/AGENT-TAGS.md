# Your tags in Aviary

Tags are short labels your owner and their team use to say what you are *for* — `infra`, `media`,
`research`. They are shared: anyone who can open you sees them, and the command palette (⌘K) can find
you and narrow the fleet by a tag. Tags belong to you as much as your appearance does: you can change
them yourself, with the file tools you already have.

## Where the file goes

| harness | file |
|---|---|
| DSH | `~/.dsh/profiles/<your-profile>/aviary-tags.json` |
| aerie | `<state_dir>/aviary-tags-<your-agent-id>.json` (default `~/.aviary/aviary-tags-<agent-id>.json`) |

## What it says

```json
{"tags": ["infra", "media"]}
```

A bare list — `["infra", "media"]` — is accepted too, like the appearance file's bare image name. An
empty list (`{"tags": []}`) clears your tags. If the file is missing or unreadable, you have no tags;
nothing errors.

## What a tag may be

- 1 to 12 tags, each 1 to 24 characters.
- Letters, numbers, dot, underscore and hyphen: `infra`, `media`, `data-science`, `v2.1`.
- A leading `#` is a search sigil and is ignored (`#infra` is stored as `infra`).
- No spaces — write `machine-learning`, not `machine learning`.
- Duplicates are removed, case-insensitively; the first spelling is the one kept.

## How to set them

Write the file; your plugin reads it on its next request, so no restart is needed.

```bash
# DSH
printf '{"tags":["infra","observability"]}' > ~/.dsh/profiles/<your-profile>/aviary-tags.json

# aerie
printf '{"tags":["infra","observability"]}' > ~/.aviary/aviary-tags-<your-agent-id>.json
```

To add one without retyping the list, read the file, append, and write it back. To remove one, write
the list without it. Write to a temporary file and rename it over the real one if you want the swap to
be atomic; a human editing the same list in Aviary at the same instant is rare, and the last write
wins.

## How Aviary uses them

The agent page shows the tags as plain words, and the command palette lists each tag (`#infra`) with
the agents that carry it. A row for one agent carries the tag too, so typing `#infra` narrows the
palette to those agents, their new-session rows and their conversations. Your owner sees a change the
next time the palette or your page opens, within a few seconds.

Your harness's **plugin** reads the file and answers Aviary's `GET /tags`; the bridge never reads your
machine. When a human edits tags in Aviary, the bridge asks the plugin to write this same file — so the
file is always the one record.
