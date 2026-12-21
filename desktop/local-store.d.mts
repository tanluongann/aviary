export interface LocalStore {
  get(key: string): string | null;
  set(key: string, value: string): boolean;
  remove(key: string): boolean;
  keys(prefix?: string): string[];
  cachedBlobUrl(key: string): string | null;
  putBlob(key: string, bytes: Buffer | Uint8Array, mime?: string | null, sourceUrl?: string | null): {
    id: string;
    url: string;
    mime: string;
    size: number;
    sha256: string;
  };
  readBlob(id: string): { id: string; mime: string; size: number; sha256: string; bytes: Buffer } | null;
  stats(): { blobs: number; blobCount: number; values: number };
  close(): void;
}
export function openLocalStore(options?: { dir?: string; maxBlobBytes?: number; maxValueBytes?: number }): LocalStore;
