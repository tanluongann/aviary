export interface DeviceRequestInfo {
  code: string;
  name: string;
  platform: string;
  status: "pending" | "approved" | "denied" | "expired";
  requestedAt: string;
  expiresAt: string;
}

export interface DeviceInfo {
  id: string;
  name: string;
  platform: string;
  createdAt: string;
  lastSeenAt: string | null;
}

export interface DeviceRecord extends DeviceInfo {
  ownerId: string;
}

export type DevicePollResult =
  | { status: "pending" | "denied" | "expired" | "unknown" | "consumed" | "limit" }
  | { status: "approved"; token: string; deviceId: string; device: DeviceInfo };

export interface DeviceAuthRuntime {
  readonly path: string;
  begin(input?: { name?: string; platform?: string }): {
    deviceCode: string;
    userCode: string;
    verificationUrl: string;
    expiresAt: string;
    interval: number;
  };
  lookup(userCode: string): { found: false } | { found: true; request: DeviceRequestInfo };
  approve(
    userCode: string,
    principal: { id: string; kind?: string; status?: string },
  ): { ok: true; request: DeviceRequestInfo } | { ok: false; code: string };
  deny(
    userCode: string,
    principal: { id: string; kind?: string; status?: string },
  ): { ok: true; request: DeviceRequestInfo } | { ok: false; code: string };
  poll(deviceCode: string): DevicePollResult;
  authenticate(token: string): DeviceRecord | undefined;
  isActive(deviceId: string, ownerId?: string): boolean;
  list(ownerId: string): DeviceInfo[];
  revoke(ownerId: string, deviceId: string): boolean;
  subscribe(listener: (change: { type: "revoked"; deviceId: string; ownerId: string }) => void): () => void;
}

export const devicesPath: () => string;
export const hashDeviceToken: (token: string) => string;
export function createDeviceAuth(options?: {
  path?: string;
  ttlMs?: number;
  maxDevices?: number;
  interval?: number;
  publicUrl?: string;
  now?: () => number;
}): DeviceAuthRuntime;
