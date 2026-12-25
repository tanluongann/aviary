// Types for the macOS shell's long-lived speech helper session.

export interface VoiceOwner {
  isDestroyed(): boolean;
  send(channel: string, payload: unknown): void;
}

export type VoicePlayResult = {
  ok: boolean;
  reason: "finished" | "barge_in" | "stopped" | "error" | "unavailable";
  error?: string;
};

export interface VoiceSessionOptions {
  helper: string;
  tempRoot: string;
  socketDir?: string;
  openCommand?: string;
  spawnImpl?: (...args: any[]) => any;
}

export class NativeVoiceSession {
  socketPath: string;
  constructor(options: VoiceSessionOptions);
  ensure(): Promise<void>;
  play(request: {
    owner?: VoiceOwner;
    id?: string;
    audio?: unknown;
    mime?: string;
    lang?: string;
  }): Promise<VoicePlayResult>;
  stop(): Promise<void>;
  shutdown(): void;
}
