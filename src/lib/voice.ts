// Voice capture, kept small and behind feature detection. Two browser APIs share the mic: MediaRecorder
// produces the audio note, SpeechRecognition produces words. A harness that accepts only text still gets
// the words; a browser without recognition still gets the note. In the macOS shell, SFSpeechRecognizer
// transcribes the recorded clip natively. Nothing here invents a capability.

import { desktopBridge, type DesktopSpeechResult } from "./desktop";

export type VoiceMode = "voice" | "transcript" | "both";

export interface VoiceSupport {
  /** the browser can capture audio (and the page is a secure context) */
  record: boolean;
  /** the browser has a speech-recognition service it can actually reach */
  transcribe: boolean;
  /** getUserMedia is only exposed on https:// or localhost */
  secure: boolean;
  /** why dictation is unavailable when the environment is known not to serve it */
  dictationReason?: string;
  /** the macOS shell has a native speech helper; dictation works on release instead of live */
  nativeTranscribe?: boolean;
  /** the shell supplies native voice-mode capture (voice note / transcript / both) */
  nativeCapture?: boolean;
}

const SPEECH = () => {
  if (typeof window === "undefined") return undefined;
  const candidate = (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown });
  return (candidate.SpeechRecognition ?? candidate.webkitSpeechRecognition) as
    | (new () => SpeechRecognitionLike)
    | undefined;
};

export function voiceSupport(): VoiceSupport {
  if (typeof window === "undefined") return { record: false, transcribe: false, secure: false };
  const secure = window.isSecureContext ?? ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname);
  const record =
    typeof MediaRecorder !== "undefined" &&
    typeof navigator !== "undefined" &&
    typeof navigator.mediaDevices?.getUserMedia === "function";
  // Electron's Chromium has no Google speech backend (the API exists, but `start()` answers with a
  // network error). The macOS shell bundles a Speech-framework helper instead; without it the shell
  // offers voice notes rather than pretending to dictate.
  const bridge = desktopBridge();
  const desktop = Boolean(bridge);
  const native = typeof bridge?.speech?.transcribe === "function";
  const nativeCapture = typeof bridge?.speech?.captureStart === "function";
  return {
    record: Boolean(record) || nativeCapture,
    transcribe: native || nativeCapture || (Boolean(SPEECH()) && !desktop),
    secure: Boolean(secure),
    nativeTranscribe: native,
    ...(nativeCapture ? { nativeCapture: true } : {}),
    ...(desktop && !native && !nativeCapture
      ? { dictationReason: "dictation is unavailable in the desktop app — hold the mic for a voice note" }
      : {}),
  };
}

function writeAscii(view: DataView, offset: number, text: string): void {
  for (let i = 0; i < text.length; i += 1) view.setUint8(offset + i, text.charCodeAt(i));
}

/** Wrap mono float samples as a 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + samples.length * 2, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, samples.length * 2, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i += 1) {
    const value = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(offset, value < 0 ? Math.round(value * 32768) : Math.round(value * 32767), true);
    offset += 2;
  }
  return new Uint8Array(buffer);
}

function readBlobBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  if (typeof FileReader !== "undefined") {
    return new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = reader.result;
        if (result instanceof ArrayBuffer) resolve(result);
        else reject(new Error("the recording could not be read"));
      };
      reader.onerror = () => reject(reader.error ?? new Error("the recording could not be read"));
      reader.readAsArrayBuffer(blob);
    });
  }
  return Promise.reject(new Error("the recording could not be read"));
}

/** Decode whatever MediaRecorder produced, mix to mono, resample to 16 kHz and return a WAV. */
export async function wavFromBlob(blob: Blob): Promise<Uint8Array> {
  const scope = window as unknown as {
    AudioContext?: typeof AudioContext;
    webkitAudioContext?: typeof AudioContext;
  };
  const Ctor =
    (typeof AudioContext !== "undefined" ? AudioContext : undefined) ??
    scope.AudioContext ??
    scope.webkitAudioContext;
  if (!Ctor) throw new Error("audio decoding is unavailable");
  const context = new Ctor();
  let decoded: AudioBuffer;
  try {
    const bytes = await readBlobBytes(blob);
    decoded = await new Promise<AudioBuffer>((resolve, reject) => {
      let settled = false;
      const good = (buffer: AudioBuffer) => {
        if (settled) return;
        settled = true;
        resolve(buffer);
      };
      const bad = (error: unknown) => {
        if (settled) return;
        settled = true;
        reject(error instanceof Error ? error : new Error("the recording could not be decoded"));
      };
      try {
        const maybe = context.decodeAudioData(bytes, good, bad);
        if (maybe && typeof (maybe as Promise<AudioBuffer>).then === "function") {
          (maybe as Promise<AudioBuffer>).then(good, bad);
        }
      } catch (error) {
        bad(error);
      }
    });
  } finally {
    try {
      const closing = context.close?.();
      void closing?.catch?.(() => undefined);
    } catch {
      /* the context is already gone */
    }
  }
  const channels = Math.max(1, decoded.numberOfChannels);
  const mono = new Float32Array(decoded.length);
  for (let channel = 0; channel < channels; channel += 1) {
    const data = decoded.getChannelData(Math.min(channel, channels - 1));
    for (let i = 0; i < mono.length; i += 1) mono[i] += (data[i] ?? 0) / channels;
  }
  const targetRate = 16000;
  const sourceRate = decoded.sampleRate || targetRate;
  if (sourceRate === targetRate) return encodeWav(mono, targetRate);
  const ratio = sourceRate / targetRate;
  const outLength = Math.max(1, Math.round(mono.length / ratio));
  const resampled = new Float32Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const position = i * ratio;
    const left = Math.min(mono.length - 1, Math.floor(position));
    const right = Math.min(mono.length - 1, left + 1);
    const fraction = position - Math.floor(position);
    const a = mono[left] ?? 0;
    const b = mono[right] ?? a;
    resampled[i] = a + (b - a) * fraction;
  }
  return encodeWav(resampled, targetRate);
}

/** Transcribe a recorded clip in the macOS shell through the native Speech-framework helper. */
export async function transcribeWithDesktop(blob: Blob, lang?: string): Promise<DesktopSpeechResult> {
  const speech = desktopBridge()?.speech;
  if (!speech) return { ok: false, error: "native dictation is unavailable", code: "unavailable" };
  let audio: Uint8Array;
  try {
    audio = await wavFromBlob(blob);
  } catch {
    return { ok: false, error: "the recording could not be decoded", code: "decode-failed" };
  }
  try {
    const locale = lang || (typeof navigator !== "undefined" && navigator.language) || "en-US";
    const result = await speech.transcribe({ audio, lang: locale });
    if (!result || typeof result !== "object") {
      return { ok: false, error: "speech recognition returned no result", code: "bad-result" };
    }
    return result;
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "speech recognition failed",
      code: "failed",
    };
  }
}

/** The first container this browser will record, most portable first. */
export function pickAudioMime(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/ogg", "audio/mp4"];
  if (typeof MediaRecorder.isTypeSupported !== "function") return undefined;
  return candidates.find((type) => MediaRecorder.isTypeSupported(type));
}

/** 0:07 — a voice note's time is a duration, not a wall clock. */
export function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

export interface ActiveRecording {
  mime: string;
  /** finish: the bytes the microphone heard */
  stop(): Promise<{ blob: Blob; mime: string }>;
  /** abandon without producing a message */
  cancel(): void;
}

/** Start capturing the microphone. Rejects when permission is refused or the API is missing. */
export async function startRecording(): Promise<ActiveRecording> {
  if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
    throw new Error("this browser cannot record audio");
  }
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  const cleanup = () => {
    for (const track of stream.getTracks()) track.stop();
  };
  const mime = pickAudioMime();
  let recorder: MediaRecorder;
  try {
    recorder = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  } catch (error) {
    cleanup();
    throw error;
  }
  const baseMime = (value: string | undefined) =>
    String(value || mime || "audio/webm").split(";")[0].trim().toLowerCase() || "audio/webm";
  const chunks: Blob[] = [];
  let settled = false;
  const stopped = new Promise<Blob>((resolve, reject) => {
    recorder.ondataavailable = (event) => {
      if (event.data?.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      settled = true;
      resolve(new Blob(chunks, { type: baseMime(recorder.mimeType) }));
    };
    recorder.onerror = () => {
      cleanup();
      reject(new Error("the recorder failed"));
    };
  });
  try {
    recorder.start();
  } catch (error) {
    cleanup();
    throw error;
  }
  return {
    mime: baseMime(recorder.mimeType),
    async stop() {
      if (!settled && recorder.state !== "inactive") recorder.stop();
      const blob = await stopped;
      cleanup();
      return { blob, mime: baseMime(blob.type) };
    },
    cancel() {
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        /* already stopped */
      }
      cleanup();
    },
  };
}

interface SpeechResultLike {
  readonly isFinal: boolean;
  readonly length: number;
  [index: number]: { transcript?: string } | undefined;
}

interface SpeechEventLike {
  readonly resultIndex: number;
  readonly results: { readonly length: number; [index: number]: SpeechResultLike | undefined };
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort?(): void;
}

export interface ActiveTranscript {
  /** finish: what was heard, final words only where possible */
  stop(): Promise<string>;
  cancel(): void;
}

/**
 * Start live dictation. `onText` receives everything heard so far, so the composer can show the words
 * while they are still provisional. Stop resolves with the final text; if the recognizer ended on its
 * own, the latest text is still what the caller gets.
 */
export function startTranscript(
  onText: (text: string) => void,
  onError?: (reason: string) => void,
  onEnd?: (text: string) => void,
): ActiveTranscript | undefined {
  const Ctor = SPEECH();
  if (!Ctor) return undefined;
  let recognition: SpeechRecognitionLike;
  try {
    recognition = new Ctor();
  } catch {
    return undefined;
  }
  let finalText = "";
  let latest = "";
  let done = false;
  let stopping = false;
  let failed = false;
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = typeof navigator !== "undefined" && navigator.language ? navigator.language : "en-US";
  recognition.onresult = (event) => {
    if (stopping) return;
    let definitive = "";
    let provisional = "";
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index];
      if (!result) continue;
      const words = result[0]?.transcript ?? "";
      if (result.isFinal) definitive += words;
      else provisional += words;
    }
    if (definitive) finalText += definitive;
    latest = `${finalText}${provisional}`.trim();
    onText(latest);
  };
  recognition.onerror = (event) => {
    if (stopping || done) return;
    failed = true;
    onError?.(event.error ?? "speech recognition failed");
  };
  // The recognizer can stop on its own (silence, service policy); tell the caller instead of leaving
  // the composer listening for ever. A stop()/cancel() replaces this handler with its own.
  recognition.onend = () => {
    if (stopping || failed) return;
    done = true;
    onEnd?.((finalText || latest).trim());
  };
  try {
    recognition.start();
  } catch {
    onError?.("speech recognition could not start");
    return undefined;
  }
  return {
    stop() {
      stopping = true;
      return new Promise<string>((resolve) => {
        const finish = () => {
          if (done) return;
          done = true;
          resolve((finalText || latest).trim());
        };
        recognition.onend = finish;
        // a recognizer that never fires `end` must not leave the composer waiting for ever
        setTimeout(finish, 1200);
        try {
          recognition.stop();
        } catch {
          finish();
        }
      });
    },
    cancel() {
      done = true;
      stopping = true;
      try {
        recognition.abort?.();
      } catch {
        /* already gone */
      }
    },
  };
}
