// The live connector: the browser talks to the connector process on its own origin (`/api`), never to a
// harness. Credentials stay server-side (SPEC §3.6); this file only knows the canonical vocabulary.

import { cleanMarks } from "./unread";
import { cleanAcks } from "./acks";
import { normaliseTags } from "./tags";
import { cleanNote } from "./notes";
import { cleanThreadDetail, cleanThreadSummary } from "./threads";
import type { Agent, Artifact, Connector, CurrentUser, ErrorAcks, HubThreadDetail, HubThreadSummary, Me, Note, NotePatch, OutgoingAudio, OutgoingFile, ReadMarks, Session, UploadedFile, UserPreferences } from "../types";

/** An ArrayBuffer from a Blob, with the FileReader path older/embedded browsers still need. */
function blobBytes(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === "function") return blob.arrayBuffer();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(reader.error ?? new Error("could not read the recording"));
    reader.readAsArrayBuffer(blob);
  });
}

/** Blob → base64 without spreading megabytes into a function call. */
async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blobBytes(blob));
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

/**
 * The browser's canonical IANA zone, if it has one. The harness validates it again and drops a zone it
 * cannot represent; sending it is what lets the agent interpret "tomorrow at 9" in the human's clock.
 */
function browserTimeZone(): string | undefined {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === "string" && zone ? zone : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A harness's attachment URL is relative to the plugin (`/attachments/<session>/<id>`); the browser's
 * door is the bridge's, which also names the agent. Absolute and inline URLs are already usable.
 */
function throughBridge(session: Session, base: string, agentId: string, sessionId: string): Session {
  if (!session.items?.some((item) => item.attachments?.length)) return session;
  return {
    ...session,
    items: session.items.map((item) =>
      item.attachments
        ? {
            ...item,
            attachments: item.attachments.map((attachment) =>
              attachment.url.startsWith("/attachments/")
                ? {
                    ...attachment,
                    url: `${base}/attachments/${encodeURIComponent(agentId)}/${encodeURIComponent(sessionId)}/${encodeURIComponent(attachment.id)}`,
                  }
                : attachment,
            ),
          }
        : item,
    ),
  };
}

export class HttpConnector implements Connector {
  constructor(private readonly base = "/api") {}

  private async get<T>(path: string, timeoutMs = 30_000): Promise<T> {
    // A cold harness can take seconds to hand over a transcript. A request that never answers must
    // become the retryable error the pane shows, not a spinner that never stops.
    const response = await fetch(`${this.base}${path}`, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => "");
      // the status travels with the error: the boot screen turns a 401 into the sign-in door, while
      // every other refusal is the retryable error the pane shows
      const error = new Error(
        `${response.status} ${response.statusText}${body ? ` — ${body.slice(0, 200)}` : ""}`,
      ) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    return (await response.json()) as T;
  }

  async listAgents(): Promise<Agent[]> {
    return this.get<Agent[]>("/agents");
  }

  /** The interim identity: the bridge's assumed user and their durable preferences. */
  async getMe(): Promise<Me> {
    return this.get<Me>("/me");
  }

  /** Change the signed-in person's own display name; the bridge stores it on the principal. */
  async updateMe(patch: { name: string }): Promise<CurrentUser> {
    const response = await fetch(`${this.base}/me`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: patch.name }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => ({}))) as { user?: CurrentUser; error?: string };
    if (!response.ok) {
      const error = new Error(body.error || `${response.status} ${response.statusText}`) as Error & {
        status?: number;
      };
      error.status = response.status;
      throw error;
    }
    if (!body.user || typeof body.user.id !== "string" || typeof body.user.name !== "string") {
      throw new Error("the bridge returned no profile");
    }
    return body.user;
  }

  async savePreferences(preferences: UserPreferences): Promise<boolean> {
    const response = await fetch(`${this.base}/me/preferences`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(preferences),
      signal: AbortSignal.timeout(15_000),
    });
    return response.ok;
  }

  /** How far this person's other windows have read. A bridge without the route simply has no marks. */
  async getReads(): Promise<ReadMarks> {
    try {
      const body = await this.get<{ reads?: unknown }>("/me/reads");
      return cleanMarks(body.reads);
    } catch (error) {
      if ((error as { status?: number }).status === 404) return {};
      throw error;
    }
  }

  /** The bridge merges these into what it holds and answers with the result; the caller takes the later mark. */
  async saveReads(marks: ReadMarks): Promise<ReadMarks> {
    const response = await fetch(`${this.base}/me/reads`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reads: marks }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const error = new Error(`${response.status} ${response.statusText}`) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    const body = (await response.json().catch(() => ({}))) as { reads?: unknown };
    return cleanMarks(body.reads);
  }

  /** Failed turns this person's other windows acknowledged. A bridge without the route has none. */
  async getAcks(): Promise<ErrorAcks> {
    try {
      const body = await this.get<{ acks?: unknown }>("/me/acks");
      return cleanAcks(body.acks);
    } catch (error) {
      if ((error as { status?: number }).status === 404) return {};
      throw error;
    }
  }

  /** The bridge unions these per chat and answers with the result; acknowledgement never goes back. */
  async saveAcks(acks: ErrorAcks): Promise<ErrorAcks> {
    const response = await fetch(`${this.base}/me/acks`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ acks }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) {
      const error = new Error(`${response.status} ${response.statusText}`) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    const body = (await response.json().catch(() => ({}))) as { acks?: unknown };
    return cleanAcks(body.acks);
  }

  /**
   * The agent's tags, written through the bridge to the plugin that owns its file. The bridge answers
   * with what it stored (normalised, deduped), and a refusal carries the harness's own reason.
   */
  async setAgentTags(agentId: string, tags: string[]): Promise<string[]> {
    const response = await fetch(`${this.base}/agents/${encodeURIComponent(agentId)}/tags`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ tags }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => ({}))) as { tags?: unknown; error?: string };
    if (!response.ok) throw new Error(body.error || `${response.status} ${response.statusText}`);
    if (!Array.isArray(body.tags)) throw new Error("the bridge did not return the stored tags");
    return normaliseTags(body.tags);
  }

  async listSessions(agentId: string, runtimeId: string, since?: string): Promise<Session[]> {
    const query = since ? `?since=${encodeURIComponent(since)}` : "";
    return this.get<Session[]>(
      `/agents/${encodeURIComponent(agentId)}/runtimes/${encodeURIComponent(runtimeId)}/sessions${query}`,
    );
  }

  /** The transcript is read on demand: a list of a hundred sessions is projections, not megabytes. */
  async getSession(agentId: string, _runtimeId: string, sessionId: string, cursor?: string): Promise<Session> {
    const before = cursor === undefined ? "" : `&before=${encodeURIComponent(cursor)}`;
    // A busy session can return a large page (tool output, artifacts); give the transcript room
    // beyond the generic API timeout. The pane keeps the last known window while it waits.
    const detail = await this.get<Session>(
      `/sessions/${encodeURIComponent(sessionId)}?agent=${encodeURIComponent(agentId)}${before}`,
      90_000,
    );
    const artifacts = detail.artifacts?.map((artifact) => {
      if (artifact.kind !== "html" || artifact.html) return artifact;
      // Some runtimes return only a descriptor. The bridge serves its bytes on the same route
      // regardless of the runtime kind.
      const source = artifact.url ??
        `${this.base}/sessions/${encodeURIComponent(sessionId)}/artifacts/${encodeURIComponent(artifact.id)}?agent=${encodeURIComponent(agentId)}`;
      const url = artifact.revision && source.startsWith(`${this.base}/`)
        ? `${source}${source.includes("?") ? "&" : "?"}rev=${encodeURIComponent(artifact.revision)}`
        : source;
      return { ...artifact, url };
    });
    return { ...throughBridge(detail, this.base, agentId, sessionId), id: sessionId, artifacts };
  }

  /** The full artifact HTML for a session; the detail carries metadata so a poll stays small. */
  async getArtifacts(agentId: string, _runtimeId: string, sessionId: string): Promise<Artifact[]> {
    const body = await this.get<{ artifacts?: Artifact[] }>(
      `/sessions/${encodeURIComponent(sessionId)}/artifacts?agent=${encodeURIComponent(agentId)}`,
      90_000,
    );
    return Array.isArray(body.artifacts) ? body.artifacts : [];
  }

  /** Upload one file through a ticket so its bytes never pass through the bridge process. */
  async uploadFile(agentId: string, _runtimeId: string, sessionId: string, file: OutgoingFile): Promise<UploadedFile> {
    let sha256: string | undefined;
    try {
      if (globalThis.crypto?.subtle) {
        const digest = await globalThis.crypto.subtle.digest("SHA-256", await file.blob.arrayBuffer());
        sha256 = [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
      }
    } catch {
      /* checksum is best-effort; size is still verified by the server */
    }
    const ticketResponse = await fetch(`${this.base}/uploads`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        agent: agentId,
        ...(sessionId ? { sessionId } : {}),
        name: file.name,
        mime: file.mime,
        size: file.blob.size,
        ...(sha256 ? { sha256 } : {}),
      }),
      signal: AbortSignal.timeout(15_000),
    });
    const ticketBody = (await ticketResponse.json().catch(() => ({}))) as {
      id?: string;
      upload?: { url?: string; method?: string; headers?: Record<string, string> };
      error?: string;
    };
    if (!ticketResponse.ok || !ticketBody.id || !ticketBody.upload?.url) {
      throw new Error(ticketBody.error || `upload refused (${ticketResponse.status})`);
    }
    const uploadResponse = await fetch(ticketBody.upload.url, {
      method: ticketBody.upload.method ?? "PUT",
      headers: ticketBody.upload.headers ?? {},
      body: file.blob,
      signal: AbortSignal.timeout(120_000),
    });
    if (!uploadResponse.ok) throw new Error(`upload failed (${uploadResponse.status})`);
    const completeResponse = await fetch(`${this.base}/uploads/${encodeURIComponent(ticketBody.id)}/complete`, {
      method: "POST",
      signal: AbortSignal.timeout(30_000),
    });
    const done = (await completeResponse.json().catch(() => ({}))) as {
      id?: string;
      name?: string;
      mime?: string;
      size?: number;
      url?: string;
      error?: string;
    };
    if (!completeResponse.ok) throw new Error(done.error || `upload could not be completed (${completeResponse.status})`);
    return {
      id: done.id ?? ticketBody.id,
      name: done.name ?? file.name,
      mime: done.mime ?? file.mime,
      size: done.size ?? file.blob.size,
      ...(done.url ? { url: done.url } : {}),
    };
  }

  /**
   * A steer that arrives after its turn ended is refused with 409 ("no turn is running to steer",
   * HARNESS-API). The words are still meant, so they go once more — as a turn. A voice note is encoded
   * once and travels with either attempt.
   */
  async sendMessage(
    agentId: string,
    _runtimeId: string,
    sessionId: string,
    text: string,
    mode: "turn" | "steer",
    audio?: OutgoingAudio,
    files?: OutgoingFile[],
    uploaded?: UploadedFile[],
    options?: { voice?: boolean },
  ): Promise<boolean | "turn" | "steer"> {
    const wire = audio
      ? {
          mime: audio.mime,
          data: await toBase64(audio.blob),
          ...(audio.durationMs !== undefined ? { durationMs: Math.round(audio.durationMs) } : {}),
        }
      : undefined;
    const wireFiles = uploaded?.length
      ? uploaded.map((file) => ({ id: file.id, ...(file.name ? { name: file.name } : {}), ...(file.mime ? { mime: file.mime } : {}) }))
      : files?.length
        ? await Promise.all(
            files.map(async (file) => ({ name: file.name, mime: file.mime, data: await toBase64(file.blob) })),
          )
        : undefined;
    const clientTimeZone = browserTimeZone();
    const post = (as: "turn" | "steer") =>
      fetch(`${this.base}/sessions/${encodeURIComponent(sessionId)}/messages?agent=${encodeURIComponent(agentId)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          text,
          mode: as,
          ...(wire ? { audio: wire } : {}),
          ...(wireFiles ? { files: wireFiles } : {}),
          ...(clientTimeZone ? { clientTimeZone } : {}),
          ...(options?.voice ? { voice: true } : {}),
        }),
        // a hand-over that never answers must not leave the session focusing for ever; a cold session
        // load can take ~20 s, and the bridge waits up to 50 s, so leave room for its answer to win
        signal: AbortSignal.timeout(55_000),
      });
    const response = await post(mode);
    // report the mode that actually took it: a steer resent as a turn opened a new turn, and calling it
    // "delivered into the running turn" would be a claim the harness did not make
    if (response.status === 409 && mode === "steer") return (await post("turn")).ok ? "turn" : false;
    return response.ok ? mode : false;
  }

  /**
   * The harness stops the running turn (or task). A `409` that says nothing was running is the state
   * the caller wanted — not a failure; any other refusal (a session the plugin could not load) is.
   */
  async interruptSession(agentId: string, _runtimeId: string, sessionId: string): Promise<boolean> {
    const response = await fetch(
      `${this.base}/sessions/${encodeURIComponent(sessionId)}/interrupt?agent=${encodeURIComponent(agentId)}`,
      { method: "POST" },
    );
    if (response.ok) return true;
    if (response.status !== 409) return false;
    const body = (await response.json().catch(() => ({}))) as { error?: string };
    return /no turn is running|no task is running/i.test(String(body.error ?? ""));
  }

  async setSessionClosed(agentId: string, _runtimeId: string, sessionId: string, closed: boolean): Promise<boolean> {
    const response = await fetch(
      `${this.base}/sessions/${encodeURIComponent(sessionId)}/${closed ? "close" : "unclose"}?agent=${encodeURIComponent(agentId)}`,
      { method: "POST" },
    );
    return response.ok;
  }

  /**
   * Rename a session: Aviary's own title override, stored by the bridge over the harness's title. The
   * bridge answers with the title the session now has (the harness's own when cleared with "").
   */
  async renameSession(agentId: string, _runtimeId: string, sessionId: string, title: string): Promise<string> {
    const response = await fetch(
      `${this.base}/sessions/${encodeURIComponent(sessionId)}/title?agent=${encodeURIComponent(agentId)}`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    const body = (await response.json().catch(() => ({}))) as { title?: unknown; error?: string };
    if (!response.ok) throw new Error(body.error || `${response.status} ${response.statusText}`);
    return typeof body.title === "string" ? body.title : title;
  }

  /**
   * The bridge asks the harness's plugin for a new session. A harness without that power answers 501,
   * and its reason travels; a title the harness has not chosen yet is left empty rather than invented.
   */
  async createSession(agentId: string, _runtimeId: string): Promise<Session> {
    const response = await fetch(`${this.base}/agents/${encodeURIComponent(agentId)}/sessions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    const body = (await response.json().catch(() => ({}))) as Partial<Session> & { error?: string };
    if (!response.ok || typeof body.id !== "string") {
      throw new Error(body.error || `${response.status} ${response.statusText}`);
    }
    const asOf = body.asOf ?? new Date().toISOString();
    return {
      ...body,
      // an id echoed as a title is not a title: say "untitled", never a uuid (SPEC §4.2.2)
      title: body.title && body.title !== body.id ? body.title : "",
      items: body.items ?? [],
      artifacts: body.artifacts ?? [],
      approvals: body.approvals ?? [],
      createdAt: body.createdAt ?? body.updatedAt ?? asOf,
      asOf,
    } as Session;
  }

  /** The bridge forwards to the harness that owns the approval; a harness without one answers 501. */
  async decideApproval(approvalId: string, choice: string): Promise<boolean> {
    const response = await fetch(`${this.base}/approvals/${encodeURIComponent(approvalId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ verdict: choice }),
    });
    return response.ok;
  }

  /** A JSON mutation for the notes surface; a non-2xx carries the bridge's status and message. */
  private async noteRequest<T>(path: string, method: string, body?: unknown, timeoutMs = 15_000): Promise<T> {
    const response = await fetch(`${this.base}${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text().catch(() => "");
    if (!response.ok) {
      let message = "";
      try {
        message = String((JSON.parse(text) as { error?: unknown }).error ?? "");
      } catch {
        message = text.slice(0, 200);
      }
      const error = new Error(message || `${response.status} ${response.statusText}`) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    return (text ? JSON.parse(text) : undefined) as T;
  }

  private static requireNote(value: unknown): Note {
    const note = cleanNote(value);
    if (!note) throw new Error("the bridge did not return a note");
    return note;
  }

  private static isSession(value: unknown): value is Session {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const session = value as Session;
    return (
      typeof session.id === "string" &&
      session.id.length > 0 &&
      typeof session.title === "string" &&
      Array.isArray(session.items) &&
      Array.isArray(session.artifacts) &&
      typeof session.createdAt === "string"
    );
  }

  private static requireSession(value: unknown): Session {
    if (!HttpConnector.isSession(value)) throw new Error("the bridge did not return a session");
    return value;
  }

  /**
   * Self sessions (notes to self): the signed-in human as both sender and recipient. The same session
   * shapes as conversations; a bridge without the routes answers 404 and the UI hides the notes group.
   */
  async listSelfSessions(since?: string): Promise<Session[]> {
    const query = since ? `?since=${encodeURIComponent(since)}` : "";
    const body = await this.get<{ sessions?: unknown }>(`/self/sessions${query}`);
    return Array.isArray(body.sessions) ? body.sessions.filter(HttpConnector.isSession) : [];
  }

  async createSelfSession(): Promise<Session> {
    return HttpConnector.requireSession(await this.noteRequest("/self/sessions", "POST", {}));
  }

  async getSelfSession(id: string): Promise<Session> {
    return HttpConnector.requireSession(
      await this.get<Session>(`/self/sessions/${encodeURIComponent(id)}`, 90_000),
    );
  }

  async sendSelfMessage(id: string, text: string, audio?: OutgoingAudio, files?: OutgoingFile[]): Promise<Session> {
    const wireAudio = audio
      ? {
          mime: audio.mime,
          data: await toBase64(audio.blob),
          ...(audio.durationMs !== undefined ? { durationMs: Math.round(audio.durationMs) } : {}),
        }
      : undefined;
    const wireFiles = files?.length
      ? await Promise.all(
          files.map(async (file) => ({ name: file.name, mime: file.mime, data: await toBase64(file.blob) })),
        )
      : undefined;
    return HttpConnector.requireSession(
      await this.noteRequest(
        `/self/sessions/${encodeURIComponent(id)}/messages`,
        "POST",
        {
          text,
          ...(wireAudio ? { audio: wireAudio } : {}),
          ...(wireFiles ? { files: wireFiles } : {}),
        },
        55_000,
      ),
    );
  }

  async getSelfArtifacts(id: string): Promise<Artifact[]> {
    const body = await this.get<{ artifacts?: Artifact[] }>(
      `/self/sessions/${encodeURIComponent(id)}/artifacts`,
      90_000,
    );
    return Array.isArray(body.artifacts) ? body.artifacts : [];
  }

  async setSelfSessionClosed(id: string, closed: boolean): Promise<boolean> {
    const response = await fetch(
      `${this.base}/self/sessions/${encodeURIComponent(id)}/${closed ? "close" : "unclose"}`,
      { method: "POST" },
    );
    return response.ok;
  }

  async updateNote(id: string, patch: NotePatch): Promise<Note> {
    return HttpConnector.requireNote(await this.noteRequest(`/notes/${encodeURIComponent(id)}`, "PATCH", patch));
  }

  async deleteNote(id: string): Promise<boolean> {
    try {
      await this.noteRequest(`/notes/${encodeURIComponent(id)}`, "DELETE");
      return true;
    } catch (error) {
      if ((error as { status?: number }).status === 404) return false;
      throw error;
    }
  }

  /**
   * The A2A hub threads an agent takes part in, for its page. The bridge route is admin-only; an
   * older bridge (404) or a non-admin answer resolves [] so the page lists only its sessions.
   */
  async listAgentThreads(agentId: string): Promise<HubThreadSummary[]> {
    try {
      const body = await this.get<{ threads?: unknown }>(`/admin/a2a/agents/${encodeURIComponent(agentId)}/threads`);
      if (!Array.isArray(body.threads)) return [];
      return body.threads
        .map(cleanThreadSummary)
        .filter((thread): thread is HubThreadSummary => Boolean(thread));
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 403 || status === 404) return [];
      throw error;
    }
  }

  /** One hub thread's messages and requests; undefined when the thread is not this agent's or is gone. */
  async getAgentThread(agentId: string, threadId: string): Promise<HubThreadDetail | undefined> {
    try {
      const body = await this.get<unknown>(
        `/admin/a2a/agents/${encodeURIComponent(agentId)}/threads/${encodeURIComponent(threadId)}`,
      );
      return cleanThreadDetail(body);
    } catch (error) {
      const status = (error as { status?: number }).status;
      if (status === 403 || status === 404) return undefined;
      throw error;
    }
  }
}
