// Native hands-free barge-in: the speech controller plays through the desktop helper, and the
// chat's composer turns the helper's live utterance into a sent message (or a draft in transcript
// mode) using the same voice-mode rules as hold-to-talk.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Composer } from "../src/components/Composer";
import {
  onBargeIn,
  resetSpeechForTests,
  speakItem,
  speechSnapshot,
  stopSpeech,
  type BargeInEvent,
} from "../src/lib/speech";
import { writeVoiceMode } from "../src/lib/prefs";
import { fixtureSessions } from "./fixtures/canonical";

const session = fixtureSessions["fennel/dsh-agent-host:9207"][0];
const catalog = {
  enabled: true,
  modelId: "eleven_v3",
  defaultVoiceId: "voice-calm",
  voices: [{ id: "voice-calm", name: "Calm" }],
};

type Listener = (event: BargeInEvent) => void;

interface SpeechStub {
  play: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  onEvent: ReturnType<typeof vi.fn>;
  transcribe: ReturnType<typeof vi.fn>;
}

let listeners: Listener[];
let stub: SpeechStub;

beforeEach(() => {
  listeners = [];
  resetSpeechForTests();
  stub = {
    play: vi.fn(),
    stop: vi.fn(async () => undefined),
    onEvent: vi.fn((listener: Listener) => {
      listeners.push(listener);
    }),
    transcribe: vi.fn(async () => ({ ok: false, error: "unused", code: "unavailable" })),
  };
  (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop = {
    platform: "darwin",
    speech: stub,
  };
  // the native shell can record and transcribe; keep the composer's effective mode on its default
  vi.stubGlobal("MediaRecorder", class FakeMediaRecorder {});
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) },
  });
});

afterEach(() => {
  stopSpeech();
  resetSpeechForTests();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop;
});

const emit = (event: BargeInEvent) => {
  act(() => {
    for (const listener of [...listeners]) listener(event);
  });
};

describe("native barge-in in the composer", () => {
  const draw = (onSend: ReturnType<typeof vi.fn>) => {
    const view = render(<Composer session={session} onSend={onSend as never} audioInput />);
    return view;
  };

  it("streams partial words into the field and sends text + captured audio on the final pause", async () => {
    const onSend = vi.fn();
    draw(onSend);
    await waitFor(() => expect(listeners).toHaveLength(1));
    emit({ type: "barge_in", id: "c1" });
    expect(screen.getByRole("status")).toHaveTextContent("listening — pause to send");
    emit({ type: "partial", id: "c1", text: "check the disk" });
    expect(screen.getByLabelText("message")).toHaveValue("check the disk");
    emit({
      type: "final",
      id: "c1",
      text: "check the disk",
      durationMs: 1200,
      mime: "audio/wav",
      audio: new Uint8Array([1, 2, 3, 4]),
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    const [text, audio, files] = onSend.mock.calls[0];
    expect(text).toBe("check the disk");
    expect(audio).toMatchObject({ mime: "audio/wav", durationMs: 1200 });
    expect(audio.blob).toBeInstanceOf(Blob);
    expect(files).toBeUndefined();
    expect(screen.getByLabelText("message")).toHaveValue("");
    expect(screen.queryByText(/listening/)).toBeNull();
  });

  it("leaves the words in the field in transcript mode", async () => {
    writeVoiceMode("transcript", "avery");
    const onSend = vi.fn();
    draw(onSend);
    await waitFor(() => expect(listeners).toHaveLength(1));
    emit({ type: "barge_in", id: "c2" });
    emit({ type: "final", id: "c2", text: "keep this text", durationMs: 800, audio: new Uint8Array([9]) });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByLabelText("message")).toHaveValue("keep this text");
  });

  it("treats a bare stop/cancel as an interruption, not a message, and keeps the prior draft", async () => {
    const onSend = vi.fn();
    draw(onSend);
    await userType("draft words");
    await waitFor(() => expect(listeners).toHaveLength(1));
    emit({ type: "barge_in", id: "c3" });
    emit({ type: "partial", id: "c3", text: "stop" });
    emit({ type: "final", id: "c3", text: "stop", durationMs: 400, audio: new Uint8Array([1]) });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByLabelText("message")).toHaveValue("draft words");
    expect(screen.queryByText(/listening/)).toBeNull();
  });

  it("sends the transcript alone when the helper could not capture a WAV", async () => {
    const onSend = vi.fn();
    draw(onSend);
    await waitFor(() => expect(listeners).toHaveLength(1));
    emit({ type: "barge_in", id: "c5" });
    emit({ type: "final", id: "c5", text: "words only", durationMs: 0 });
    expect(onSend).toHaveBeenCalledWith("words only", undefined, undefined, { voice: true });
    expect(screen.getByLabelText("message")).toHaveValue("");
  });

  it("restores the draft and explains when the utterance had neither words nor audio", async () => {
    const onSend = vi.fn();
    draw(onSend);
    await userType("draft words");
    await waitFor(() => expect(listeners).toHaveLength(1));
    emit({ type: "barge_in", id: "c6" });
    emit({ type: "final", id: "c6", text: "" });
    expect(onSend).not.toHaveBeenCalled();
    expect(screen.getByLabelText("message")).toHaveValue("draft words");
    expect(screen.getByRole("status")).toHaveTextContent("no speech was heard");
  });

  it("restores the draft on a recognizer error or a helper cancellation", async () => {
    const onSend = vi.fn();
    draw(onSend);
    await userType("keep this");
    await waitFor(() => expect(listeners).toHaveLength(1));
    emit({ type: "barge_in", id: "c7" });
    emit({ type: "partial", id: "c7", text: "half" });
    emit({ type: "error", id: "c7", error: "speech recognition failed" });
    expect(screen.getByLabelText("message")).toHaveValue("keep this");
    expect(screen.getByRole("status")).toHaveTextContent("speech recognition failed");
    emit({ type: "barge_in", id: "c8" });
    expect(screen.getByLabelText("message")).toHaveValue("keep this");
    emit({ type: "cancelled", id: "c8" });
    expect(screen.getByLabelText("message")).toHaveValue("keep this");
    expect(screen.queryByText(/listening/)).toBeNull();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("ignores events for another capture id while listening", async () => {
    const onSend = vi.fn();
    draw(onSend);
    await waitFor(() => expect(listeners).toHaveLength(1));
    emit({ type: "barge_in", id: "c9" });
    emit({ type: "partial", id: "other", text: "not mine" });
    expect(screen.getByLabelText("message")).toHaveValue("");
    emit({ type: "final", id: "other", text: "not mine" });
    expect(onSend).not.toHaveBeenCalled();
    emit({ type: "partial", id: "c9", text: "mine" });
    expect(screen.getByLabelText("message")).toHaveValue("mine");
  });

  it("sends the WAV as a file when the harness accepts files rather than audio parts", async () => {
    const onSend = vi.fn();
    render(<Composer session={session} onSend={onSend as never} filesInput audioInput={false} />);
    await waitFor(() => expect(listeners).toHaveLength(1));
    emit({ type: "barge_in", id: "c10" });
    emit({
      type: "final",
      id: "c10",
      text: "as a file",
      durationMs: 500,
      mime: "audio/wav",
      audio: new Uint8Array([1, 2, 3]),
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    const [text, audio, files] = onSend.mock.calls[0];
    expect(text).toBe("as a file");
    expect(audio).toBeUndefined();
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ mime: "audio/wav", name: expect.stringMatching(/voice-note-.*\.wav$/) });
  });

  it("cancels with the cancel button, restoring the prior draft and stopping the helper", async () => {
    const onSend = vi.fn();
    draw(onSend);
    await userType("keep me");
    await waitFor(() => expect(listeners).toHaveLength(1));
    emit({ type: "barge_in", id: "c4" });
    emit({ type: "partial", id: "c4", text: "never mind this" });
    fireEvent.click(screen.getByRole("button", { name: "cancel" }));
    expect(stub.stop).toHaveBeenCalled();
    expect(screen.getByLabelText("message")).toHaveValue("keep me");
    expect(onSend).not.toHaveBeenCalled();
  });
});

async function userType(value: string) {
  const field = screen.getByLabelText("message");
  fireEvent.change(field, { target: { value } });
}

describe("native playback in the speech controller", () => {
  it("sends audio to the desktop helper and reports barge-in events until the final", async () => {
    let resolvePlay: ((value: { ok: boolean; reason: string }) => void) | undefined;
    stub.play.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePlay = resolve;
        }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/speech/voices") {
          return { ok: true, status: 200, json: async () => catalog };
        }
        return { ok: true, status: 200, blob: async () => new Blob(["ID3"], { type: "audio/mpeg" }) };
      }),
    );
    const events: BargeInEvent[] = [];
    const off = onBargeIn((event) => events.push(event));
    const reading = speakItem("a1", "Hello", { voiceId: "voice-calm" });
    await waitFor(() => expect(stub.play).toHaveBeenCalledTimes(1));
    const request = stub.play.mock.calls[0][0];
    expect(request.id).toMatch(/^clip-/);
    expect(request.audio).toBeInstanceOf(Uint8Array);
    expect(request.mime).toBe("audio/mpeg");
    expect(speechSnapshot()).toMatchObject({ status: "speaking", provider: "elevenlabs" });

    emit({ type: "barge_in", id: request.id });
    resolvePlay?.({ ok: false, reason: "barge_in" });
    await reading;
    expect(speechSnapshot()).toEqual({ status: "idle" });
    emit({ type: "partial", id: request.id, text: "sorry" });
    emit({ type: "final", id: request.id, text: "sorry", durationMs: 500, audio: new Uint8Array([1]) });
    expect(events.map((event) => event.type)).toEqual(["barge_in", "partial", "final"]);
    off();
  });

  it("stops the helper when playback is stopped during barge-in capture", async () => {
    // a provider fetch plus native play that settles only when the helper is stopped
    let resolvePlay: ((value: { ok: boolean; reason: string }) => void) | undefined;
    stub.play.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePlay = resolve;
        }),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/speech/voices") return { ok: true, status: 200, json: async () => catalog };
        return { ok: true, status: 200, blob: async () => new Blob(["ID3"], { type: "audio/mpeg" }) };
      }),
    );
    const reading = speakItem("a2", "Hello", { voiceId: "voice-calm" });
    await waitFor(() => expect(stub.play).toHaveBeenCalledTimes(1));
    stopSpeech();
    expect(stub.stop).toHaveBeenCalled();
    resolvePlay?.({ ok: false, reason: "stopped" });
    await reading.catch(() => undefined);
  });
});
