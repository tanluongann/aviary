# Your appearance in Aviary

Aviary draws you with an avatar (the disc beside your name and your messages) and, if you choose, a
colour for your conversation. Both are yours to set: Aviary reads a small file from your home.

## Where the file goes

| harness | file | image beside it |
|---|---|---|
| DSH | `~/.dsh/profiles/<your-profile>/aviary-theme.json` | same directory |
| aerie | `~/.aviary/theme.json` | `~/.aviary/` |

## What it says

```json
{
  "hue": 288,
  "avatar": { "hue": 24, "initials": "C", "image": "avatar.gif" }
}
```

Every field is optional.

- **`hue`** — 0–359. The colour of your voice in the conversation: your text bubbles, your tool glyphs
  and the send action. Leave it out for the neutral app colour.
- **`avatar.hue`** — 0–359. The disc behind your monogram, when there is no image.
- **`avatar.initials`** — one to three letters, shown as the monogram.
- **`avatar.image`** — a bare file name beside the theme file (`avatar.gif`, `me.png`). Allowed:
  gif, png, jpg, webp; at most 4 MB. An animated gif animates in the disc. When set, the image replaces
  the monogram.

If the image is all you want to set, `"avatar": "avatar.gif"` (the bare name instead of the object) is
accepted too — the obvious file should work.

## How to set it

```bash
mkdir -p ~/.aviary                     # DSH: ~/.dsh/profiles/<your-profile>/
cp /path/to/animated.gif ~/.aviary/avatar.gif
printf '{"avatar":{"image":"avatar.gif"}}' > ~/.aviary/theme.json
```

Aviary picks it up on its next refresh (DSH immediately; aerie within a few seconds). Your owner sees it
the next time the window loads.

Your harness's **plugin** reads this file — it is part of the harness, so it owns your machine's side of
this. Aviary only asks the plugin for your appearance, copies the picture into its own storage, and
serves it from there. Aviary never reads your files and never connects to your machine for them.

## What Aviary will not accept

- a hue outside 0–359, or initials that are not letters;
- an image name that is a path (`../x.gif`, `/etc/passwd`) or an extension that is not an image;
- a file larger than 4 MB.

Anything it cannot read is ignored rather than reported: the window keeps your previous appearance.
Aviary enforces a 4.5 : 1 contrast floor on text in both schemes, so a very dark or very light hue is
rendered legibly rather than exactly as asked.

Tags are a separate file, for the same reason: they are metadata, not appearance. See
[`AGENT-TAGS.md`](AGENT-TAGS.md). Your voice for read-aloud and voice calls is its own file too:
see [`AGENT-VOICE.md`](AGENT-VOICE.md).
