// Types for the plugin's harness-RPC helper, so its tests can import it.

export function cookieFor(port: number, credentialsFile: string, options?: { fresh?: boolean }): string;
export function rpc(port: number, method: string, args: unknown, credentialsFile: string, timeoutMs?: number): Promise<unknown>;
