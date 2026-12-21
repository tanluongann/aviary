// Types for the portrait store, so the frontend's tsc can import it in tests.

export const AVATAR_ROOT: string;
export function storedAvatar(agentId: string): { bytes: Buffer; type: string; name: string; stamp?: string } | undefined;
export function storeAvatar(agentId: string, name: string, bytes: Buffer, stamp?: string): void;
