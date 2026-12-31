// Read-aloud: plain-text conversion, chunking, ElevenLabs playback through the bridge, fallback to the
// device's own voices, and the two controls that choose and trigger it.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Items } from "../src/components/Items";
import { Settings } from "../src/components/Settings";
import type { Me } from "../src/types";
import {
  chunkSpeechText,
  resetSpeechForTests,
  speakableText,
  speakItem,
  speechSnapshot,
  stopSpeech,
} from "../src/lib/speech";
import { readSpeechVoiceId, writeSpeechVoiceId } from "../src/lib/prefs";

class FakeAudio {
  static instances: FakeAudio[] = [];
  src: string;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  paused = true;
  play = vi.fn(async () => {
    this.paused = false;
  });
  pause = vi.fn(() => {
    this.paused = true;
  });
  removeAttribute = vi.fn();
  load = vi.fn();
  constructor(src: string) {
    this.src = src;
    FakeAudio.instances.push(this);
  }
  finish() {
    this.onended?.();
  }
  fail() {
    this.onerror?.();
  }
}

class FakeUtterance {
  text: string;
  lang = "";
  voice: unknown;
  onend: (() => void) | null = null;
  onerror: ((event?: { error?: string }) => void) | null = null;
  constructor(text: string) {
    this.text = text;
  }
}

const me: Me = {
  user: { id: "avery", name: "Avery Quinn", email: "avery@example.com", role: "admin" },
  preferences: {},
  auth: "off",
  passkeys: false,
};

const jsonBody = (body: unknown): { ok: boolean; status: number; json: () => Promise<unknown> } => ({
  ok: true,
  status: 200,
  json: async () => body,
});

const catalog = {
  enabled: true,
  modelId: "eleven_v3",
  defaultVoiceId: "voice-calm",
  voices: [
    { id: "voice-calm", name: "Calm — Neutral Narrator" },
    { id: "voice-warm", name: "Warm — Storyteller" },
  ],
};

let synth: { speak: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn>; getVoices: ReturnType<typeof vi.fn> };
let utterances: FakeUtterance[];
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;

beforeEach(() => {
  FakeAudio.instances = [];
  utterances = [];
  resetSpeechForTests();
  vi.stubGlobal("Audio", FakeAudio);
  vi.stubGlobal("SpeechSynthesisUtterance", FakeUtterance);
  Object.defineProperty(URL, "createObjectURL", { configurable: true, writable: true, value: vi.fn(() => "blob:test") });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, writable: true, value: vi.fn() });
  synth = {
    speak: vi.fn((utterance: FakeUtterance) => {
      utterances.push(utterance);
    }),
    cancel: vi.fn(),
    getVoices: vi.fn(() => [{ default: true, lang: "en-US", localService: true, name: "Daniel" }]),
  };
  Object.defineProperty(window, "speechSynthesis", { configurable: true, value: synth });
});

afterEach(() => {
  stopSpeech();
  resetSpeechForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Object.defineProperty(URL, "createObjectURL", { configurable: true, writable: true, value: originalCreate });
  Object.defineProperty(URL, "revokeObjectURL", { configurable: true, writable: true, value: originalRevoke });
});

describe("speakableText", () => {
  it("reads the words, not the Markdown, and keeps v3 audio tags verbatim", () => {
    const text = [
      "# Plan",
      "",
      "**Bold** and *italic* with a [label](https://example.com) and `inline()`.",
      "",
      "```ts",
      "const secret = 42;",
      "```",
      "",
      "| a | b |",
      "| --- | --- |",
      "| 1 | 2 |",
      "",
      "[excited] Done!",
    ].join("\n");
    const spoken = speakableText(text);
    expect(spoken).toContain("Plan");
    expect(spoken).toContain("Bold and italic with a label and inline().");
    expect(spoken).toContain("code block");
    expect(spoken).toContain("[excited] Done!");
    expect(spoken).not.toContain("const secret");
    expect(spoken).not.toContain("https://example.com");
    expect(spoken).not.toContain("**");
    expect(spoken).not.toContain("|");
  });

  it("splits long replies at sentence boundaries under the provider cap", () => {
    const text = Array.from({ length: 12 }, (_, index) => `Sentence number ${index} is here and it has a few words.`).join(" ");
    const chunks = chunkSpeechText(text, 120);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 120)).toBe(true);
    expect(chunks.join(" ").replace(/\s+/g, " ")).toBe(text.replace(/\s+/g, " "));
  });
});

describe("speakItem", () => {
  it("requests the selected ElevenLabs voice through the bridge and plays the returned audio", async () => {
    const requests: Array<{ url: string; body?: { text?: string; voiceId?: string } }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requests.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
        if (url === "/api/speech/voices") return jsonBody(catalog);
        if (url === "/api/speech/tts") {
          return { ok: true, status: 200, blob: async () => new Blob(["ID3"], { type: "audio/mpeg" }) };
        }
        throw new Error(`unexpected ${url}`);
      }),
    );

    const reading = speakItem("item-1", "**Hello** there [excited]", { userId: "avery", voiceId: "voice-warm" });
    await waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
    expect(requests[0]).toMatchObject({ url: "/api/speech/voices" });
    expect(requests[1]).toMatchObject({
      url: "/api/speech/tts",
      body: { text: "Hello there [excited]", voiceId: "voice-warm" },
    });
    expect(speechSnapshot()).toMatchObject({
      status: "speaking",
      itemId: "item-1",
      provider: "elevenlabs",
      voiceId: "voice-warm",
    });
    expect(synth.speak).not.toHaveBeenCalled();

    FakeAudio.instances[0].finish();
    await reading;
    expect(speechSnapshot()).toEqual({ status: "idle" });
  });

  it("streams a voice-call reply into the native helper as PCM chunks", async () => {
    const started: unknown[] = [];
    const chunks: number[][] = [];
    const ends: unknown[] = [];
    const playStreamStart = vi.fn(async (request: { id: string; sampleRate: number; channels?: number }) => {
      started.push(request);
      return { ok: true };
    });
    const playStreamChunk = vi.fn(async (request: { id: string; audio: Uint8Array }) => {
      chunks.push([...request.audio]);
      return { ok: true };
    });
    const playStreamEnd = vi.fn(async (request: { id: string }) => {
      ends.push(request);
      return { ok: true, reason: "finished" };
    });
    (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop = {
      platform: "darwin",
      speech: { playStreamStart, playStreamChunk, playStreamEnd, stop: vi.fn(), onEvent: vi.fn(), transcribe: vi.fn() },
    };
    const requests: Array<{ url: string; body?: Record<string, unknown> }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requests.push({ url, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
        if (url === "/api/speech/voices") return jsonBody(catalog);
        if (url === "/api/speech/tts") {
          const parts = [new Uint8Array([1, 2, 3]), new Uint8Array([4, 5, 6])];
          return {
            ok: true,
            status: 200,
            headers: {
              get: (name: string) =>
                name === "content-type"
                  ? "audio/pcm"
                  : name === "x-audio-sample-rate"
                    ? "24000"
                    : name === "x-audio-channels"
                      ? "1"
                      : null,
            },
            body: {
              getReader: () => {
                let index = 0;
                return {
                  read: async () =>
                    index < parts.length
                      ? { value: parts[index++], done: false }
                      : { value: undefined, done: true },
                  cancel: async () => undefined,
                };
              },
            },
          };
        }
        throw new Error(`unexpected ${url}`);
      }),
    );

    await speakItem("item-call", "Call reply", { voiceId: "voice-warm", purpose: "call" });
    expect(requests.find((entry) => entry.url === "/api/speech/tts")?.body).toMatchObject({
      text: "Call reply",
      voiceId: "voice-warm",
      purpose: "call",
    });
    expect(started[0]).toMatchObject({ sampleRate: 24000, channels: 1 });
    expect(chunks).toEqual([[1, 2], [3, 4, 5, 6]]);
    expect(ends).toEqual([{ id: expect.stringMatching(/^clip-/) }]);
    expect(speechSnapshot()).toEqual({ status: "idle" });
    delete (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop;
  });

  it("omits voiceId for a call with no agent voice so the bridge call voice wins", async () => {
    writeSpeechVoiceId("voice-warm", "avery");
    const bodies: Array<Record<string, unknown>> = [];
    (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop = {
      platform: "darwin",
      speech: {
        playStreamStart: vi.fn(async () => ({ ok: true })),
        playStreamChunk: vi.fn(async () => ({ ok: true })),
        playStreamEnd: vi.fn(async () => ({ ok: true, reason: "finished" })),
        stop: vi.fn(),
        onEvent: vi.fn(),
        transcribe: vi.fn(),
      },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/speech/voices") return jsonBody({ ...catalog, callVoiceId: "call-voice" });
        bodies.push(JSON.parse(String(init?.body ?? "{}")));
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name: string) =>
              name === "content-type"
                ? "audio/pcm"
                : name === "x-audio-sample-rate"
                  ? "24000"
                  : name === "x-audio-channels"
                    ? "1"
                    : null,
          },
          body: {
            getReader: () => {
              let done = false;
              return {
                read: async () =>
                  done ? { value: undefined, done: true } : ((done = true), { value: new Uint8Array([1, 2]), done: false }),
                cancel: async () => undefined,
              };
            },
          },
        };
      }),
    );
    await speakItem("item-call-default", "Call reply", { userId: "avery", purpose: "call" });
    expect(bodies[0]).toMatchObject({ text: "Call reply", purpose: "call" });
    expect(bodies[0]).not.toHaveProperty("voiceId");
    expect(speechSnapshot()).toEqual({ status: "idle" });
    delete (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop;
  });

  it("uses the person's stored voice, and stops the audio when asked", async () => {
    writeSpeechVoiceId("voice-warm", "avery");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === "/api/speech/voices") return jsonBody(catalog);
        const body = JSON.parse(String(init?.body ?? "{}"));
        expect(body.voiceId).toBe("voice-warm");
        return { ok: true, status: 200, blob: async () => new Blob(["ID3"], { type: "audio/mpeg" }) };
      }),
    );
    expect(readSpeechVoiceId("avery")).toBe("voice-warm");
    const reading = speakItem("item-2", "Hello", { userId: "avery" });
    await waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
    stopSpeech();
    await reading;
    expect(FakeAudio.instances[0].pause).toHaveBeenCalled();
    expect(speechSnapshot()).toEqual({ status: "idle" });
  });

  it("uses an agent's own voice and model over the person's stored choice", async () => {
    writeSpeechVoiceId("voice-warm", "avery");
    const bodies: Array<Record<string, unknown>> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === "/api/speech/voices") return jsonBody(catalog);
        bodies.push(JSON.parse(String(init?.body ?? "{}")));
        return { ok: true, status: 200, blob: async () => new Blob(["ID3"], { type: "audio/mpeg" }) };
      }),
    );
    // "hope" is not in the account's listed catalog here; the agent's configured id is still trusted
    // (the bridge enforces its allowlist and the provider is the final judge).
    const reading = speakItem("item-agent-voice", "Hello", { userId: "avery", voiceId: "hope", modelId: "eleven_v4" });
    await waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
    expect(bodies[0]).toMatchObject({ voiceId: "hope", modelId: "eleven_v4" });
    FakeAudio.instances[0].finish();
    await reading;
  });

  it("falls back to the device voices when the provider is not configured", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonBody({ enabled: false, voices: [] })));
    const reading = speakItem("item-3", "[excited] Hello from the fallback", { userId: "avery" });
    await waitFor(() => expect(synth.speak).toHaveBeenCalledTimes(1));
    expect(utterances[0].text).toBe("Hello from the fallback");
    expect(utterances[0].lang).toMatch(/^en/i);
    expect(speechSnapshot()).toMatchObject({ status: "speaking", provider: "system", itemId: "item-3" });
    utterances[0].onend?.();
    await reading;
    expect(speechSnapshot()).toEqual({ status: "idle" });
  });

  it("falls back to browser audio when the native helper refuses playback", async () => {
    const play = vi.fn(async () => ({ ok: false, reason: "error", error: "engine failed" }));
    (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop = {
      platform: "darwin",
      speech: { play, stop: vi.fn(async () => undefined), onEvent: vi.fn(), transcribe: vi.fn() },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/speech/voices") return jsonBody(catalog);
        return { ok: true, status: 200, blob: async () => new Blob(["ID3"], { type: "audio/mpeg" }) };
      }),
    );
    const reading = speakItem("item-native-error", "Still readable", { voiceId: "voice-calm" });
    await waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
    expect(play).toHaveBeenCalledTimes(1);
    FakeAudio.instances[0].finish();
    await reading;
    delete (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop;
  });

  it("plays long replies in sequential chunks and stops between them", async () => {
    let ttsCalls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/speech/voices") return jsonBody(catalog);
        ttsCalls += 1;
        return {
          ok: true,
          status: 200,
          blob: async () => new Blob(["ID3"], { type: "audio/mpeg" }),
          text: async () => "",
        };
      }),
    );
    const long = "A sentence that is repeated enough times to cross the chunk limit. ".repeat(45);
    const reading = speakItem("item-long", long, { voiceId: "voice-calm" });
    await waitFor(() => expect(FakeAudio.instances).toHaveLength(1));
    expect(ttsCalls).toBe(1);
    FakeAudio.instances[0].finish();
    await waitFor(() => expect(FakeAudio.instances).toHaveLength(2));
    expect(ttsCalls).toBe(2);
    stopSpeech();
    await reading;
    expect(speechSnapshot()).toEqual({ status: "idle" });
  });

  it("splits large PCM chunks into bounded native writes and never falls back to system voice after playback starts", async () => {
    const sizes: number[] = [];
    let total = 0;
    const playStreamStart = vi.fn(async () => ({ ok: true }));
    const playStreamChunk = vi.fn(async (request: { id: string; audio: Uint8Array }) => {
      sizes.push(request.audio.length);
      total += request.audio.length;
      return { ok: true };
    });
    const playStreamEnd = vi.fn(async () => ({ ok: true, reason: "finished" }));
    (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop = {
      platform: "darwin",
      speech: { playStreamStart, playStreamChunk, playStreamEnd, stop: vi.fn(), onEvent: vi.fn(), transcribe: vi.fn() },
    };
    const payload = new Uint8Array(20000).fill(7);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/speech/voices") return jsonBody(catalog);
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name: string) =>
              name === "content-type" ? "audio/pcm" : name === "x-audio-sample-rate" ? "24000" : name === "x-audio-channels" ? "1" : null,
          },
          body: {
            getReader: () => {
              let sent = false;
              return {
                read: async () => (sent ? { value: undefined, done: true } : ((sent = true), { value: payload, done: false })),
                cancel: async () => undefined,
              };
            },
          },
        };
      }),
    );
    await speakItem("item-call-split", "Chunk test", { voiceId: "voice-warm", purpose: "call" });
    expect(sizes).toEqual([8192, 8192, 3616]);
    expect(total).toBe(20000);
    delete (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop;

    // Once playback has started, a streaming error must surface instead of replaying via system voice.
    const failingChunk = vi.fn(async () => ({ ok: false, reason: "error" }));
    (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop = {
      platform: "darwin",
      speech: { playStreamStart, playStreamChunk: failingChunk, playStreamEnd, stop: vi.fn(), onEvent: vi.fn(), transcribe: vi.fn() },
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/speech/voices") return jsonBody(catalog);
        return {
          ok: true,
          status: 200,
          headers: {
            get: (name: string) =>
              name === "content-type" ? "audio/pcm" : name === "x-audio-sample-rate" ? "24000" : name === "x-audio-channels" ? "1" : null,
          },
          body: {
            getReader: () => {
              let sent = false;
              return {
                read: async () => (sent ? { value: undefined, done: true } : ((sent = true), { value: new Uint8Array([1, 2, 3, 4]), done: false })),
                cancel: async () => undefined,
              };
            },
          },
        };
      }),
    );
    await speakItem("item-call-fail", "Do not repeat robotically", { voiceId: "voice-warm", purpose: "call" });
    expect(failingChunk).toHaveBeenCalledTimes(1);
    expect(synth.speak).not.toHaveBeenCalled();
    expect(speechSnapshot()).toMatchObject({ status: "idle", provider: "elevenlabs" });
    delete (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop;
  });

  it("reports an error instead of pretending to read when system voices are unavailable", async () => {
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: undefined });
    vi.stubGlobal("SpeechSynthesisUtterance", undefined);
    await speakItem("item-none", "Nothing can speak this", { voiceId: "system" });
    expect(speechSnapshot()).toMatchObject({ status: "idle", error: /read aloud is unavailable/i });
  });

  it("falls back to the device voices when the catalog request fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const reading = speakItem("item-cat", "Offline fallback", {});
    await waitFor(() => expect(synth.speak).toHaveBeenCalledTimes(1));
    expect(utterances[0].text).toBe("Offline fallback");
    utterances[0].onend?.();
    await reading;
    expect(speechSnapshot()).toEqual({ status: "idle" });
  });

  it("falls back to the device voices when ElevenLabs fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/speech/voices") return jsonBody(catalog);
        return { ok: false, status: 502, blob: async () => new Blob([]) };
      }),
    );
    const reading = speakItem("item-4", "[whispers] Still read this", { voiceId: "voice-calm" });
    await waitFor(() => expect(synth.speak).toHaveBeenCalledTimes(1));
    expect(utterances[0].text).toBe("Still read this");
    utterances[0].onend?.();
    await reading;
    expect(speechSnapshot()).toEqual({ status: "idle" });
  });
});

describe("the chat and settings controls", () => {
  it("offers read aloud on an agent line, toggles to stop, and can be stopped by the same button", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => jsonBody({ enabled: false, voices: [] })));
    render(
      <Items
        items={[{ id: "a-1", role: "assistant", text: "The build is green.", at: new Date().toISOString() }]}
        agent={{ id: "fennel", name: "Fennel" }}
        user={me.user}
      />,
    );
    const button = screen.getByRole("button", { name: "read aloud" });
    await act(async () => {
      await userEvent.click(button);
    });
    await waitFor(() => expect(synth.speak).toHaveBeenCalledTimes(1));
    expect(await screen.findByRole("button", { name: "stop reading aloud" })).toBe(button);
    await userEvent.click(button);
    expect(synth.cancel).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "read aloud" })).toBe(button);
  });

  it("says when the bridge has no provider and offers only automatic/system voices", async () => {
    resetSpeechForTests();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/speech/voices") return jsonBody({ enabled: false, voices: [] });
        if (String(input) === "/api/me/devices") return jsonBody({ devices: [] });
        throw new Error(`unexpected ${String(input)}`);
      }),
    );
    render(
      <Settings
        me={me}
        schemeChoice={null}
        onScheme={vi.fn()}
        typeScale="md"
        onTypeScale={vi.fn()}
        accentHue={undefined}
        onAccentHue={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const select = screen.getByTestId("speech-voice");
    await waitFor(() => expect(select).toBeEnabled());
    expect([...select.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
      "automatic",
      "system voice",
    ]);
    expect(screen.getByText(/ElevenLabs is not configured/)).toBeInTheDocument();
  });

  it("keeps a stored voice that has left the account visible as unavailable", async () => {
    resetSpeechForTests();
    writeSpeechVoiceId("voice-gone", "avery");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/speech/voices") return jsonBody(catalog);
        if (String(input) === "/api/me/devices") return jsonBody({ devices: [] });
        throw new Error(`unexpected ${String(input)}`);
      }),
    );
    render(
      <Settings
        me={me}
        schemeChoice={null}
        onScheme={vi.fn()}
        typeScale="md"
        onTypeScale={vi.fn()}
        accentHue={undefined}
        onAccentHue={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const select = screen.getByTestId("speech-voice");
    await waitFor(() => expect(select).toBeEnabled());
    expect(select).toHaveValue("voice-gone");
    expect(screen.getByRole("option", { name: "voice-gone (unavailable)" })).toBeInTheDocument();
  });

  it("lists the account's voices in settings and stores the person's choice", async () => {
    resetSpeechForTests();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        if (String(input) === "/api/speech/voices") return jsonBody(catalog);
        if (String(input) === "/api/me/devices") return jsonBody({ devices: [] });
        throw new Error(`unexpected ${String(input)}`);
      }),
    );
    render(
      <Settings
        me={me}
        schemeChoice={null}
        onScheme={vi.fn()}
        typeScale="md"
        onTypeScale={vi.fn()}
        accentHue={undefined}
        onAccentHue={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const select = screen.getByTestId("speech-voice");
    await waitFor(() => expect(select).toBeEnabled());
    const options = [...select.querySelectorAll("option")].map((option) => option.textContent);
    expect(options).toEqual(["automatic", "system voice", "Calm — Neutral Narrator", "Warm — Storyteller"]);
    expect(screen.getByRole("heading", { name: "voice" })).toBeInTheDocument();
    await userEvent.selectOptions(select, "voice-warm");
    expect(readSpeechVoiceId("avery")).toBe("voice-warm");
    expect(window.localStorage.getItem("aviary.user.avery.speechVoiceId")).toBe("voice-warm");
    await userEvent.selectOptions(select, "system");
    expect(readSpeechVoiceId("avery")).toBe("system");
    const language = screen.getByTestId("speech-language");
    await userEvent.selectOptions(language, "zh-CN");
    expect(window.localStorage.getItem("aviary.user.avery.speechLanguage")).toBe("zh-CN");
  });
});
