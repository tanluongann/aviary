export const MAX_SPEECH_CHARS: number;

export class SpeechError extends Error {
  status: number;
  code: string;
  constructor(message: string, status?: number, code?: string);
}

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
  outputFormat?: string;
  callModelId?: string;
  callOutputFormat?: string;
  callVoiceId?: string;
  allowedVoices?: string[];
  voices: SpeechVoice[];
}

export interface SpeechAudio {
  stream: ReadableStream<Uint8Array>;
  contentType: string;
  voiceId: string;
  modelId: string;
  outputFormat?: string;
  chars: number;
  sampleRate?: number;
  channels?: number;
  encoding?: string;
}

export function cleanSpeechText(input: unknown): string;

export interface SpeechFetchResponse {
  ok: boolean;
  status: number;
  json?: () => Promise<unknown>;
  text?: () => Promise<string>;
  body?: unknown;
}

export type SpeechFetch = (
  input: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<SpeechFetchResponse>;

export function createSpeech(options?: {
  env?: Record<string, string | undefined>;
  fetchImpl?: SpeechFetch;
  now?: () => number;
  logger?: { warn?: (message: string) => void };
}): {
  enabled: boolean;
  describe(): SpeechCatalog;
  listVoices(options?: { refresh?: boolean }): Promise<SpeechCatalog>;
  synthesize(request: {
    text?: unknown;
    voiceId?: unknown;
    modelId?: unknown;
    purpose?: "call";
    signal?: AbortSignal;
  }): Promise<SpeechAudio>;
};
