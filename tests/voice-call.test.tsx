// Voice-call mode in the composer: start from the compact voice popover, listen hands-free,
// auto-send each utterance, auto-read new replies and barge in when the human speaks again.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Composer } from "../src/components/Composer";
import { resetSpeechForTests, stopSpeech, type BargeInEvent } from "../src/lib/speech";
import { fixtureSessions } from "./fixtures/canonical";

const session = fixtureSessions["fennel/dsh-agent-host:9207"][0];
const catalog = {
  enabled: true,
  modelId: "eleven_v3",
  defaultVoiceId: "voice-calm",
  voices: [{ id: "voice-calm", name: "Calm" }],
};
type Listener = (event: BargeInEvent) => void;

let listeners: Listener[];
let ttsBodies: Array<Record<string, unknown>>;
let stub: {
  transcribe: ReturnType<typeof vi.fn>;
  play: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
  callStart: ReturnType<typeof vi.fn>;
  callStop: ReturnType<typeof vi.fn>;
  callListen: ReturnType<typeof vi.fn>;
  onEvent: ReturnType<typeof vi.fn>;
};

beforeEach(() => {
  listeners = [];
  ttsBodies = [];
  resetSpeechForTests();
  stub = {
    transcribe: vi.fn(async () => ({ ok: false, error: "unused", code: "unavailable" })),
    play: vi.fn(async () => ({ ok: true, reason: "finished" })),
    stop: vi.fn(async () => undefined),
    callStart: vi.fn(async () => ({ ok: true })),
    callStop: vi.fn(async () => ({ ok: true })),
    callListen: vi.fn(async () => ({ ok: true })),
    onEvent: vi.fn((listener: Listener) => {
      listeners.push(listener);
    }),
  };
  (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop = { platform: "darwin", speech: stub };
  vi.stubGlobal("MediaRecorder", class FakeMediaRecorder {});
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/speech/voices") return { ok: true, status: 200, json: async () => catalog };
      if (init?.body) ttsBodies.push(JSON.parse(String(init.body)));
      return { ok: true, status: 200, blob: async () => new Blob(["ID3"], { type: "audio/mpeg" }) };
    }),
  );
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

const draw = (onSend: ReturnType<typeof vi.fn>, sessionValue = session) =>
  render(<Composer session={sessionValue} onSend={onSend as never} audioInput agentName="Fennel" />);

const startCall = async () => {
  fireEvent.click(screen.getByTestId("voice-mode-trigger"));
  fireEvent.click(screen.getByTestId("voice-mode-call"));
  await waitFor(() => expect(screen.getByTestId("composer-mic")).toHaveAttribute("data-mode", "call"));
  fireEvent.click(screen.getByTestId("composer-mic"));
  await waitFor(() => expect(stub.callStart).toHaveBeenCalledTimes(1));
};

describe("voice call mode", () => {
  it("selects voice call from the mode arrow, toggles it from the linked button, listens hands-free and sends the transcript as a voice turn", async () => {
    const onSend = vi.fn();
    draw(onSend);
    await waitFor(() => expect(listeners).toHaveLength(1));
    expect(stub.play).not.toHaveBeenCalled();
    await startCall();
    expect(screen.getByTestId("voice-call")).toBeInTheDocument();
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("connecting voice call");
    emit({ type: "call_permission" });
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("allow Microphone for Aviary Speech");
    emit({ type: "listening", id: "utt-1" });
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("listening — speak anytime");
    emit({ type: "hearing", id: "utt-1" });
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("hearing you");
    emit({ type: "partial", id: "utt-1", text: "check the" });
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("hearing you");
    expect(screen.getByText("check the")).toBeInTheDocument();
    emit({
      type: "final",
      id: "utt-1",
      text: "check the disk",
      durationMs: 900,
      mime: "audio/wav",
      audio: new Uint8Array([1, 2, 3]),
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    const [text, audio, files, options] = onSend.mock.calls[0];
    expect(text).toBe("check the disk");
    expect(audio).toBeUndefined();
    expect(files).toBeUndefined();
    expect(options).toEqual({ voice: true });
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("waiting for Fennel");
    await waitFor(() => expect(stub.callListen).toHaveBeenCalled());
  });

  it("keeps listening while the agent thinks and interrupts the pending turn on a new utterance", async () => {
    const onSend = vi.fn();
    const order: string[] = [];
    const onInterrupt = vi.fn(async () => {
      order.push("interrupt");
      return true;
    });
    onSend.mockImplementation(() => order.push("send"));
    render(
      <Composer
        session={session}
        onSend={onSend as never}
        onInterrupt={onInterrupt}
        audioInput
        agentName="Fennel"
      />,
    );
    await waitFor(() => expect(listeners).toHaveLength(1));
    await startCall();
    emit({ type: "listening", id: "utt-1" });
    emit({ type: "final", id: "utt-1", text: "first question", durationMs: 500 });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(stub.callListen).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("waiting for Fennel");
    emit({ type: "listening", id: "utt-2" });
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("waiting for Fennel");
    emit({ type: "hearing", id: "utt-2" });
    emit({ type: "final", id: "utt-2", text: "second question", durationMs: 500 });
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(2));
    expect(order).toEqual(["send", "interrupt", "send"]);
    expect(onSend.mock.calls[1][3]).toEqual({ voice: true });
    await waitFor(() => expect(stub.callListen).toHaveBeenCalledTimes(2));
  });

  it("auto-reads a new agent reply, resumes listening and lets the human barge in", async () => {
    const onSend = vi.fn();
    let resolvePlay: ((value: { ok: boolean; reason: string }) => void) | undefined;
    stub.play.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePlay = resolve;
        }),
    );
    const view = draw(onSend);
    await waitFor(() => expect(listeners).toHaveLength(1));
    await startCall();
    emit({ type: "listening", id: "utt-1" });
    emit({ type: "final", id: "utt-1", text: "hello", durationMs: 500, audio: new Uint8Array([1]) });
    expect(stub.play).not.toHaveBeenCalled();

    const nextSession = {
      ...session,
      items: [
        ...session.items,
        { id: "call-reply-1", role: "assistant" as const, text: "Hello caller, how can I help?", at: new Date().toISOString() },
      ],
    };
    view.rerender(<Composer session={nextSession} onSend={onSend as never} audioInput agentName="Fennel" />);
    await waitFor(() => expect(stub.play).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("speaking — start talking to interrupt");
    const clip = stub.play.mock.calls[0][0];
    expect(clip.id).toMatch(/^clip-/);

    emit({ type: "barge_in", id: clip.id });
    resolvePlay?.({ ok: false, reason: "barge_in" });
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("hearing you");
    emit({ type: "partial", id: clip.id, text: "actually" });
    emit({ type: "final", id: clip.id, text: "actually wait", durationMs: 600, audio: new Uint8Array([2]) });
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend.mock.calls[1][0]).toBe("actually wait");
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("waiting for Fennel");
  });

  it("auto-reads call replies as streamed PCM when the helper supports it", async () => {
    const onSend = vi.fn();
    const playStreamStart = vi.fn(async (_request: { id: string; sampleRate: number; channels?: number }) => ({ ok: true }));
    const playStreamChunk = vi.fn(async (_request: { id: string; audio: Uint8Array }) => ({ ok: true }));
    const playStreamEnd = vi.fn(async (_request: { id: string }) => ({ ok: true, reason: "finished" }));
    Object.assign(stub, { playStreamStart, playStreamChunk, playStreamEnd });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url === "/api/speech/voices") return { ok: true, status: 200, json: async () => catalog };
        if (url === "/api/speech/tts") {
          if (init?.body) ttsBodies.push(JSON.parse(String(init.body)));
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
                let sent = false;
                return {
                  read: async () =>
                    sent
                      ? { value: undefined, done: true }
                      : ((sent = true), { value: new Uint8Array([1, 2, 3, 4]), done: false }),
                  cancel: async () => undefined,
                };
              },
            },
          };
        }
        throw new Error(`unexpected ${url}`);
      }),
    );
    const view = draw(onSend);
    await waitFor(() => expect(listeners).toHaveLength(1));
    await startCall();
    emit({ type: "listening", id: "utt-1" });
    emit({ type: "final", id: "utt-1", text: "hello", durationMs: 500 });
    const nextSession = {
      ...session,
      items: [
        ...session.items,
        { id: "call-reply-3", role: "assistant" as const, text: "Streamed reply.", at: new Date().toISOString() },
      ],
    };
    view.rerender(<Composer session={nextSession} onSend={onSend as never} audioInput agentName="Fennel" />);
    await waitFor(() => expect(playStreamEnd).toHaveBeenCalledTimes(1));
    const callBody = ttsBodies.find((body) => body.purpose === "call");
    expect(callBody).toBeDefined();
    expect(callBody).not.toHaveProperty("voiceId");
    expect(playStreamStart.mock.calls[0][0]).toMatchObject({ sampleRate: 24000, channels: 1 });
    expect(playStreamChunk).toHaveBeenCalledTimes(1);
    expect(playStreamChunk.mock.calls[0][0]).toMatchObject({ audio: expect.any(Uint8Array) });
  });

  it("reads call replies in the agent's own voice and model when it configures one", async () => {
    const onSend = vi.fn();
    const agentVoice = { voiceId: "hope", modelId: "eleven_v4" };
    const view = render(
      <Composer session={session} onSend={onSend as never} audioInput agentName="Fennel" agentVoice={agentVoice} />,
    );
    await waitFor(() => expect(listeners).toHaveLength(1));
    await startCall();
    emit({ type: "listening", id: "utt-1" });
    emit({ type: "final", id: "utt-1", text: "hello", durationMs: 500 });
    const nextSession = {
      ...session,
      items: [
        ...session.items,
        { id: "call-reply-own-voice", role: "assistant" as const, text: "It is me.", at: new Date().toISOString() },
      ],
    };
    view.rerender(
      <Composer session={nextSession} onSend={onSend as never} audioInput agentName="Fennel" agentVoice={agentVoice} />,
    );
    await waitFor(() =>
      expect(ttsBodies.some((body) => body.voiceId === "hope" && body.modelId === "eleven_v4")).toBe(true),
    );
  });

  it("resumes listening after a reply finishes when the helper does not emit listening", async () => {
    const onSend = vi.fn();
    const view = draw(onSend);
    await waitFor(() => expect(listeners).toHaveLength(1));
    await startCall();
    emit({ type: "listening", id: "utt-1" });
    emit({ type: "final", id: "utt-1", text: "hello", durationMs: 400 });
    const nextSession = {
      ...session,
      items: [...session.items, { id: "call-reply-2", role: "assistant" as const, text: "Hi!", at: new Date().toISOString() }],
    };
    view.rerender(<Composer session={nextSession} onSend={onSend as never} audioInput agentName="Fennel" />);
    await waitFor(() => expect(stub.play).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(stub.callListen).toHaveBeenCalled());
  });

  it("ends the call with its button, restores the ordinary composer and keeps the draft", async () => {
    const onSend = vi.fn();
    draw(onSend);
    await waitFor(() => expect(listeners).toHaveLength(1));
    fireEvent.change(screen.getByLabelText("message"), { target: { value: "draft while calling" } });
    await startCall();
    expect(screen.queryByLabelText("message")).toBeNull();
    expect(screen.queryByTestId("voice-call-end")).toBeNull();
    expect(screen.getByTestId("composer-mic")).toHaveAttribute("aria-label", "end voice call");
    fireEvent.click(screen.getByTestId("composer-mic"));
    await waitFor(() => expect(stub.callStop).toHaveBeenCalledTimes(1));
    expect(screen.getByLabelText("message")).toHaveValue("draft while calling");
  });

  it("keeps the linked toggle and arrow, changes the icon with the mode, and pulses with the chat accent in a call", async () => {
    const onSend = vi.fn();
    draw(onSend);
    await waitFor(() => expect(listeners).toHaveLength(1));
    const mic = screen.getByTestId("composer-mic");
    expect(mic).toHaveAttribute("data-mode", "both");
    fireEvent.click(screen.getByTestId("voice-mode-trigger"));
    fireEvent.click(screen.getByTestId("voice-mode-call"));
    expect(mic).toHaveAttribute("data-mode", "call");
    expect(mic).toHaveAttribute("data-icon", "phone");
    expect(mic).toHaveAttribute("aria-label", "start voice call");
    expect(mic).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(mic);
    await waitFor(() => expect(stub.callStart).toHaveBeenCalledTimes(1));
    const liveMic = screen.getByTestId("composer-mic");
    expect(liveMic).toHaveAttribute("aria-label", "end voice call");
    expect(liveMic).toHaveAttribute("aria-pressed", "true");
    expect(liveMic.closest(".voice-control")).toHaveClass("is-call");
    expect(screen.queryByTestId("voice-call-end")).toBeNull();
    fireEvent.click(liveMic);
    await waitFor(() => expect(stub.callStop).toHaveBeenCalledTimes(1));
    const stoppedMic = screen.getByTestId("composer-mic");
    expect(stoppedMic).toHaveAttribute("aria-label", "start voice call");
    expect(stoppedMic).toHaveAttribute("aria-pressed", "false");
  });

  it("picks voice call from its Option shortcut, shows keycap hints, keeps the paperclip slot and toggles the call with Option+Space", async () => {
    const onSend = vi.fn();
    render(<Composer session={session} onSend={onSend as never} audioInput filesInput agentName="Fennel" />);
    await waitFor(() => expect(listeners).toHaveLength(1));
    expect(screen.getByRole("button", { name: "attach files" })).toBeEnabled();

    fireEvent.click(screen.getByTestId("voice-mode-trigger"));
    const dialog = screen.getByRole("dialog", { name: "voice mode" });
    const call = within(dialog).getByTestId("voice-mode-call");
    expect(call.querySelector("kbd.kbd")).toHaveTextContent("⌥4");
    expect(call).toHaveAttribute("aria-keyshortcuts", "Alt+4");
    expect(within(dialog).getByText("⌥Space")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "4", code: "Digit4", altKey: true });
    expect(screen.queryByRole("dialog", { name: "voice mode" })).toBeNull();
    expect(screen.getByTestId("composer-mic")).toHaveAttribute("data-mode", "call");

    fireEvent.click(screen.getByTestId("voice-mode-trigger"));
    expect(within(screen.getByRole("dialog", { name: "voice mode" })).getByText("toggle call")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: " ", code: "Space", altKey: true });
    await waitFor(() => expect(stub.callStart).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId("voice-call")).toBeInTheDocument();
    // the paperclip stays in its slot while the call bar is shown, so the mic does not shift
    expect(screen.getByRole("button", { name: "attach files" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "attach files" })).toBeDisabled();

    fireEvent.keyDown(window, { key: " ", code: "Space", altKey: true });
    await waitFor(() => expect(stub.callStop).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("voice-call")).toBeNull();
    expect(screen.getByRole("button", { name: "attach files" })).toBeEnabled();
  });

  it("saves each utterance of an answerless note call and resumes listening without waiting for a reply", async () => {
    const onSend = vi.fn();
    const noteSession = { ...session, items: session.items.filter((item) => item.role === "user") };
    render(<Composer session={noteSession} onSend={onSend as never} audioInput voiceCallReply={false} />);
    await waitFor(() => expect(listeners).toHaveLength(1));
    await startCall();
    emit({ type: "listening", id: "utt-1" });
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("listening — speak anytime");
    emit({
      type: "final",
      id: "utt-1",
      text: "buy milk",
      durationMs: 700,
      mime: "audio/wav",
      audio: new Uint8Array([1, 2, 3]),
    });
    expect(onSend).toHaveBeenCalledTimes(1);
    const [text, audio, files, options] = onSend.mock.calls[0];
    expect(text).toBe("buy milk");
    expect(audio).toMatchObject({ mime: "audio/wav", durationMs: 700, blob: expect.any(Blob) });
    expect(files).toBeUndefined();
    expect(options).toEqual({ voice: true });
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("listening — speak anytime");
    expect(screen.getByTestId("voice-call-status")).not.toHaveTextContent("waiting");
    await waitFor(() => expect(stub.callListen).toHaveBeenCalledTimes(1));
    expect(stub.play).not.toHaveBeenCalled();

    emit({ type: "listening", id: "utt-2" });
    emit({ type: "final", id: "utt-2", text: "call mom", durationMs: 400 });
    expect(onSend).toHaveBeenCalledTimes(2);
    expect(onSend.mock.calls[1][0]).toBe("call mom");
    expect(onSend.mock.calls[1][1]).toBeUndefined();
    expect(screen.getByTestId("voice-call-status")).toHaveTextContent("listening — speak anytime");
  });

  it("shows a start failure and a helper error in the composer, and hides call in the browser", async () => {
    const onSend = vi.fn();
    stub.callStart.mockResolvedValueOnce({ ok: false, error: "voice helper unavailable" });
    draw(onSend);
    await waitFor(() => expect(listeners).toHaveLength(1));
    fireEvent.click(screen.getByTestId("voice-mode-trigger"));
    fireEvent.click(screen.getByTestId("voice-mode-call"));
    fireEvent.click(screen.getByTestId("composer-mic"));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("voice helper unavailable"));
    expect(screen.getByLabelText("message")).toBeInTheDocument();

    stub.callStart.mockClear();
    await startCall();
    emit({ type: "listening", id: "utt-1" });
    emit({ type: "call_error", error: "microphone permission was denied" });
    expect(screen.getByRole("alert")).toHaveTextContent("microphone permission was denied");
    fireEvent.click(screen.getByTestId("composer-mic"));
    await waitFor(() => expect(stub.callStop).toHaveBeenCalled());

    delete (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop;
    render(<Composer session={session} onSend={onSend as never} audioInput />);
    fireEvent.click(screen.getAllByTestId("voice-mode-trigger").at(-1)!);
    expect(screen.queryByTestId("voice-mode-call")).toBeNull();
  });
});
