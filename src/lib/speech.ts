// Read-aloud for the conversation: a reply is turned into plain speech text, synthesized through the
// bridge's ElevenLabs provider when one is configured, and played through the device's audio output.
// Without a provider — or when it fails — the browser/macOS system voices take over. One reply reads
// at a time; starting another, pressing stop, switching chats, or touching the mic ends the first.

import { useEffect, useState, useSyncExternalStore } from "react";
import { readSpeechLanguage, readSpeechVoiceId } from "./prefs";
import { desktopBridge, type DesktopSpeechEvent } from "./desktop";

export interface SpeechVoice {
  id: string;
  name: string;
  language?: string;
  accent?: string;
  gender?: string;
  description?: string;
  category?: string;
}

export interface SpeechCatalog {
  enabled: boolean;
  modelId?: string;
  defaultVoiceId?: string;
  /** the bridge-wide voice for calls when neither the agent nor the caller names one */
  callVoiceId?: string;
  voices: SpeechVoice[];
}

export type BargeInEvent = DesktopSpeechEvent;

export type SpeechStatus = "idle" | "loading" | "speaking";
export type SpeechProvider = "elevenlabs" | "system";

export interface SpeechSnapshot {
  status: SpeechStatus;
  /** the transcript line being read, when one is active (or the one whose attempt failed) */
  itemId?: string;
  provider?: SpeechProvider;
  voiceId?: string;
  /** why the last attempt produced no speech */
  error?: string;
}

const EMPTY_CATALOG: SpeechCatalog = { enabled: false, voices: [] };
/** ElevenLabs caps one synthesis request at 3,000 characters; leave headroom for sentence boundaries. */
export const SPEECH_CHUNK_CHARS = 2600;

let snapshot: SpeechSnapshot = { status: "idle" };
const listeners = new Set<() => void>();

function publish(next: SpeechSnapshot): void {
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function speechSnapshot(): SpeechSnapshot {
  return snapshot;
}

export function useSpeech(): SpeechSnapshot {
  return useSyncExternalStore(subscribe, speechSnapshot, speechSnapshot);
}

const bargeListeners = new Set<(event: BargeInEvent) => void>();

/** Subscribe to native hands-free events (barge-in, live partials, final utterance, cancel/error). */
export function onBargeIn(listener: (event: BargeInEvent) => void): () => void {
  bargeListeners.add(listener);
  ensureNativeBridge();
  return () => bargeListeners.delete(listener);
}

function emitBarge(event: BargeInEvent): void {
  for (const listener of [...bargeListeners]) {
    try {
      listener(event);
    } catch {
      /* one listener must not break the speech stream */
    }
  }
}

let nativeBound = false;
let nativeActiveId: string | undefined;
let nativePlaying = false;
let nativeCapture = false;
let nativeSeq = 0;

function ensureNativeBridge(): void {
  if (nativeBound) return;
  const speech = desktopBridge()?.speech;
  if (!speech?.onEvent) return;
  nativeBound = true;
  speech.onEvent((event) => {
    if (!event || typeof event !== "object") return;
    if (event.type === "barge_in") {
      if (!nativeActiveId) nativeActiveId = event.id;
      if (event.id === nativeActiveId) {
        nativeCapture = true;
        nativePlaying = false;
      }
      emitBarge(event);
      return;
    }
    if (event.type === "partial") {
      emitBarge(event);
      return;
    }
    if (event.type === "capture_partial" || event.type === "capture_final" || event.type === "capture_error") {
      emitBarge(event);
      return;
    }
    if (
      event.type === "listening" ||
      event.type === "hearing" ||
      event.type === "call_permission" ||
      event.type === "call_error" ||
      event.type === "call_stopped"
    ) {
      emitBarge(event);
      return;
    }
    if (event.type === "final" || event.type === "cancelled" || event.type === "error") {
      if (event.id === nativeActiveId) {
        nativeCapture = false;
        nativePlaying = false;
        nativeActiveId = undefined;
      }
      emitBarge(event);
    }
  });
}

function stopNative(): void {
  if (!nativePlaying && !nativeCapture && nativeActiveId === undefined) return;
  nativePlaying = false;
  nativeCapture = false;
  nativeActiveId = undefined;
  try {
    void desktopBridge()?.speech?.stop?.();
  } catch {
    /* no native helper */
  }
}

let generation = 0;
let requestAbort: AbortController | undefined;
let activeAudio: HTMLAudioElement | undefined;
let activeUrl: string | undefined;
let finishAudio: (() => void) | undefined;
let finishSystem: (() => void) | undefined;

function cleanupAudio(): void {
  if (activeAudio) {
    const audio = activeAudio;
    activeAudio = undefined;
    try {
      audio.pause();
      audio.removeAttribute("src");
      audio.load?.();
    } catch {
      /* a stopped element is already quiet */
    }
  }
  if (activeUrl) {
    const url = activeUrl;
    activeUrl = undefined;
    try {
      URL.revokeObjectURL(url);
    } catch {
      /* not a blob URL in this environment */
    }
  }
  if (finishAudio) {
    const finish = finishAudio;
    finishAudio = undefined;
    finish();
  }
}

function cancelSystemSpeech(): void {
  if (finishSystem) {
    const finish = finishSystem;
    finishSystem = undefined;
    finish();
  }
  try {
    window.speechSynthesis?.cancel();
  } catch {
    /* no speech synthesizer here */
  }
}

/** Whether this client has the native call loop (macOS shell with the speech helper). */
export function canVoiceCall(): boolean {
  return typeof desktopBridge()?.speech?.callStart === "function";
}

/** Whether the shell supplies native capture for voice notes / transcript / both (Android audio bridge). */
export function canNativeCapture(): boolean {
  return typeof desktopBridge()?.speech?.captureStart === "function";
}

export async function startNativeCapture(
  mode: "voice" | "transcript" | "both",
  lang?: string,
): Promise<{ ok: boolean; error?: string }> {
  const speech = desktopBridge()?.speech;
  if (typeof speech?.captureStart !== "function") {
    return { ok: false, error: "native audio capture is unavailable" };
  }
  ensureNativeBridge();
  try {
    return await speech.captureStart({ mode, lang });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "audio capture failed" };
  }
}

export async function stopNativeCapture(): Promise<void> {
  try {
    await desktopBridge()?.speech?.captureStop?.();
  } catch {
    /* native capture is already gone */
  }
}

export function cancelNativeCapture(): void {
  try {
    desktopBridge()?.speech?.captureCancel?.();
  } catch {
    /* native capture is already gone */
  }
}

/** Start the native hands-free call loop: listen, send turns, read replies, barge in. */
export async function startVoiceCall(lang?: string): Promise<{ ok: boolean; error?: string }> {
  const speech = desktopBridge()?.speech;
  if (typeof speech?.callStart !== "function") {
    return { ok: false, error: "voice call is available in the Mac app" };
  }
  ensureNativeBridge();
  const locale = lang || (typeof navigator !== "undefined" && navigator.language) || "en-US";
  try {
    return await speech.callStart({ lang: locale });
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "voice call failed" };
  }
}

/** Resume idle listening in call mode (after a non-native reply or a cancelled capture). */
export async function listenVoiceCall(): Promise<void> {
  try {
    await desktopBridge()?.speech?.callListen?.();
  } catch {
    /* no native call */
  }
}

/** End native call mode: stop listening and any reply that is playing. */
export async function stopVoiceCall(): Promise<void> {
  stopNative();
  try {
    await desktopBridge()?.speech?.callStop?.();
  } catch {
    /* no native call */
  }
}

/** Stop whatever is reading; the next read starts fresh. Safe to call when silent. */
export function stopSpeech(): void {
  generation += 1;
  requestAbort?.abort();
  requestAbort = undefined;
  cleanupAudio();
  cancelSystemSpeech();
  stopNative();
  if (snapshot.status !== "idle" || snapshot.itemId !== undefined || snapshot.error !== undefined) {
    publish({ status: "idle" });
  }
}

export function resetSpeechForTests(): void {
  stopSpeech();
  bargeListeners.clear();
  nativeBound = false;
  nativeActiveId = undefined;
  nativePlaying = false;
  nativeCapture = false;
  catalogCache = undefined;
  catalogPromise = undefined;
  publish({ status: "idle" });
}

// ---- provider catalog -------------------------------------------------------------------------

let catalogCache: SpeechCatalog | undefined;
let catalogPromise: Promise<SpeechCatalog> | undefined;

function cleanCatalog(input: unknown): SpeechCatalog {
  const body = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const raw = Array.isArray(body.voices) ? body.voices : [];
  const voices: SpeechVoice[] = [];
  for (const entry of raw.slice(0, 500)) {
    if (!entry || typeof entry !== "object") continue;
    const voice = entry as Record<string, unknown>;
    if (typeof voice.id !== "string" || !voice.id) continue;
    voices.push({
      id: voice.id,
      name: typeof voice.name === "string" && voice.name ? voice.name : voice.id,
      ...(typeof voice.language === "string" && voice.language ? { language: voice.language } : {}),
      ...(typeof voice.accent === "string" && voice.accent ? { accent: voice.accent } : {}),
      ...(typeof voice.gender === "string" && voice.gender ? { gender: voice.gender } : {}),
      ...(typeof voice.description === "string" && voice.description
        ? { description: voice.description }
        : {}),
      ...(typeof voice.category === "string" && voice.category ? { category: voice.category } : {}),
    });
  }
  return {
    enabled: body.enabled === true && voices.length > 0,
    ...(typeof body.modelId === "string" && body.modelId ? { modelId: body.modelId } : {}),
    ...(typeof body.defaultVoiceId === "string" && body.defaultVoiceId
      ? { defaultVoiceId: body.defaultVoiceId }
      : {}),
    ...(typeof body.callVoiceId === "string" && body.callVoiceId
      ? { callVoiceId: body.callVoiceId }
      : {}),
    voices,
  };
}

/** The bridge's read-aloud capability and voices; a bridge without the route reads as disabled. */
export function loadSpeechCatalog(): Promise<SpeechCatalog> {
  if (catalogCache) return Promise.resolve(catalogCache);
  if (catalogPromise) return catalogPromise;
  catalogPromise = (async () => {
    if (typeof fetch !== "function") return EMPTY_CATALOG;
    try {
      const response = await fetch("/api/speech/voices", {
        headers: { accept: "application/json" },
        signal: AbortSignal.timeout(15_000),
      });
      if (!response.ok) return EMPTY_CATALOG;
      const body = (await response.json()) as unknown;
      const catalog = cleanCatalog(body);
      catalogCache = catalog;
      return catalog;
    } catch {
      return EMPTY_CATALOG;
    }
  })().finally(() => {
    catalogPromise = undefined;
  });
  return catalogPromise;
}

export function useSpeechCatalog(): { catalog?: SpeechCatalog; loading: boolean } {
  const [catalog, setCatalog] = useState<SpeechCatalog | undefined>(() => catalogCache);
  useEffect(() => {
    let live = true;
    if (catalogCache) {
      setCatalog(catalogCache);
      return () => {
        live = false;
      };
    }
    void loadSpeechCatalog().then((next) => {
      if (live) setCatalog(next);
    });
    return () => {
      live = false;
    };
  }, []);
  return { catalog, loading: catalog === undefined };
}

// ---- Markdown → speakable text ----------------------------------------------------------------

/**
 * The reply as a voice should read it: Markdown syntax, code fences, links/URLs and table rules are
 * dropped; link labels and inline code stay. Bracketed audio tags such as `[excited]` or `[whispers]`
 * are kept verbatim because ElevenLabs v3 interprets them. Pure, so the bridge and tests agree.
 */
export function speakableText(input: string): string {
  let text = String(input ?? "").replace(/\r\n?/g, "\n");
  // fenced code is not read aloud; say a code block was there so the reply does not silently skip it
  text = text.replace(/```[^\n]*\n[\s\S]*?```/g, "\n code block. \n");
  // images and links keep their human labels, never their destinations
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");
  // autolinks and bare URLs are noise to a voice
  text = text.replace(/<https?:\/\/[^>\s]+>/gi, " link ");
  text = text.replace(/https?:\/\/[^\s)]+/gi, " link ");
  // HTML tags (the renderer allows only a safe subset, but raw text may carry them)
  text = text.replace(/<\/?[A-Za-z][^>\n]*>/g, " ");
  text = text.replace(/<!--[\s\S]*?-->/g, " ");
  const lines: string[] = [];
  for (const raw of text.split("\n")) {
    let line = raw;
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) continue; // horizontal rule
    if (/^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(line)) continue; // table separator
    if (/^\s*\[[^\]]+\]:\s*\S+/.test(line)) continue; // reference link definition
    line = line
      .replace(/^\s{0,3}#{1,6}\s+/, "")
      .replace(/^\s*(?:>\s?)+/, "")
      .replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?/, "")
      .replace(/^\s*\d+[.)]\s+/, "");
    line = line.replace(/^\s*\|/, "").replace(/\|\s*$/, "").replace(/\s*\|\s*/g, ", ");
    line = line.replace(/`([^`\n]+)`/g, "$1");
    line = line
      .replace(/\*\*([^*\n]+)\*\*/g, "$1")
      .replace(/__([^_\n]+)__/g, "$1")
      .replace(/~~([^~\n]+)~~/g, "$1")
      .replace(/\*([^*\n]+)\*/g, "$1")
      .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, "$1$2");
    line = line.replace(/\\([\\`*_{}\[\]()#+\-.!|>])/g, "$1");
    lines.push(line.trim());
  }
  return lines
    .join("\n")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** System voices do not understand ElevenLabs' bracketed audio tags; drop them for the fallback. */
function withoutAudioTags(text: string): string {
  return text.replace(/\[[a-z][a-z _-]{1,30}\]/gi, " ").replace(/\s+/g, " ").trim();
}

/** Split a long spoken reply at sentence/paragraph boundaries so every request stays under the cap. */
export function chunkSpeechText(text: string, max = SPEECH_CHUNK_CHARS): string[] {
  const clean = String(text ?? "").trim();
  if (!clean) return [];
  if (clean.length <= max) return [clean];
  const units = clean.match(/[^.!?\n]+(?:[.!?]+["')\]]*|\n+|$)/g) ?? [clean];
  const chunks: string[] = [];
  let current = "";
  const flush = () => {
    if (current.trim()) chunks.push(current.trim());
    current = "";
  };
  for (const unit of units) {
    if (!unit) continue;
    if (unit.length > max) {
      flush();
      let rest = unit.trim();
      while (rest.length > max) {
        let cut = rest.lastIndexOf(" ", max);
        if (cut < Math.floor(max * 0.5)) cut = max;
        chunks.push(rest.slice(0, cut).trim());
        rest = rest.slice(cut).trimStart();
      }
      current = rest;
      continue;
    }
    if (current.length + unit.length > max) flush();
    current += unit;
  }
  flush();
  return chunks;
}

// ---- playback ---------------------------------------------------------------------------------

function blobToBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === "function") {
    return blob.arrayBuffer().then((buffer) => new Uint8Array(buffer));
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error("could not read the audio"));
    reader.readAsArrayBuffer(blob);
  });
}

async function ttsAudio(text: string, voiceId: string | undefined, token: number, modelId?: string): Promise<Blob> {
  const controller = new AbortController();
  requestAbort = controller;
  try {
    const response = await fetch("/api/speech/tts", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "audio/mpeg" },
      body: JSON.stringify({ text, ...(voiceId ? { voiceId } : {}), ...(modelId ? { modelId } : {}) }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`read aloud refused (${response.status})`);
    const blob = await response.blob();
    if (!blob.size) throw new Error("read aloud returned no audio");
    if (token !== generation) throw new Error("read aloud was stopped");
    return blob;
  } finally {
    if (requestAbort === controller) requestAbort = undefined;
  }
}

function playBlob(blob: Blob): Promise<void> {
  if (typeof Audio === "undefined") return Promise.reject(new Error("audio playback is unavailable"));
  const url = URL.createObjectURL(blob);
  const audio = new Audio(url);
  activeAudio = audio;
  activeUrl = url;
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      audio.onended = null;
      audio.onerror = null;
      if (activeAudio === audio) activeAudio = undefined;
      if (activeUrl === url) activeUrl = undefined;
      finishAudio = undefined;
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* already revoked */
      }
      if (error) reject(error);
      else resolve();
    };
    finishAudio = () => finish();
    audio.onended = () => finish();
    audio.onerror = () => finish(new Error("the audio could not be played"));
    try {
      const started = audio.play();
      if (started && typeof started.then === "function") {
        started.catch((error: unknown) =>
          finish(error instanceof Error ? error : new Error("the audio could not be played")),
        );
      }
    } catch (error) {
      finish(error instanceof Error ? error : new Error("the audio could not be played"));
    }
  });
}

function systemVoiceFor(synth: SpeechSynthesis, lang: string): SpeechSynthesisVoice | undefined {
  const voices = typeof synth.getVoices === "function" ? synth.getVoices() : [];
  const wanted = lang.toLowerCase();
  const prefix = wanted.slice(0, 2);
  return (
    voices.find((voice) => voice.default && voice.lang.toLowerCase().startsWith(prefix)) ??
    voices.find((voice) => voice.localService && voice.lang.toLowerCase().startsWith(prefix)) ??
    voices.find((voice) => voice.lang.toLowerCase().startsWith(prefix)) ??
    voices.find((voice) => voice.default)
  );
}

function speakTextSystem(text: string, lang: string, token: number): Promise<void> {
  if (
    typeof window === "undefined" ||
    typeof window.speechSynthesis === "undefined" ||
    typeof SpeechSynthesisUtterance === "undefined"
  ) {
    return Promise.reject(new Error("read aloud is unavailable"));
  }
  const synth = window.speechSynthesis;
  try {
    synth.cancel();
  } catch {
    /* nothing to cancel */
  }
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      utterance.onend = null;
      utterance.onerror = null;
      finishSystem = undefined;
      if (error) reject(error);
      else resolve();
    };
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang;
    const voice = systemVoiceFor(synth, lang);
    if (voice) utterance.voice = voice;
    finishSystem = () => finish();
    utterance.onend = () => finish();
    utterance.onerror = (event) => {
      if (token !== generation || event?.error === "interrupted" || event?.error === "canceled") {
        finish();
        return;
      }
      finish(new Error("speech synthesis failed"));
    };
    try {
      synth.speak(utterance);
    } catch (error) {
      finish(error instanceof Error ? error : new Error("speech synthesis failed"));
    }
  });
}

/**
 * Read one transcript line aloud. Calling it for the line already reading stops it. `voiceId` is an
 * agent's own provider id, a person's stored preference, "system" for device voices, or omitted to
 * use the person's stored preference; `modelId` is an optional model override (an agent's voice file).
 */
/** Stream one call-purpose reply from the bridge into the native helper as PCM chunks. */
async function streamNativeClip(
  text: string,
  voiceId: string | undefined,
  token: number,
  lang: string,
  nativeSpeech: NonNullable<ReturnType<typeof desktopBridge>>["speech"] & object,
  modelId?: string,
): Promise<{ ok: boolean; reason?: string; error?: string; started?: boolean }> {
  const controller = new AbortController();
  requestAbort = controller;
  let startedId: string | undefined;
  try {
    const response = await fetch("/api/speech/tts", {
      method: "POST",
      headers: { "content-type": "application/json", accept: "audio/pcm" },
      body: JSON.stringify({
        text,
        ...(voiceId ? { voiceId } : {}),
        ...(modelId ? { modelId } : {}),
        purpose: "call",
      }),
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`read aloud refused (${response.status})`);
    const contentType = response.headers?.get?.("content-type") || "";
    if (!contentType.startsWith("audio/pcm")) throw new Error("streaming speech was not PCM");
    const sampleRate = Number(response.headers?.get?.("x-audio-sample-rate")) || 24000;
    const channels = Number(response.headers?.get?.("x-audio-channels")) || 1;
    if (channels !== 1) throw new Error("streaming speech must be mono");
    if (!response.body?.getReader) throw new Error("streaming speech had no body");
    const id = `clip-${++nativeSeq}-${token}`;
    nativeActiveId = id;
    nativePlaying = true;
    nativeCapture = false;
    const started = await nativeSpeech.playStreamStart!({ id, sampleRate, channels, lang });
    if (!started?.ok) throw new Error(started?.error || "native streaming playback failed");
    startedId = id;
    if (token !== generation) {
      await nativeSpeech.stop?.();
      return { ok: false, reason: "stopped" };
    }
    const reader = response.body.getReader();
    let carry: Uint8Array | undefined;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (token !== generation) {
        await reader.cancel().catch(() => undefined);
        await nativeSpeech.stop?.();
        return { ok: false, reason: "stopped" };
      }
      if (!value || !value.length) continue;
      let bytes = value instanceof Uint8Array ? value : new Uint8Array(value);
      if (carry?.length) {
        const merged = new Uint8Array(carry.length + bytes.length);
        merged.set(carry);
        merged.set(bytes, carry.length);
        bytes = merged;
        carry = undefined;
      }
      const even = bytes.length & ~1;
      if (even < bytes.length) carry = bytes.slice(even);
      if (even === 0) continue;
      // Keep each IPC/socket write small; helper buffers play back-to-back without gaps.
      for (let offset = 0; offset < even; offset += 8192) {
        const part = bytes.slice(offset, Math.min(offset + 8192, even));
        const sent = await nativeSpeech.playStreamChunk!({ id, audio: part });
        if (!sent?.ok) {
          await reader.cancel().catch(() => undefined);
          nativePlaying = false;
          return { ok: false, reason: sent?.reason || "barge_in", error: sent?.error, started: true };
        }
      }
    }
    const result = await nativeSpeech.playStreamEnd!({ id });
    startedId = undefined;
    if (token !== generation) return { ok: false, reason: "stopped" };
    if (result.ok && result.reason === "finished") {
      nativePlaying = false;
      nativeCapture = false;
      nativeActiveId = undefined;
      return { ok: true };
    }
    if (result.reason === "barge_in") {
      nativePlaying = false;
      nativeCapture = true;
      return { ok: false, reason: "barge_in" };
    }
    nativePlaying = false;
    nativeCapture = false;
    nativeActiveId = undefined;
    return { ok: false, reason: result.reason || "error", error: result.error, started: true };
  } catch (error) {
    if (startedId) {
      try { await nativeSpeech.stop?.(); } catch { /* helper already gone */ }
    }
    nativePlaying = false;
    nativeCapture = false;
    nativeActiveId = undefined;
    if ((error as { name?: string })?.name === "AbortError" || token !== generation) {
      return { ok: false, reason: "stopped" };
    }
    if (startedId) {
      return {
        ok: false,
        reason: "error",
        error: error instanceof Error ? error.message : "streaming playback failed",
        started: true,
      };
    }
    throw error;
  } finally {
    if (requestAbort === controller) requestAbort = undefined;
  }
}

export async function speakItem(
  itemId: string,
  markdown: string,
  options: { userId?: string; voiceId?: string; modelId?: string; lang?: string; purpose?: "call" } = {},
): Promise<void> {
  if (snapshot.status !== "idle" && snapshot.itemId === itemId) {
    stopSpeech();
    return;
  }
  stopSpeech();
  ensureNativeBridge();
  const spoken = speakableText(markdown);
  if (!spoken) return;
  const token = generation;
  const lang =
    options.lang ||
    readSpeechLanguage(options.userId) ||
    (typeof navigator !== "undefined" && navigator.language) ||
    "en-US";
  const requestedVoice =
    typeof options.voiceId === "string" && options.voiceId !== "system" && /^[A-Za-z0-9_-]{1,80}$/.test(options.voiceId.trim())
      ? options.voiceId.trim()
      : undefined;
  const modelId =
    typeof options.modelId === "string" && /^[A-Za-z0-9._-]{1,60}$/.test(options.modelId.trim())
      ? options.modelId.trim()
      : undefined;
  const call = options.purpose === "call";
  // A call's voice belongs to the agent or the bridge-wide call voice, not the person's read-aloud
  // preference. Only an explicitly requested voice (the agent's own file) overrides the call voice.
  const preference = requestedVoice ?? (call ? undefined : readSpeechVoiceId(options.userId));
  const chunks = chunkSpeechText(spoken);

  let provider: SpeechProvider = "system";
  let voiceId: string | undefined;
  let bridgeVoiceId: string | undefined;
  if (preference !== "system") {
    const catalog = await loadSpeechCatalog();
    if (token !== generation) return;
    if (catalog.enabled) {
      provider = "elevenlabs";
      // An agent's own voice is trusted as configured (the bridge enforces the allowlist); a person's
      // stored preference still falls back when that voice is no longer in the account's list.
      const resolvedVoice =
        requestedVoice ??
        (preference && catalog.voices.some((voice) => voice.id === preference) ? preference : undefined) ??
        catalog.defaultVoiceId ??
        catalog.voices[0]?.id;
      // The bridge picks its call voice when no explicit voice is sent; only an agent's own voice
      // (or another explicit request) overrides ELEVENLABS_CALL_VOICE_ID.
      bridgeVoiceId = call ? requestedVoice : resolvedVoice;
      voiceId = call ? (requestedVoice ?? catalog.callVoiceId ?? resolvedVoice) : resolvedVoice;
      if (!voiceId) provider = "system";
    }
  }

  publish({
    status: provider === "elevenlabs" ? "loading" : "speaking",
    itemId,
    provider,
    ...(voiceId ? { voiceId } : {}),
  });

  if (provider === "elevenlabs" && voiceId) {
    try {
      const nativeSpeech = desktopBridge()?.speech;
      // Voice-call replies stream PCM straight into the native helper while the bridge synthesizes.
      if (
        options.purpose === "call" &&
        typeof nativeSpeech?.playStreamStart === "function" &&
        typeof nativeSpeech?.playStreamChunk === "function" &&
        typeof nativeSpeech?.playStreamEnd === "function"
      ) {
        publish({ status: "speaking", itemId, provider: "elevenlabs", voiceId });
        for (const chunk of chunks) {
          if (token !== generation) return;
          const result = await streamNativeClip(chunk, bridgeVoiceId, token, lang, nativeSpeech, modelId);
          if (token !== generation) return;
          if (!result.ok) {
            if (result.reason === "barge_in") {
              nativePlaying = false;
              nativeCapture = true;
              publish({ status: "idle" });
              return;
            }
            if (result.reason === "stopped") {
              nativePlaying = false;
              if (!nativeCapture) nativeActiveId = undefined;
              publish({ status: "idle" });
              return;
            }
            // A failure after streaming started must not replay the reply through the robotic
            // system voice; surface the error instead.
            if (result.started) {
              publish({
                status: "idle",
                itemId,
                provider: "elevenlabs",
                voiceId,
                error: result.error || "read aloud failed",
              });
              return;
            }
            throw new Error(result.error || "read aloud failed");
          }
        }
        if (token === generation) publish({ status: "idle" });
        return;
      }
      let nativeAvailable = typeof nativeSpeech?.play === "function";
      for (const chunk of chunks) {
        if (token !== generation) return;
        const blob = await ttsAudio(chunk, bridgeVoiceId, token, modelId);
        if (token !== generation) return;
        publish({ status: "speaking", itemId, provider: "elevenlabs", voiceId });
        let heardNatively = false;
        if (nativeAvailable && nativeSpeech?.play) {
          const nativeId = `clip-${++nativeSeq}-${token}`;
          nativeActiveId = nativeId;
          nativePlaying = true;
          nativeCapture = false;
          const bytes = await blobToBytes(blob);
          const result = await nativeSpeech.play({
            id: nativeId,
            audio: bytes,
            mime: blob.type || "audio/mpeg",
            lang,
          });
          if (token !== generation) return;
          if (result.reason === "barge_in") {
            nativePlaying = false;
            nativeCapture = true;
            publish({ status: "idle" });
            return;
          }
          if (result.reason === "stopped") {
            nativePlaying = false;
            nativeCapture = false;
            nativeActiveId = undefined;
            publish({ status: "idle" });
            return;
          }
          if (result.ok) {
            nativePlaying = false;
            nativeCapture = false;
            nativeActiveId = undefined;
            heardNatively = true;
          } else {
            nativePlaying = false;
            nativeCapture = false;
            nativeActiveId = undefined;
            if (result.reason === "unavailable") nativeAvailable = false;
          }
        }
        if (!heardNatively) {
          await playBlob(blob);
          if (token !== generation) return;
        }
      }
      if (token === generation) publish({ status: "idle" });
      return;
    } catch (error) {
      if (token !== generation) return;
      cleanupAudio();
      // a provider failure falls back to the device's own voices rather than leaving the button dead
      try {
        cancelSystemSpeech();
      } catch {
        /* ignore */
      }
    }
  }

  try {
    const systemText = withoutAudioTags(spoken);
    if (!systemText) {
      publish({ status: "idle", itemId, error: "read aloud has no words to speak" });
      return;
    }
    for (const chunk of chunkSpeechText(systemText)) {
      if (token !== generation) return;
      publish({ status: "speaking", itemId, provider: "system" });
      await speakTextSystem(chunk, lang, token);
      if (token !== generation) return;
    }
    if (token === generation) publish({ status: "idle" });
  } catch (error) {
    if (token !== generation) return;
    publish({
      status: "idle",
      itemId,
      error: error instanceof Error ? error.message : "read aloud failed",
    });
  }
}
