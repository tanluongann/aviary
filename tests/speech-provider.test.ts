// @vitest-environment node
// The bridge's ElevenLabs provider in isolation: it is off without a key, respects the allowlist and
// refuses bad text before touching the network.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

  it("reads the key from ELEVENLABS_API_KEY_FILE when no inline key is set", async () => {
    const dir = mkdtempSync(join(tmpdir(), "aviary-speech-key-"));
    const file = join(dir, "key");
    writeFileSync(file, "file-key\n", { mode: 0o600 });
    try {
      const fetchImpl = vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ voices: [{ voice_id: "one", name: "One" }] }),
      }));
      const speech = createSpeech({ env: { ELEVENLABS_API_KEY_FILE: file }, fetchImpl });
      expect(speech.describe().enabled).toBe(true);
      await speech.listVoices();
      expect(fetchImpl).toHaveBeenCalledWith(
        "https://api.elevenlabs.io/v1/voices",
        expect.objectContaining({ headers: expect.objectContaining({ "xi-api-key": "file-key" }) }),
      );
      const missing = createSpeech({ env: { ELEVENLABS_API_KEY_FILE: join(dir, "nope") } });
      expect(missing.describe().enabled).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("maps a refused voice list to a quiet provider error instead of crashing", async () => {
    const speech = createSpeech({
      env: { ELEVENLABS_API_KEY: "k" },
      fetchImpl: vi.fn(async () => ({ ok: false, status: 401, json: async () => ({}) })),
      logger: { warn: vi.fn() },
    });
    await expect(speech.listVoices()).rejects.toMatchObject({ status: 502, code: "voices-refused" });
  });

  it("picks the first allowed voice when the configured default is outside the allowlist", async () => {
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: string) => {
      calls.push(input);
      if (input.endsWith("/v1/voices")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            voices: [
              { voice_id: "one", name: "One" },
              { voice_id: "two", name: "Two" },
            ],
          }),
        };
      }
      return { ok: true, status: 200, body: { fake: true } };
    });
    const speech = createSpeech({
      env: {
        ELEVENLABS_API_KEY: "k",
        ELEVENLABS_ALLOWED_VOICE_IDS: "one",
        ELEVENLABS_VOICE_ID: "two",
      },
      fetchImpl,
    });
    const audio = await speech.synthesize({ text: "hello" });
    expect(audio.voiceId).toBe("one");
    expect(audio.modelId).toBe("eleven_v3");
    expect(calls.some((url) => url.includes("/v1/text-to-speech/one/stream"))).toBe(true);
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
