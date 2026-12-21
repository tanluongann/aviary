// Types for the harness plugin, so the bridge's tests can import it. The module is plain JS: it runs
// inside a cordis host with no build step. `ws` is its one dependency, for the outbound runtime channel.

export const name: string;
export const inject: readonly string[];
export function apply(
  ctx: unknown,
  config?: {
    port?: number;
    host?: string;
    mode?: string;
    /** The bridge base URL; set with `token` to dial out instead of waiting for the bridge. */
    bridge?: string;
    /** The runtime token minted by `admin-cli.mjs runtime-token`. */
    token?: string;
    /** Identity for the hello; the token already names the agent on the bridge. */
    agent?: string;
    runtime?: string;
    /** The harness's own `session/list` port, for titles/model/status of persisted sessions. */
    rpc?: number;
    /** Opt-in loopback HTTP server for local curl; production is channel-only. */
    debug_port?: number;
    /** Legacy name for `debug_port`. */
    port?: number;
  },
): void;
