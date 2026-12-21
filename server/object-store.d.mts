export interface ObjectRecord {
  id: string;
  agent: string;
  sessionId?: string;
  owner: string;
  name: string;
  mime: string;
  size: number;
  sha256?: string;
  status: "pending" | "active" | "failed";
  createdAt: string;
  completedAt?: string;
}

export interface ObjectStore {
  backend: "local" | "s3";
  maxBytes: number;
  createUpload(input: {
    agent: string;
    sessionId?: string;
    owner: string;
    name: string;
    mime?: string;
    size?: number;
    sha256?: string;
  }): Promise<{
    id: string;
    name: string;
    mime: string;
    size?: number;
    status: string;
    upload: { url: string; method: string; headers: Record<string, string>; expiresAt: string };
  }>;
  completeUpload(input: { id: string; owner?: string }): Promise<ObjectRecord>;
  cacheObject(input: {
    id: string;
    agent: string;
    sessionId?: string;
    owner?: string;
    name: string;
    mime: string;
    disposition?: string;
    bytes: Buffer;
  }): Promise<ObjectRecord>;
  getFile(id: string): ObjectRecord | undefined;
  getRawRow(id: string): Record<string, unknown> | undefined;
  downloadUrl(fileOrId: string | { id: string }): Promise<{ url: string; expiresAt: string }>;
  verifyLocalDownload(id: string, exp: string | number, sig: string): boolean;
  writeLocalUpload(id: string, bytes: Buffer): Promise<ObjectRecord>;
  readLocalObject(row: Record<string, unknown>, options?: { range?: string }): Promise<{ bytes: Buffer; status: number; headers: Record<string, string> }>;
  remove(id: string): boolean;
  close(): void;
}

export function createObjectStore(options?: Record<string, unknown>): ObjectStore;
export function signCloudFrontUrl(input: { url: string; keyPairId: string; privateKey: string; expiresAt: Date }): string;
