// The macOS shell's optional surface. In a browser this is undefined and every call is a no-op;
// in Electron the preload exposes the same page to the window's tray, dock badge and notifications.

/**
 * What the rail knows that the shell can show: unread messages first, then decisions waiting and work
 * in flight. `unread` is the message count; `unreadFresh` says anything is unread, including activity
 * with no new message (the rail's unread bullet), which the shell shows as a bullet.
 */
export type DesktopBadge = { working: number; attention: number; unread: number; unreadFresh?: boolean };
export type DesktopNotice = { title: string; body: string };

export interface DesktopKv {
  get(key: string): string | null;
  set(key: string, value: string): boolean;
  delete(key: string): boolean;
  keys(prefix?: string): string[];
}

export interface DesktopMedia {
  cached(key: string): string | null;
  cache(key: string, url: string, mime?: string | null): Promise<string | null>;
}

export interface DesktopSaveRequest {
  url?: string;
  text?: string;
  filename?: string;
  mime?: string;
}

export interface DesktopTransferResult {
  ok: boolean;
  canceled?: boolean;
  path?: string;
  error?: string;
}

export interface DesktopShareRequest extends DesktopSaveRequest {
  link?: string;
  title?: string;
}

export interface DesktopSpeechRequest {
  /** a 16-bit PCM mono 16 kHz WAV recording */
  audio: Uint8Array;
  /** BCP-47 locale, e.g. en-US */
  lang?: string;
}

export interface DesktopSpeechResult {
  ok: boolean;
  text?: string;
  onDevice?: boolean;
  locale?: string;
  error?: string;
  code?: string;
}

export type DesktopSpeechPlayResult = {
  ok: boolean;
  reason: "finished" | "barge_in" | "stopped" | "error" | "unavailable";
  error?: string;
};

export type DesktopSpeechEvent =
  | { type: "barge_in"; id: string }
  | { type: "partial"; id: string; text: string }
  | {
      type: "final";
      id: string;
      text: string;
      durationMs?: number;
      mime?: string;
      audio?: Uint8Array;
    }
  | { type: "cancelled"; id: string }
  | { type: "error"; id: string; error: string }
  | { type: "listening"; id: string }
  | { type: "hearing"; id: string }
  | { type: "call_error"; error: string }
  | { type: "call_permission" }
  | { type: "call_stopped" }
  | { type: "capture_partial"; text: string }
  | {
      type: "capture_final";
      text: string;
      audio?: Uint8Array;
      mime?: string;
      durationMs?: number;
    }
  | { type: "capture_error"; error: string };

export interface DesktopSpeech {
  transcribe(request: DesktopSpeechRequest): Promise<DesktopSpeechResult>;
  /** Play a synthesized clip through the native voice-processing engine; resolves on finish,
   *  barge-in, stop or error. Barge-in keeps listening and emits partial/final events via onEvent. */
  play?(request: {
    id: string;
    audio: Uint8Array;
    mime?: string;
    lang?: string;
  }): Promise<DesktopSpeechPlayResult>;
  /** Start a streamed PCM clip played by the native helper while network chunks arrive. */
  playStreamStart?(request: {
    id: string;
    sampleRate: number;
    channels?: number;
    lang?: string;
  }): Promise<{ ok: boolean; error?: string; reason?: string }>;
  playStreamChunk?(request: { id: string; audio: Uint8Array }): Promise<{ ok: boolean; reason?: string; error?: string }>;
  playStreamEnd?(request: { id: string }): Promise<DesktopSpeechPlayResult>;
  /** Stop native playback and any barge-in capture. */
  stop?(): Promise<void>;
  /** Enter/leave hands-free voice-call mode (continuous listening + barge-in). */
  callStart?(request: { lang?: string }): Promise<{ ok: boolean; error?: string }>;
  callStop?(): Promise<{ ok: boolean }>;
  callListen?(): Promise<{ ok: boolean }>;
  /** Native voice-mode capture (voice note / transcript / both) without WebView MediaRecorder or Web Speech. */
  captureStart?(request: {
    mode: "voice" | "transcript" | "both";
    lang?: string;
  }): Promise<{ ok: boolean; error?: string }>;
  captureStop?(): Promise<{ ok: boolean; error?: string }>;
  captureCancel?(): void;
  /** Subscribe to barge-in events; at most one listener is used by the speech controller. */
  onEvent?(listener: (event: DesktopSpeechEvent) => void): void;
}

export interface DesktopBridge {
  platform?: string;
  setBadge?: (badge: DesktopBadge) => void;
  notify?: (notice: DesktopNotice) => void;
  retry?: () => void;
  openExternal?: (url: string) => void;
  /** open a same-origin Aviary route in a new shell window */
  openWindow?: (url: string) => void;
  /** Electron-owned SQLite cache; absent in the browser/PWA (localStorage is used there). */
  kv?: DesktopKv;
  /** Electron-owned filesystem blob cache served through the aviary-blob:// protocol. */
  media?: DesktopMedia;
  /** Native save dialog in the macOS shell; absent in the browser/PWA. */
  saveFile?: (request: DesktopSaveRequest) => Promise<DesktopTransferResult>;
  /** Native file drag-out: writes a temp copy and starts the OS drag to Finder/Explorer. */
  startDrag?: (request: DesktopSaveRequest) => Promise<DesktopTransferResult>;
  /** Native macOS share sheet; present only on macOS. */
  share?: (request: DesktopShareRequest) => Promise<DesktopTransferResult>;
  /** Native macOS dictation through SFSpeechRecognizer; present when the helper is bundled. */
  speech?: DesktopSpeech;
}

declare global {
  interface Window {
    aviaryDesktop?: DesktopBridge;
  }
}

export function desktopBridge(): DesktopBridge | undefined {
  return typeof window === "undefined" ? undefined : window.aviaryDesktop;
}
