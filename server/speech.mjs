// ElevenLabs text-to-speech provider for the bridge. The key and model live in deployment
// configuration, never in a client: the renderer asks this bridge for the account's voices and for
// one reply's audio, and falls back to the device's own voices when the provider is off or failing.
//
// Only the message text being read is sent upstream; the bridge stores no audio and logs only
// provider status, never the text. `ELEVENLABS_API_KEY` or `ELEVENLABS_API_KEY_FILE` enables it;
// `ELEVENLABS_MODEL_ID` defaults to eleven_v3 (which understands inline bracketed audio tags).

import { readFileSync } from "node:fs";

const DEFAULT_BASE_URL = "https://api.elevenlabs.io";
const DEFAULT_MODEL_ID = "eleven_v3";
const DEFAULT_CALL_MODEL_ID = "eleven_turbo_v2_5";
// River — relaxed, neutral, informative; used only until the account's own list/default is read.
const FALLBACK_VOICE_ID = "SAz9YHcvj6GT2YYXdXww";
const DEFAULT_OUTPUT_FORMAT = "mp3_44100_128";
const DEFAULT_CALL_OUTPUT_FORMAT = "pcm_24000";
export const MAX_SPEECH_CHARS = 3000;
const VOICE_CACHE_MS = 10 * 60 * 1000;
const VOICE_ID_RE = /^[A-Za-z0-9_-]{1,80}$/;
const MODEL_ID_RE = /^[A-Za-z0-9._-]{1,60}$/;
const FORMAT_RE = /^[a-z0-9_]{1,40}$/;

export class SpeechError extends Error {
  constructor(message, status = 502, code = "provider-failed") {
    super(message);
    this.name = "SpeechError";
    this.status = status;
    this.code = code;
  }
}

function readSecret(env) {
  if (typeof env.ELEVENLABS_API_KEY === "string" && env.ELEVENLABS_API_KEY.trim()) {
    return env.ELEVENLABS_API_KEY.trim();
  }
  const file = typeof env.ELEVENLABS_API_KEY_FILE === "string" ? env.ELEVENLABS_API_KEY_FILE.trim() : "";
  if (!file) return "";
  try {
    return readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

function parseAllowedVoices(raw) {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const ids = raw
    .split(",")
    .map((part) => part.trim())
    .filter((id) => VOICE_ID_RE.test(id));
  return ids.length ? new Set(ids) : undefined;
}

function contentTypeFor(outputFormat) {
  if (outputFormat.startsWith("mp3")) return "audio/mpeg";
  if (outputFormat.startsWith("opus")) return "audio/ogg";
  if (outputFormat.startsWith("pcm")) return "audio/pcm";
  return "application/octet-stream";
}

function pcmSampleRate(outputFormat) {
  const match = /^pcm_(\d{4,5})$/.exec(outputFormat);
  return match ? Number(match[1]) : undefined;
}

function mapVoice(voice) {
  if (!voice || typeof voice.voice_id !== "string" || !voice.voice_id) return undefined;
  const labels = voice.labels && typeof voice.labels === "object" ? voice.labels : {};
  const text = (value) => (typeof value === "string" && value.trim() ? value.trim() : undefined);
  return {
    id: voice.voice_id,
    name: text(voice.name) ?? voice.voice_id,
    ...(text(labels.language) ? { language: text(labels.language) } : {}),
    ...(text(labels.accent) ? { accent: text(labels.accent) } : {}),
    ...(text(labels.gender) ? { gender: text(labels.gender) } : {}),
    ...(text(voice.description) ? { description: text(voice.description) } : {}),
    ...(text(voice.category) ? { category: text(voice.category) } : {}),
  };
}

/** Validate and trim the one piece of user content a TTS request carries. */
export function cleanSpeechText(input) {
  if (typeof input !== "string") throw new SpeechError("text is required", 400, "bad-text");
  const text = input.trim();
  if (!text) throw new SpeechError("text is required", 400, "bad-text");
  if (text.length > MAX_SPEECH_CHARS) {
    throw new SpeechError(`speech text can be at most ${MAX_SPEECH_CHARS} characters`, 400, "text-too-long");
  }
  return text;
}

export function createSpeech({ env = process.env, fetchImpl = fetch, now = Date.now, logger = console } = {}) {
  const apiKey = readSecret(env);
  const requestedEnabled = String(env.ELEVENLABS_ENABLED ?? "").trim().toLowerCase();
  const explicitlyOff = ["0", "false", "off", "no"].includes(requestedEnabled);
  const enabled = Boolean(apiKey) && !explicitlyOff;
  const baseUrl = String(env.ELEVENLABS_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const configuredModel = String(env.ELEVENLABS_MODEL_ID ?? "").trim();
  const modelId = MODEL_ID_RE.test(configuredModel) ? configuredModel : DEFAULT_MODEL_ID;
  const configuredCallModel = String(env.ELEVENLABS_CALL_MODEL_ID ?? "").trim();
  const callModelId = MODEL_ID_RE.test(configuredCallModel) ? configuredCallModel : DEFAULT_CALL_MODEL_ID;
  const configuredVoice = String(env.ELEVENLABS_VOICE_ID ?? "").trim();
  const defaultVoiceId = VOICE_ID_RE.test(configuredVoice) ? configuredVoice : FALLBACK_VOICE_ID;
  const configuredCallVoice = String(env.ELEVENLABS_CALL_VOICE_ID ?? "").trim();
  const callVoiceId = VOICE_ID_RE.test(configuredCallVoice) ? configuredCallVoice : "";
  const requestedFormat = String(env.ELEVENLABS_OUTPUT_FORMAT ?? "").trim();
  const outputFormat = FORMAT_RE.test(requestedFormat) ? requestedFormat : DEFAULT_OUTPUT_FORMAT;
  const requestedCallFormat = String(env.ELEVENLABS_CALL_OUTPUT_FORMAT ?? "").trim();
  const callOutputFormat = /^pcm_\d{4,5}$/.test(requestedCallFormat)
    ? requestedCallFormat
    : DEFAULT_CALL_OUTPUT_FORMAT;
  const allowedVoices = parseAllowedVoices(env.ELEVENLABS_ALLOWED_VOICE_IDS);
  let voiceCache = { at: 0, voices: [] };
  let voiceFetch;

  const headers = () => ({ "xi-api-key": apiKey, accept: "application/json" });

  function describe() {
    return {
      enabled,
      ...(enabled
        ? {
            modelId,
            defaultVoiceId,
            outputFormat,
            callModelId,
            callOutputFormat,
            ...(callVoiceId ? { callVoiceId } : {}),
          }
        : {}),
      ...(enabled && allowedVoices ? { allowedVoices: [...allowedVoices] } : {}),
    };
  }

  async function fetchVoices() {
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/v1/voices`, {
        headers: headers(),
        signal: AbortSignal.timeout(10_000),
      });
    } catch (error) {
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new SpeechError("the speech provider did not answer", 504, "voices-timeout");
      }
      throw new SpeechError("the speech provider could not be reached", 502, "voices-unreachable");
    }
    if (!response.ok) {
      logger.warn?.(`aviary: ElevenLabs voice list failed — status ${response.status}`);
      throw new SpeechError("the speech provider refused the voice list", response.status === 429 ? 429 : 502, "voices-refused");
    }
    let body;
    try {
      body = await response.json();
    } catch {
      throw new SpeechError("the speech provider returned an invalid voice list", 502, "voices-invalid");
    }
    const raw = Array.isArray(body?.voices) ? body.voices : [];
    return raw
      .map(mapVoice)
      .filter(Boolean)
      .filter((voice) => !allowedVoices || allowedVoices.has(voice.id));
  }

  async function listVoices({ refresh = false } = {}) {
    if (!enabled) return { ...describe(), voices: [] };
    const fresh = now() - voiceCache.at < VOICE_CACHE_MS && voiceCache.voices.length > 0;
    if (!refresh && fresh) return voicesPayload(voiceCache.voices);
    if (!voiceFetch) {
      voiceFetch = fetchVoices()
        .then((voices) => {
          voiceCache = { at: now(), voices };
          return voices;
        })
        .finally(() => {
          voiceFetch = undefined;
        });
    }
    const voices = await voiceFetch;
    return voicesPayload(voices);
  }

  function voicesPayload(voices) {
    const hasConfigured = voices.some((voice) => voice.id === defaultVoiceId);
    return {
      ...describe(),
      defaultVoiceId: hasConfigured ? defaultVoiceId : voices[0]?.id ?? defaultVoiceId,
      voices,
    };
  }

  async function synthesize({ text, voiceId, modelId: modelOverride, purpose, signal } = {}) {
    if (!enabled) throw new SpeechError("read aloud is not configured", 503, "disabled");
    const clean = cleanSpeechText(text);
    const call = purpose === "call";
    const requestedModel = typeof modelOverride === "string" && modelOverride.trim() ? modelOverride.trim() : "";
    if (requestedModel && !MODEL_ID_RE.test(requestedModel)) throw new SpeechError("unknown model", 400, "bad-model");
    // An agent's own model (configured in its own file) wins over the bridge default for both
    // read-aloud and calls; without one the call/read-aloud defaults stay as deployed.
    const selectedModel = requestedModel || (call ? callModelId : modelId);
    const selectedFormat = call ? callOutputFormat : outputFormat;
    const requestedVoice = typeof voiceId === "string" && voiceId.trim() ? voiceId.trim() : "";
    let voice = "";
    if (requestedVoice) {
      // A caller that names a voice (an agent's own, or a person's choice) gets it, calls included;
      // the bridge-wide call voice is the fallback for callers that express no preference.
      if (!VOICE_ID_RE.test(requestedVoice)) throw new SpeechError("unknown voice", 400, "bad-voice");
      if (allowedVoices && !allowedVoices.has(requestedVoice)) throw new SpeechError("unknown voice", 400, "bad-voice");
      voice = requestedVoice;
    } else if (call && callVoiceId && (!allowedVoices || allowedVoices.has(callVoiceId))) {
      voice = callVoiceId;
    } else if (allowedVoices && !allowedVoices.has(defaultVoiceId)) {
      const listed = await listVoices();
      voice = listed.defaultVoiceId ?? "";
      if (!voice) throw new SpeechError("no voice is available", 400, "bad-voice");
    } else {
      voice = defaultVoiceId;
    }
    const timeout = AbortSignal.timeout(60_000);
    const upstreamSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    try {
      response = await fetchImpl(
        `${baseUrl}/v1/text-to-speech/${encodeURIComponent(voice)}/stream?output_format=${encodeURIComponent(selectedFormat)}`,
        {
          method: "POST",
          headers: {
            "xi-api-key": apiKey,
            "content-type": "application/json",
            accept: contentTypeFor(selectedFormat),
            "accept-encoding": "identity",
          },
          body: JSON.stringify({ text: clean, model_id: selectedModel }),
          signal: upstreamSignal,
        },
      );
    } catch (error) {
      if (error?.name === "AbortError" && signal?.aborted) throw new SpeechError("read aloud was stopped", 499, "aborted");
      if (error?.name === "TimeoutError" || error?.name === "AbortError") {
        throw new SpeechError("the speech provider timed out", 504, "tts-timeout");
      }
      throw new SpeechError("the speech provider could not be reached", 502, "tts-unreachable");
    }
    if (!response.ok) {
      // Drain a bounded amount so the connection can be reused; never echo provider detail to a client.
      await response.text().catch(() => "");
      logger.warn?.(`aviary: ElevenLabs speech failed — status ${response.status}`);
      if (response.status === 429) {
        throw new SpeechError("the speech provider is rate limited — try again in a moment", 429, "tts-rate-limited");
      }
      throw new SpeechError("the speech provider could not synthesize this reply", 502, "tts-refused");
    }
    if (!response.body) throw new SpeechError("the speech provider returned no audio", 502, "tts-empty");
    const sampleRate = pcmSampleRate(selectedFormat);
    return {
      stream: response.body,
      contentType: contentTypeFor(selectedFormat),
      voiceId: voice,
      modelId: selectedModel,
      outputFormat: selectedFormat,
      chars: clean.length,
      ...(sampleRate ? { sampleRate, channels: 1, encoding: "pcm_s16le" } : {}),
    };
  }

  return { enabled, describe, listVoices, synthesize };
}
