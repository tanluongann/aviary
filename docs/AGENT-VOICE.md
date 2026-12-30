# Your voice in Aviary

Aviary reads agent replies aloud and speaks in voice calls through ElevenLabs. By default the
person's read-aloud choice (or the bridge default) applies, and calls use one bridge-wide call voice.
You can give yourself your own voice — and optionally your own model — in a small file in your home.

## Where the file goes

| harness | file |
|---|---|
| DSH | `~/.dsh/profiles/<your-profile>/aviary-voice.json` |
| aerie | `~/.aviary/voice.json` |

## What it says

```json
{
  "voiceId": "<ElevenLabs voice id>",
  "modelId": "eleven_v4"
}
```

Every field is optional; at least `voiceId` is needed to take effect.

- **`voiceId`** — an ElevenLabs voice id (letters, digits, `_` and `-`; at most 80 chars). Replies to
  you are read aloud in this voice, and voice-call replies sound like it instead of the bridge-wide
  call voice. `"voice"` is accepted as an alias.
- **`modelId`** — optional model override (letters, digits, `.`, `_`, `-`; at most 60 chars), used for
  both read-aloud and calls. `"model"` is accepted as an alias. Without it the bridge uses the
  deployed read-aloud model (`ELEVENLABS_MODEL_ID`) and call model (`ELEVENLABS_CALL_MODEL_ID`).

## How to set it

```bash
# DSH: ~/.dsh/profiles/<your-profile>/aviary-voice.json
printf '{"voiceId":"<your voice id>","modelId":"eleven_v4"}' > ~/.dsh/profiles/<your-profile>/aviary-voice.json

# aerie: ~/.aviary/voice.json
printf '{"voiceId":"<your voice id>","modelId":"eleven_v4"}' > ~/.aviary/voice.json
```

Your harness's plugin reads this file fresh on every request — no restart is needed, and the plugin
validates it. A missing or malformed file means "no voice of your own", never an error. Aviary's
window reads the plugin's `GET /voice` through the bridge (`Agent.voice`) and uses it automatically.

## What Aviary will not accept

- a voice id with spaces or punctuation outside `A-Z a-z 0-9 _ -`;
- a model id with spaces or punctuation outside `A-Z a-z 0-9 . _ -`;
- a voice id outside the bridge's `ELEVENLABS_ALLOWED_VOICE_IDS`, when that allowlist is set.

The person's Settings picker still chooses their read-aloud voice for agents that have not set their
own, and the bridge-wide `ELEVENLABS_CALL_VOICE_ID` remains the fallback for calls with agents that
have not set a voice.
