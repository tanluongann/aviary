// @vitest-environment node
// The bridge's ElevenLabs provider in isolation: it is off without a key, respects the allowlist and
// refuses bad text before touching the network.

import { describe, expect, it, vi } from "vitest";
import { createSpeech, cleanSpeechText, MAX_SPEECH_CHARS, SpeechError } from "../server/speech.mjs";

describe("the bridge speech provider", () => {
  it("is disabled without a key and never calls upstream", async () => {
    const fetchImpl = vi.fn();
    const speech = createSpeech({ env: {}, fetchImpl });
    expect(speech.describe().enabled).toBe(false);
    await expect(speech.listVoices()).resolves.toMatchObject({ enabled: false, voices: [] });
    await expect(speech.synthesize({ text: "hello" })).rejects.toMatchObject({ status: 503, code: "disabled" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("lets an explicit disable switch win over a present key", () => {
    const speech = createSpeech({ env: { ELEVENLABS_API_KEY: "k", ELEVENLABS_ENABLED: "off" } });
    expect(speech.describe().enabled).toBe(false);
  });

  it("trims text and caps it at the provider limit", () => {
    expect(cleanSpeechText("  hello  ")).toBe("hello");
    expect(() => cleanSpeechText("   ")).toThrowError(SpeechError);
    expect(() => cleanSpeechText(42 as unknown as string)).toThrowError(SpeechError);
    expect(() => cleanSpeechText("x".repeat(MAX_SPEECH_CHARS + 1))).toThrowError(/at most/);
  });

  it("filters the account's voice list through the allowlist and maps only safe fields", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        voices: [
          { voice_id: "one", name: "One", labels: { language: "en", gender: "neutral" }, description: "calm", preview_url: "https://secret" },
          { voice_id: "two", name: "Two", labels: {} },
        ],
      }),
    }));
    const speech = createSpeech({
      env: { ELEVENLABS_API_KEY: "k", ELEVENLABS_ALLOWED_VOICE_IDS: "one, missing", ELEVENLABS_VOICE_ID: "two" },
      fetchImpl,
    });
    const listed = await speech.listVoices();
    expect(listed.enabled).toBe(true);
    expect(listed.defaultVoiceId).toBe("one");
    expect(listed.voices).toEqual([{ id: "one", name: "One", language: "en", gender: "neutral", description: "calm" }]);
    expect(JSON.stringify(listed)).not.toContain("secret");
    await expect(speech.synthesize({ text: "hi", voiceId: "two" })).rejects.toMatchObject({ status: 400 });
  });
});
