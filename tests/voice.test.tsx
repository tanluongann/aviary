// Voice input in the composer: the microphone produces an audio note, speech recognition produces words,
// and the three modes decide what is sent. The browser APIs are faked at their seams; the state machine
// is the thing under test. The mic is hold-to-speak: press and hold, release to finish.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer } from "../src/components/Composer";
import { resetSpeechForTests } from "../src/lib/speech";
import { SessionDetail } from "../src/components/SessionDetail";
import type { Session } from "../src/types";
import { fixtureNow, fixtureSessions, mediaSession } from "./fixtures/canonical";

const session = fixtureSessions["fennel/dsh-agent-host:9207"][0];

class FakeRecorder {
  static isTypeSupported = () => true;
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  start() {
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])], { type: this.mimeType }) });
    this.onstop?.();
  }
}

interface FakeResult {
  isFinal: boolean;
  [index: number]: { transcript: string };
}

class FakeSpeech {
  static instances: FakeSpeech[] = [];
  continuous = false;
  interimResults = false;
  lang = "";
  onresult: ((event: { resultIndex: number; results: FakeResult[] }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start() {
    FakeSpeech.instances.push(this);
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onend?.();
  }
  say(text: string, final = true) {
    const result = [{ transcript: text }] as unknown as FakeResult;
    result.isFinal = final;
    this.onresult?.({ resultIndex: 0, results: [result] });
  }
  fail(error: string) {
    this.onerror?.({ error });
  }
  finish() {
    this.onend?.();
  }
}

const install = () => {
  FakeSpeech.instances = [];
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("SpeechRecognition", FakeSpeech);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })),
    },
  });
};

class FakeAudioContext {
  async decodeAudioData() {
    const samples = new Float32Array(4800).fill(0.25);
    return {
      sampleRate: 48000,
      length: samples.length,
      numberOfChannels: 1,
      getChannelData: () => samples,
    };
  }
  close() {
    return Promise.resolve();
  }
}

/** Put the window into the macOS shell with a native speech helper available. */
const installNativeSpeech = (
  transcribe: (request: { audio: Uint8Array; lang?: string }) => Promise<{
    ok: boolean;
    text?: string;
    error?: string;
    code?: string;
  }>,
) => {
  (window as { aviaryDesktop?: unknown }).aviaryDesktop = {
    platform: "darwin",
    speech: { transcribe },
  };
  vi.stubGlobal("AudioContext", FakeAudioContext);
  return transcribe;
};

const holdMic = async () => {
  fireEvent.click(screen.getByTestId("composer-mic"));
  await screen.findByRole("group", { name: "voice message" });
};

/** The main audio button toggles recording: click it again to stop/finish. */
const releaseMic = async () => {
  fireEvent.click(screen.getByTestId("composer-mic"));
};

beforeEach(install);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (window as { aviaryDesktop?: unknown }).aviaryDesktop;
});

describe("the composer's mic", () => {
  it("toggles recording from the button and stops into voice + transcript together", async () => {
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    expect(screen.getByTestId("voice-mode-trigger")).toHaveAttribute("aria-label", "voice mode: both");

    act(() => FakeSpeech.instances[0].say("check the disk"));
    expect(await screen.findByText("check the disk")).toBeInTheDocument();
    await releaseMic();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    const [text, audio] = sent.mock.calls[0];
    expect(text).toBe("check the disk");
    expect(audio).toMatchObject({ mime: "audio/webm" });
    expect(audio.blob.size).toBeGreaterThan(0);
    expect(audio.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("keeps the words in the field for review when the mode is transcript", async () => {
    window.localStorage.setItem("aviary.voiceMode", "transcript");
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    act(() => FakeSpeech.instances[0].say("draft the reply"));
    await releaseMic();
    expect(await screen.findByLabelText("message")).toHaveValue("draft the reply");
    expect(sent).not.toHaveBeenCalled();
  });

  it("lets the human choose the mode before holding the mic", async () => {
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    const trigger = screen.getByTestId("voice-mode-trigger");
    expect(trigger).toHaveTextContent("both");
    expect(screen.getByTestId("composer-mic")).toHaveAttribute("data-icon", "voiceBoth");
    await userEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "voice mode" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "transcript" }));
    expect(screen.queryByRole("dialog", { name: "voice mode" })).toBeNull();
    expect(screen.getByTestId("voice-mode-trigger")).toHaveTextContent("transcript");
    expect(screen.getByTestId("composer-mic")).toHaveAttribute("data-icon", "thread");
    expect(screen.getByTestId("composer-mic")).toHaveAttribute("data-mode", "transcript");
    expect(window.localStorage.getItem("aviary.user.avery.voiceMode")).toBe("transcript");
    await holdMic();
    expect(screen.getByTestId("voice-mode-trigger")).toHaveAttribute("aria-label", "voice mode: transcript");
    expect(screen.getByTestId("voice-mode-trigger")).toHaveTextContent("transcript");
  });

  it("starts and stops from the toggle button itself", async () => {
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    fireEvent.click(screen.getByTestId("composer-mic"));
    await screen.findByRole("group", { name: "voice message" });
    expect(screen.getByTestId("composer-mic").closest(".voice-control")).toHaveClass("is-recording");
    act(() => FakeSpeech.instances[0].say("from the keyboard"));
    await userEvent.click(screen.getByRole("button", { name: "stop and send recording" }));
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0][0]).toBe("from the keyboard");
  });

  it("offers dictation but no audio modes on a harness that accepts text only", async () => {
    window.localStorage.setItem("aviary.voiceMode", "both");
    render(<Composer session={session} onSend={vi.fn()} audioInput={false} />);
    // keyboard toggle keeps the recording open without a held pointer, so the mode popover can be
    // inspected while recording
    fireEvent.click(screen.getByTestId("composer-mic"), { detail: 0 });
    await screen.findByRole("group", { name: "voice message" });
    await userEvent.click(screen.getByTestId("voice-mode-trigger"));
    expect(screen.getByRole("button", { name: "voice" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "both" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "transcript" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "stop dictation" })).toBeInTheDocument();
  });

  it("sends the recording as a file when the harness takes files but not audio", async () => {
    window.localStorage.setItem("aviary.voiceMode", "voice");
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} filesInput />);
    await holdMic();
    expect(screen.getByTestId("voice-mode-trigger")).toHaveAttribute("aria-label", "voice mode: voice");
    await releaseMic();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    const [text, audio, files] = sent.mock.calls[0];
    expect(text).toBe("");
    expect(audio).toBeUndefined();
    expect(files).toEqual([
      expect.objectContaining({
        mime: "audio/webm",
        name: expect.stringMatching(/^voice-note-.*\.webm$/),
      }),
    ]);
  });

  it("sends only the audio in voice mode, without pretending it heard words", async () => {
    window.localStorage.setItem("aviary.voiceMode", "voice");
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    expect(screen.getByTestId("voice-live-status")).toHaveTextContent("recording — tap to send");
    await releaseMic();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0][0]).toBe("");
    expect(sent.mock.calls[0][1].mime).toBe("audio/webm");
  });

  it("discards a recording without sending it", async () => {
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    act(() => FakeSpeech.instances[0].say("never mind"));
    await userEvent.click(screen.getByRole("button", { name: "discard recording" }));
    expect(screen.queryByRole("group", { name: "voice message" })).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });

  it("does not offer a mic when the browser has neither recorder nor recognition", () => {
    vi.unstubAllGlobals();
    render(<Composer session={session} onSend={vi.fn()} audioInput />);
    expect(screen.queryByRole("button", { name: "record a voice message" })).toBeNull();
  });

  it("does not pretend to dictate in the desktop shell: the mic records a voice note", async () => {
    (window as { aviaryDesktop?: unknown }).aviaryDesktop = { platform: "darwin" };
    window.localStorage.setItem("aviary.voiceMode", "both");
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} filesInput />);
    await holdMic();
    // the stored `both` preference is remembered for browsers, but this shell falls back to voice
    expect(screen.getByTestId("voice-mode-trigger")).toHaveAttribute("aria-label", "voice mode: voice");
    expect(screen.getByTestId("voice-live-status")).toHaveTextContent("recording — tap to send");
    await releaseMic();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0][0]).toBe("");
    expect(sent.mock.calls[0][2]).toHaveLength(1);
  });

  it("dictates on release through the macOS speech helper in the desktop shell", async () => {
    const transcribe = installNativeSpeech(vi.fn(async () => ({ ok: true, text: "check the disk" })));
    window.localStorage.setItem("aviary.voiceMode", "transcript");
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    expect(FakeSpeech.instances).toHaveLength(0);
    expect(screen.getByTestId("voice-live-status")).toHaveTextContent("listening — speak anytime");
    await releaseMic();
    await waitFor(() => expect(screen.getByLabelText("message")).toHaveValue("check the disk"));
    expect(transcribe).toHaveBeenCalledTimes(1);
    const request = (transcribe as unknown as ReturnType<typeof vi.fn>).mock.calls[0][0] as { audio: Uint8Array; lang?: string };
    expect(request.lang).toBe(navigator.language);
    expect(Array.from(request.audio.slice(0, 4)).map((byte) => String.fromCharCode(byte)).join("")).toBe("RIFF");
    const header = new DataView(request.audio.buffer, request.audio.byteOffset, request.audio.byteLength);
    expect(header.getUint32(24, true)).toBe(16000);
    expect(request.audio.length).toBe(44 + 1600 * 2);
    expect(sent).not.toHaveBeenCalled();
  });

  it("sends native desktop dictation and the recording together in both mode", async () => {
    installNativeSpeech(vi.fn(async () => ({ ok: true, text: "send this" })));
    window.localStorage.setItem("aviary.voiceMode", "both");
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    await releaseMic();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    const [text, audio] = sent.mock.calls[0];
    expect(text).toBe("send this");
    expect(audio).toMatchObject({ mime: "audio/webm" });
    expect(audio.blob.size).toBeGreaterThan(0);
    expect(FakeSpeech.instances).toHaveLength(0);
  });

  it("reports a native dictation failure instead of inventing words", async () => {
    installNativeSpeech(
      vi.fn(async () => ({ ok: false, error: "speech recognition permission was denied", code: "denied" })),
    );
    window.localStorage.setItem("aviary.voiceMode", "transcript");
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    await releaseMic();
    expect(await screen.findByText("speech recognition permission was denied")).toBeInTheDocument();
    expect(screen.getByLabelText("message")).toHaveValue("");
    expect(sent).not.toHaveBeenCalled();
  });

  it("falls back to a voice note when native dictation fails in both mode", async () => {
    installNativeSpeech(vi.fn(async () => ({ ok: false, error: "no speech was recognized" })));
    window.localStorage.setItem("aviary.voiceMode", "both");
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    await releaseMic();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0][0]).toBe("");
    expect(sent.mock.calls[0][1].mime).toBe("audio/webm");
    expect(await screen.findByText(/no speech was recognized — sent as a voice note/)).toBeInTheDocument();
  });

  it("stops cleanly when recognition fails mid-recording instead of staying on listening", async () => {
    window.localStorage.setItem("aviary.voiceMode", "both");
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    expect(screen.getByTestId("voice-live-status")).toHaveTextContent("listening — speak anytime");
    act(() => FakeSpeech.instances[0].fail("network"));
    expect(await screen.findByText(/recording a voice note instead/)).toBeInTheDocument();
    expect(screen.getByTestId("voice-mode-trigger")).toHaveAttribute("aria-label", "voice mode: voice");
    expect(screen.getByTestId("voice-live-status")).toHaveTextContent("recording — tap to send");
    await releaseMic();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0][0]).toBe("");
    expect(sent.mock.calls[0][1].mime).toBe("audio/webm");
  });

  it("ends dictation-only mode when recognition fails and keeps any words heard", async () => {
    window.localStorage.setItem("aviary.voiceMode", "transcript");
    render(<Composer session={session} onSend={vi.fn()} audioInput />);
    await holdMic();
    act(() => FakeSpeech.instances[0].say("partial words", false));
    act(() => FakeSpeech.instances[0].fail("network"));
    expect(await screen.findByText(/kept the words heard so far/)).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "voice message" })).toBeNull();
    expect(screen.getByLabelText("message")).toHaveValue("partial words");
  });

  it("finishes when the recognizer ends on its own", async () => {
    window.localStorage.setItem("aviary.voiceMode", "transcript");
    render(<Composer session={session} onSend={vi.fn()} audioInput />);
    await holdMic();
    act(() => FakeSpeech.instances[0].say("said that"));
    act(() => FakeSpeech.instances[0].finish());
    await waitFor(() => expect(screen.getByLabelText("message")).toHaveValue("said that"));
    expect(screen.queryByRole("group", { name: "voice message" })).toBeNull();
  });

  it("shows shadcn-style keycap shortcuts in the mode menu and switches modes and toggles from the keyboard", async () => {
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} audioInput />);
    const trigger = screen.getByTestId("voice-mode-trigger");
    expect(trigger).toHaveAttribute("aria-label", "voice mode: both");
    expect(screen.getByTestId("composer-mic")).toHaveAttribute("aria-keyshortcuts", "Alt+Space");
    expect(screen.getByTestId("composer-mic")).toHaveAttribute("title", expect.stringContaining("⌥Space"));

    await userEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "voice mode" });
    const voice = within(dialog).getByRole("button", { name: "voice" });
    expect(voice.querySelector("kbd.kbd")).toHaveTextContent("⌥1");
    expect(voice).toHaveAttribute("aria-keyshortcuts", "Alt+1");
    expect(within(dialog).getByRole("button", { name: "transcript" }).querySelector("kbd.kbd")).toHaveTextContent("⌥2");
    expect(within(dialog).getByRole("button", { name: "both" }).querySelector("kbd.kbd")).toHaveTextContent("⌥3");
    expect(within(dialog).getByText("toggle recording")).toBeInTheDocument();
    expect(within(dialog).getByText("⌥Space")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "1", code: "Digit1", altKey: true });
    expect(screen.queryByRole("dialog", { name: "voice mode" })).toBeNull();
    expect(screen.getByTestId("voice-mode-trigger")).toHaveAttribute("aria-label", "voice mode: voice");
    expect(window.localStorage.getItem("aviary.user.avery.voiceMode")).toBe("voice");
    fireEvent.keyDown(window, { key: "2", code: "Digit2", altKey: true });
    expect(screen.getByTestId("voice-mode-trigger")).toHaveAttribute("aria-label", "voice mode: transcript");
    fireEvent.keyDown(window, { key: "3", code: "Digit3", altKey: true });
    expect(screen.getByTestId("voice-mode-trigger")).toHaveAttribute("aria-label", "voice mode: both");

    // Option+Space toggles recording; pressing it again stops and sends
    fireEvent.keyDown(window, { key: " ", code: "Space", altKey: true });
    await screen.findByRole("group", { name: "voice message" });
    expect(screen.getByTestId("composer-mic").closest(".voice-control")).toHaveClass("is-recording");
    fireEvent.keyDown(window, { key: " ", code: "Space", altKey: true });
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("group", { name: "voice message" })).toBeNull();
  });

  it("does not steal Option shortcuts from an input outside the composer", () => {
    render(<Composer session={session} onSend={vi.fn()} audioInput />);
    const trigger = screen.getByTestId("voice-mode-trigger");
    expect(trigger).toHaveAttribute("aria-label", "voice mode: both");
    const other = document.createElement("input");
    document.body.appendChild(other);
    fireEvent.keyDown(other, { key: "1", code: "Digit1", altKey: true });
    expect(trigger).toHaveAttribute("aria-label", "voice mode: both");
    other.remove();
  });

  it("keeps the paperclip in place (disabled) and attached files visible while recording so the row does not jump", async () => {
    const sent = vi.fn();
    const { container } = render(<Composer session={session} onSend={sent} audioInput filesInput />);
    const input = container.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [new File(["hello"], "notes.txt", { type: "text/plain" })] } });
    expect(await screen.findByText("notes.txt")).toBeInTheDocument();
    const attach = () => screen.getByRole("button", { name: "attach files" });
    expect(attach()).toBeEnabled();

    await holdMic();
    expect(attach()).toBeDisabled();
    expect(screen.getByText("notes.txt")).toBeInTheDocument();
    act(() => FakeSpeech.instances[0].say("check the disk"));
    await releaseMic();
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0][0]).toBe("check the disk");
    expect(sent.mock.calls[0][2]).toEqual([expect.objectContaining({ name: "notes.txt" })]);
    await waitFor(() => expect(attach()).toBeEnabled());
  });
});

describe("native shell capture (Android audio bridge)", () => {
  type NativeEvent = {
    type: string;
    text?: string;
    audio?: Uint8Array;
    mime?: string;
    durationMs?: number;
    error?: string;
  };
  const installNativeCapture = () => {
    resetSpeechForTests();
    const listeners: Array<(event: NativeEvent) => void> = [];
    const captureStart = vi.fn(async () => ({ ok: true }));
    const captureStop = vi.fn(async () => ({ ok: true }));
    const captureCancel = vi.fn();
    (window as { aviaryDesktop?: unknown }).aviaryDesktop = {
      platform: "android",
      speech: {
        captureStart,
        captureStop,
        captureCancel,
        onEvent: (listener: (event: NativeEvent) => void) => listeners.push(listener),
      },
    };
    const emit = (event: NativeEvent) =>
      act(() => {
        for (const listener of [...listeners]) listener(event);
      });
    return { captureStart, captureStop, captureCancel, emit };
  };

  it("runs both mode through native capture and sends the returned WAV with its words", async () => {
    window.localStorage.setItem("aviary.voiceMode", "both");
    const sent = vi.fn();
    const native = installNativeCapture();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    expect(native.captureStart).toHaveBeenCalledWith(expect.objectContaining({ mode: "both" }));
    native.emit({ type: "capture_partial", text: "check the disk" });
    expect(await screen.findByText("check the disk")).toBeInTheDocument();
    await releaseMic();
    expect(native.captureStop).toHaveBeenCalledTimes(1);
    native.emit({
      type: "capture_final",
      text: "check the disk",
      mime: "audio/wav",
      durationMs: 1200,
      audio: new Uint8Array([1, 2, 3, 4]),
    });
    await waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    expect(sent.mock.calls[0][0]).toBe("check the disk");
    expect(sent.mock.calls[0][1]).toMatchObject({ mime: "audio/wav", durationMs: 1200 });
    expect(sent.mock.calls[0][1].blob.size).toBe(4);
  });

  it("keeps native transcript results in the field and never opens MediaRecorder", async () => {
    window.localStorage.setItem("aviary.voiceMode", "transcript");
    const sent = vi.fn();
    const native = installNativeCapture();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    expect(native.captureStart).toHaveBeenCalledWith(expect.objectContaining({ mode: "transcript" }));
    native.emit({ type: "capture_partial", text: "draft the reply" });
    expect(await screen.findByText("draft the reply")).toBeInTheDocument();
    await releaseMic();
    native.emit({ type: "capture_final", text: "draft the reply" });
    expect(await screen.findByLabelText("message")).toHaveValue("draft the reply");
    expect(sent).not.toHaveBeenCalled();
    expect(FakeSpeech.instances).toHaveLength(0);
  });

  it("cancels an active native capture from the discard button", async () => {
    window.localStorage.setItem("aviary.voiceMode", "voice");
    const sent = vi.fn();
    const native = installNativeCapture();
    render(<Composer session={session} onSend={sent} audioInput />);
    await holdMic();
    await userEvent.click(screen.getByRole("button", { name: "discard recording" }));
    expect(native.captureCancel).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("group", { name: "voice message" })).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });
});

describe("stopping a running turn", () => {
  const running: Session = { ...mediaSession, status: "running" };
  const detail = (over: Partial<Parameters<typeof SessionDetail>[0]> = {}) =>
    render(
      <SessionDetail
        session={running}
        now={fixtureNow}
        onDecide={vi.fn()}
        onSend={vi.fn()}
        onStop={vi.fn(async () => true)}
        {...over}
      />,
    );

  it("offers stop where the capability is present, and reports a refusal", async () => {
    const onStop = vi.fn(async () => false);
    detail({ onStop });
    await userEvent.click(screen.getByRole("button", { name: "stop the running turn" }));
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(await screen.findByRole("alert")).toHaveTextContent("could not stop the turn");
  });

  it("says it is stopping while the request is in flight", () => {
    detail({ stopping: true });
    const button = screen.getByRole("button", { name: "stopping the running turn" });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
  });

  it("renders no stop action when the harness has no stop path", () => {
    detail({ onStop: undefined });
    expect(screen.queryByRole("button", { name: /stop the running turn/ })).toBeNull();
  });

  it("offers acknowledge on a failed turn without a resend when the chat is read-only", async () => {
    const onAcknowledgeError = vi.fn();
    detail({
      session: { ...mediaSession, status: "idle", lastError: { message: "Insufficient Balance", code: "QUOTA", at: fixtureNow.toISOString() } },
      onSend: vi.fn(),
      onAcknowledgeError,
    });
    await userEvent.click(screen.getByRole("button", { name: "acknowledge" }));
    expect(onAcknowledgeError).toHaveBeenCalledTimes(1);
  });
});
