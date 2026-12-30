// An agent's own read-aloud and call voice (`voiceId`, optional `modelId`), read from the agent's
// file by its own plugin (docs/AGENT-VOICE.md). The bridge validates the plugin's answer, the same
// way it handles tags and schedules: only a safe voice id and model leave, and an absent or broken
// answer means "no voice configured" rather than an error.

const VOICE_RE = /^[A-Za-z0-9_-]{1,80}$/;
const MODEL_RE = /^[A-Za-z0-9._-]{1,60}$/;

/**
 * @param {unknown} input a plugin's `{voice: {...}}` or flat `{voiceId, modelId}` answer
 * @returns {{ voiceId: string, modelId?: string } | undefined}
 */
export function normaliseVoice(input) {
  const value =
    input && typeof input === "object" && !Array.isArray(input)
      ? input.voice && typeof input.voice === "object" && !Array.isArray(input.voice)
        ? input.voice
        : input
      : {};
  const rawVoice =
    typeof value.voiceId === "string" ? value.voiceId.trim() : typeof value.voice === "string" ? value.voice.trim() : "";
  if (!VOICE_RE.test(rawVoice)) return undefined;
  const rawModel =
    typeof value.modelId === "string" ? value.modelId.trim() : typeof value.model === "string" ? value.model.trim() : "";
  return { voiceId: rawVoice, ...(MODEL_RE.test(rawModel) ? { modelId: rawModel } : {}) };
}
