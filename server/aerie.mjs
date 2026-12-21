// aerie: the harness answers through its plugin, and the plugin answers through the runtime channel it
// opened. The bridge does not read aerie's SQLite schema over SSH any more: a schema the bridge does not
// own is not a contract, and a plugin that is down is `unreachable` — not a stale read that hides it.
//
// Nothing here knows which agent it serves. The fleet entry supplies the identity; the channel supplies
// the transport, so a second aerie agent is a configuration change, not a code change.

import { channelPortFor, legacyEnabled } from "./runtime-channel.mjs";

/**
 * One connector for one fleet entry. `fetch` is injectable so the contract can be tested without a
 * harness; the real default is the platform's fetch against the runtime's loopback adapter.
 */
export function connector(agent, { fetchImpl = fetch } = {}) {
  const port = () => channelPortFor(agent.id) ?? (legacyEnabled() ? agent.plugin : undefined);
  const base = () => {
    const value = port();
    if (!value) throw Object.assign(new Error("runtime is not connected"), { status: 503 });
    return `http://127.0.0.1:${value}`;
  };

  /**
   * The harness API answers, or it does not: one probe, cached for five seconds. A plugin that is down
   * costs one timeout; nothing below invents a second source behind its back.
   *
   * A probe that misses over a slow link is not a disconnected runtime (the same rule the DSH probe
   * learned on 2026-12-14): keep the last good describe, and let the channel's own heartbeat decide.
   */
  let probe = { at: 0, value: undefined };
  const describe = async (timeoutMs = 2000) => {
    if (Date.now() - probe.at < 5000) return probe.value;
    let value;
    try {
      const response = await fetchImpl(`${base()}/describe`, { signal: AbortSignal.timeout(timeoutMs) });
      value = response.ok ? await response.json() : undefined;
    } catch {
      if (probe.value) return probe.value;
      value = undefined;
    }
    probe = { at: Date.now(), value };
    return value;
  };

  const pluginJson = async (path, init = {}, timeoutMs = 6000) => {
    try {
      const response = await fetchImpl(`${base()}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      const body = await response.json().catch(() => ({}));
      return { status: response.status, ok: response.ok, body };
    } catch (error) {
      // a disconnected runtime is a 503, the same answer a down plugin gave; callers already handle it
      return { status: 503, ok: false, body: { error: String(error?.message ?? error) } };
    }
  };

  /**
   * Root sessions plus the tasks attached to them, as one list — the shape the UI already sorts.
   * The list answers the read: a slow describe is not a reason to report an empty agent. A failed
   * read is an error, so the window keeps its cache instead of replacing it with [].
   */
  const listSessions = async () => {
    const { ok, body, status } = await pluginJson("/sessions");
    if (!ok || !Array.isArray(body)) {
      throw Object.assign(new Error(body?.error ?? "the aerie plugin did not answer"), { status });
    }
    return body;
  };

  /** A session's own items, or a task's outcome text — the same canonical items either way. */
  const readSession = async (id, { artifacts = true, before } = {}) => {
    if (!(await describe())) return undefined;
    // metadata-only detail: the bridge fetches the artifact bundle separately when the panel needs it
    const params = new URLSearchParams();
    if (!artifacts) params.set("artifacts", "0");
    if (before) params.set("before", before);
    const query = params.size ? `?${params}` : "";
    const { ok, body } = await pluginJson(`/sessions/${encodeURIComponent(id)}${query}`);
    if (ok && Array.isArray(body?.items)) {
      return {
        items: body.items,
        title: body.title,
        approvals: body.approvals ?? [],
        artifacts: Array.isArray(body.artifacts) ? body.artifacts : [],
        progress: Array.isArray(body.progress) ? body.progress : [],
        ...(typeof body.hasMore === "boolean" ? { hasMore: body.hasMore } : {}),
        ...(body.cursor ? { cursor: String(body.cursor) } : {}),
        ...(body.model ? { model: body.model } : {}),
        ...(body.closed === true ? { closed: true } : {}),
        ...(Array.isArray(body.tags) ? { tags: body.tags } : {}),
        ...(body.lastError ? { lastError: body.lastError } : {}),
      };
    }
    return undefined;
  };

  /** The session's artifacts in full (no transcript projection) when the plugin offers the route. */
  const readArtifacts = async (id) => {
    if (!(await describe())) return undefined;
    const { ok, body } = await pluginJson(`/sessions/${encodeURIComponent(id)}/artifacts`);
    if (ok && Array.isArray(body?.artifacts)) return body.artifacts;
    return ok ? [] : undefined;
  };

  /** One artifact's HTML, read by id without projecting the transcript or its siblings. */
  const readArtifact = async (id, artifactId) => {
    if (!(await describe())) return undefined;
    const { ok, body } = await pluginJson(
      `/sessions/${encodeURIComponent(id)}/artifacts/${encodeURIComponent(artifactId)}`,
    );
    return ok && body?.artifact ? body.artifact : undefined;
  };

  const reachable = async () => Boolean(await describe());

  /** A message for the conscious session: the plugin forwards it to `chat.send` on the management socket. */
  const sendMessage = async (sessionId, text, mode = "turn", options = {}) => {
    const { status, body } = await pluginJson(`/sessions/${encodeURIComponent(sessionId)}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, mode, ...(options?.files ? { files: options.files } : {}) }),
    });
    return { status, ok: status >= 200 && status < 300, body };
  };

  /** Stop the turn (or task) running in a session: `tasks.cancel` through the supervisor. */
  const interruptSession = async (sessionId) => {
    const { status, body } = await pluginJson(`/sessions/${encodeURIComponent(sessionId)}/interrupt`, { method: "POST" });
    return { status, ok: status >= 200 && status < 300, body };
  };

  /** Close or reopen a chat for Aviary's rail; the aerie plugin owns the visibility flag. */
  const setClosed = async (sessionId, closed) => {
    const { status, body } = await pluginJson(`/sessions/${encodeURIComponent(sessionId)}/${closed ? "close" : "unclose"}`, {
      method: "POST",
    });
    return { status, ok: status >= 200 && status < 300, body };
  };

  /** A decision on one of aerie's requests: `verdict` is the option id (approve / deny / …). */
  const decideApproval = async (requestId, verdict) => {
    const { status, body } = await pluginJson(`/approvals/${encodeURIComponent(requestId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ verdict }),
    });
    return { status, ok: status >= 200 && status < 300, body };
  };

  return { agent, describe, listSessions, readSession, readArtifacts, readArtifact, reachable, sendMessage, interruptSession, decideApproval, setClosed };
}
