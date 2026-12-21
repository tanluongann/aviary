export interface PushPayload {
  title: string;
  body?: string;
  url?: string;
  tag?: string;
  urgency?: "very-low" | "low" | "normal" | "high";
}

export interface PushSubscription {
  endpoint: string;
  expirationTime?: number | null;
  keys: { p256dh: string; auth: string };
}

export interface PushResult {
  sent: number;
  removed: number;
}

export interface PushRuntime {
  readonly publicKey: string;
  subscribe(principalId: string, subscription: PushSubscription): number;
  unsubscribe(principalId: string, endpoint: string): number;
  subscriptionsFor(principalId: string): PushSubscription[];
  sendTo(principalId: string, payload: PushPayload): Promise<PushResult>;
}

export function createPush(options?: {
  file?: string;
  subject?: string;
  send?: (subscription: PushSubscription, body: string, options: object) => Promise<unknown>;
  env?: Record<string, string | undefined>;
  log?: Pick<Console, "warn">;
}): PushRuntime;
