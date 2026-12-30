// The fixture connector implements the SAME interface as a real harness connector (types.ts), so the UI
// cannot tell fixtures from live data. Swapping to DSH/aerie later is a one-line change in main.tsx.

import type { Agent, Attachment, Artifact, Connector, CurrentUser, ErrorAcks, HubThreadDetail, HubThreadSummary, Note, NoteItem, NotePatch, OutgoingAudio, OutgoingFile, ReadMarks, Session, SessionItem } from "../../src/types";
import { mergeMarks } from "../../src/lib/unread";
import { mergeAcks } from "../../src/lib/acks";
import { deriveNoteTitle, noteSummaryToSession, noteToSession, sortNotes, summaryOf } from "../../src/lib/notes";
import { normaliseTags } from "../../src/lib/tags";
import { DEFAULT_USER } from "../../src/lib/identity";
import { agents, fixtureSessions } from "./canonical";

export interface FakeOptions {
  /**
   * List the way the real bridge does: rows are projections with no items, and only `getSession` returns
   * a transcript. Without it the rows carry their items too, which no real connector does.
   */
  projections?: boolean;
  /**
   * Behave like a harness on a delivered message: the session runs, and after `turnMs` it has the line
   * (under its own id), an answer, and is idle again. Reads settle the turn by the clock, so there is no
   * timer to wait for.
   */
  scripted?: boolean;
  /** how long a scripted turn takes to answer */
  turnMs?: number;
}

const REPLY = "On it — this is the fixture harness answering.";

/** A turn the scripted harness has started and not answered yet. */
interface PendingTurn {
  text: string;
  at: string;
  answerAt: number;
  audio?: { mime: string; durationMs?: number };
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export class FakeConnector implements Connector {
  /** this connector's own copy: a scripted turn writes to it, and fixtures are shared between tests */
  private readonly store: Record<string, Session[]>;
  private readonly turns = new Map<string, PendingTurn>();
  private created = 0;
  /** the harness's clock: each line it writes is stamped later than the one before, as a log's lines are */
  private clock = 0;
  /** the harness's own title per session, so clearing an Aviary rename restores it */
  private readonly originalTitles = new Map<string, string>();
  /** how far this person has read each chat, as the bridge holds it: merged, never moved back */
  reads: ReadMarks = {};

  private tickAt(): string {
    this.clock = Math.max(Date.now(), this.clock + 1);
    return new Date(this.clock).toISOString();
  }

  constructor(
    private readonly agentList: Agent[] = agents,
    sessions: Record<string, Session[]> = fixtureSessions,
    private readonly latencyMs = 0,
    /** the delivery seam: a test can make it fail and watch the UI say "not delivered" */
    private readonly send: (
      agentId: string,
      runtimeId: string,
      sessionId: string,
      text: string,
      mode: "turn" | "steer",
    ) => Promise<boolean | "turn" | "steer"> = async () => true,
    private readonly options: FakeOptions = {},
  ) {
    this.store = copy(sessions);
    for (const [runtimeKey, list] of Object.entries(this.store)) {
      for (const session of list) this.originalTitles.set(`${runtimeKey}/${session.id}`, session.title);
    }
  }

  private async wait() {
    if (this.latencyMs > 0) await new Promise((r) => setTimeout(r, this.latencyMs));
  }

  private find(agentId: string, runtimeId: string, sessionId: string): Session | undefined {
    return (this.store[`${agentId}/${runtimeId}`] ?? []).find((s) => s.id === sessionId);
  }

  /** the scripted harness answers a turn whose time has come; called before every read */
  private settle(session: Session) {
    const turn = this.turns.get(session.id);
    if (!turn || Date.now() < turn.answerAt) return;
    this.turns.delete(session.id);
    const at = this.tickAt();
    const line: SessionItem = {
      id: `u-${session.items.length + 1}`,
      role: "user",
      text: turn.text,
      at: turn.at,
      ...(turn.audio
        ? {
            attachments: [
              {
                id: `u-${session.items.length + 1}-0`,
                kind: "audio" as const,
                url: `/attachments/${encodeURIComponent(session.id)}/u-${session.items.length + 1}-0`,
                mime: turn.audio.mime,
                ...(turn.audio.durationMs !== undefined ? { durationMs: turn.audio.durationMs } : {}),
              },
            ],
          }
        : {}),
    };
    session.items = [...session.items, line, { id: `a-${session.items.length + 2}`, role: "assistant", text: REPLY, at }];
    session.status = "idle";
    session.updatedAt = at;
    session.asOf = at;
  }

  async listAgents(): Promise<Agent[]> {
    await this.wait();
    return this.agentList;
  }

  async listSessions(agentId: string, runtimeId: string, _since?: string): Promise<Session[]> {
    await this.wait();
    const sessions = this.store[`${agentId}/${runtimeId}`] ?? [];
    for (const session of sessions) this.settle(session);
    // a projection is the row, not the transcript: no items, and no artifacts. The detail read below
    // is the authority on artifacts, exactly as the bridge's plugin relay is.
    return this.options.projections ? sessions.map((s) => ({ ...s, items: [], artifacts: [] })) : sessions;
  }

  async getSession(agentId: string, runtimeId: string, sessionId: string): Promise<Session> {
    await this.wait();
    const found = this.find(agentId, runtimeId, sessionId);
    if (!found) throw new Error(`session ${sessionId} not found on ${agentId}/${runtimeId}`);
    this.settle(found);
    return found;
  }

  async getArtifacts(agentId: string, runtimeId: string, sessionId: string): Promise<Session["artifacts"]> {
    await this.wait();
    return this.find(agentId, runtimeId, sessionId)?.artifacts ?? [];
  }

  /**
   * Fixtures deliver to nobody, but they must not make the UI claim a failure either. A delivered message
   * starts a turn the way a harness does, so the pane has something to refresh.
   */
  async sendMessage(
    agentId: string,
    runtimeId: string,
    sessionId: string,
    text: string,
    mode: "turn" | "steer",
    audio?: OutgoingAudio,
  ): Promise<boolean | "turn" | "steer"> {
    await this.wait();
    const delivered = await this.send(agentId, runtimeId, sessionId, text, mode);
    const session = this.find(agentId, runtimeId, sessionId);
    if (delivered !== false && session) {
      const at = this.tickAt();
      session.status = "running";
      session.updatedAt = at;
      session.asOf = at;
      if (this.options.scripted) {
        this.turns.set(sessionId, {
          text,
          at,
          answerAt: Date.now() + (this.options.turnMs ?? 4000),
          ...(audio ? { audio: { mime: audio.mime, durationMs: audio.durationMs } } : {}),
        });
      }
    }
    return delivered;
  }

  /** Stopping settles the fixture's turn the way a harness would: no reply, status idle. */
  async interruptSession(agentId: string, runtimeId: string, sessionId: string): Promise<boolean> {
    await this.wait();
    const session = this.find(agentId, runtimeId, sessionId);
    if (!session) return false;
    this.turns.delete(sessionId);
    const at = this.tickAt();
    session.status = "idle";
    session.updatedAt = at;
    session.asOf = at;
    return true;
  }

  /** Closing is visibility, not deletion; a running turn cannot be closed yet. */
  async setSessionClosed(agentId: string, runtimeId: string, sessionId: string, closed: boolean): Promise<boolean> {
    await this.wait();
    const session = this.find(agentId, runtimeId, sessionId);
    if (!session) return false;
    if (closed && session.status === "running") return false;
    if (closed) session.closed = true;
    else delete session.closed;
    return true;
  }

  /** Aviary's title override: an empty title restores the harness's own, like the bridge store. */
  async renameSession(agentId: string, runtimeId: string, sessionId: string, title: string): Promise<string> {
    await this.wait();
    const session = this.find(agentId, runtimeId, sessionId);
    if (!session) throw new Error("no such session");
    const next = title.replace(/\s+/g, " ").trim();
    if (next.length > 120) throw new Error("a session title can be at most 120 characters");
    const saved = next || this.originalTitles.get(`${agentId}/${runtimeId}/${sessionId}`) || "";
    session.title = saved;
    return saved;
  }

  /** the harness makes an empty session, or says it cannot: the runtime's capability decides */
  async createSession(agentId: string, runtimeId: string): Promise<Session> {
    await this.wait();
    const able = this.agentList
      .find((a) => a.id === agentId)
      ?.runtimes.some((r) => r.id === runtimeId && r.capabilities.createSession === true);
    if (!able) throw new Error("this harness cannot create sessions (no plugin)");
    const at = this.tickAt();
    const session: Session = {
      id: `new-${(this.created += 1)}`,
      title: "",
      primary: false,
      acceptsTurns: true,
      origin: "session",
      status: "idle",
      items: [],
      artifacts: [],
      approvals: [],
      createdAt: at,
      updatedAt: at,
      asOf: at,
    };
    const k = `${agentId}/${runtimeId}`;
    this.store[k] = [session, ...(this.store[k] ?? [])];
    return session;
  }

  async decideApproval(_approvalId: string, _choice: string): Promise<boolean> {
    await this.wait();
    return true;
  }

  /**
   * The harness writes a line this window did not ask for: a reply that lands in a chat the human
   * left, or a tool row of a turn in progress there. The row moves; the next list shows it.
   */
  write(agentId: string, runtimeId: string, sessionId: string, line: Omit<SessionItem, "at">): SessionItem {
    const session = this.find(agentId, runtimeId, sessionId);
    if (!session) throw new Error(`session ${sessionId} not found on ${agentId}/${runtimeId}`);
    const at = this.tickAt();
    const item: SessionItem = { ...line, at };
    session.items = [...session.items, item];
    session.updatedAt = at;
    session.asOf = at;
    return item;
  }

  async getReads(): Promise<ReadMarks> {
    await this.wait();
    return this.reads;
  }

  async saveReads(marks: ReadMarks): Promise<ReadMarks> {
    await this.wait();
    this.reads = mergeMarks(this.reads, marks);
    return this.reads;
  }

  /** acknowledged failed turns the fixture bridge holds; the App masks matching errors */
  acks: ErrorAcks = {};

  async getAcks(): Promise<ErrorAcks> {
    await this.wait();
    return this.acks;
  }

  async saveAcks(acks: ErrorAcks): Promise<ErrorAcks> {
    await this.wait();
    this.acks = mergeAcks(this.acks, acks);
    return this.acks;
  }

  /** the signed-in person this fixture bridge serves; updateMe changes the display name */
  user: CurrentUser = { ...DEFAULT_USER };
  /** a test can make the bridge refuse a display-name change */
  profileError?: string;

  async updateMe(patch: { name: string }): Promise<CurrentUser> {
    await this.wait();
    if (this.profileError) throw new Error(this.profileError);
    const name = patch.name.trim();
    if (!name) throw new Error("a display name is required");
    this.user = { ...this.user, name };
    return { ...this.user };
  }

  /** notes to self, as the fixture bridge holds them; a test may seed or inspect them */
  notes: Note[] = [];
  /** A2A hub threads the fixture bridge holds: rows per agent, details per thread id */
  agentThreads: Record<string, HubThreadSummary[]> = {};
  agentThreadDetails: Record<string, HubThreadDetail> = {};
  /** a test can make the hub-thread read fail, to exercise the page's retry line */
  threadError?: string;
  /** a test can make the bridge refuse a note write, so the UI's error state is exercised */
  noteError?: string;
  private notesMade = 0;
  private noteItemsMade = 0;
  private noteAttachmentsMade = 0;

  private noteOf(id: string): Note {
    const note = this.notes.find((item) => item.id === id);
    if (!note) throw Object.assign(new Error("no such note"), { status: 404 });
    return note;
  }

  private titleOfNoteItem(item: NoteItem | undefined): string {
    const fromText = deriveNoteTitle(item?.text ?? "");
    if (fromText) return fromText;
    const first = item?.attachments?.[0];
    if (!first) return "";
    if (first.kind === "audio" && !first.title) return "Voice note";
    return first.title || "Attachment";
  }

  private selfOwner() {
    return {
      kind: "human" as const,
      id: this.user.id,
      name: this.user.name,
      ...(this.user.avatar ? { avatar: { image: this.user.avatar } } : {}),
    };
  }

  async listSelfSessions(since?: string): Promise<Session[]> {
    await this.wait();
    return sortNotes(this.notes.map(summaryOf))
      .filter((summary) => !since || summary.updatedAt > since)
      .map((summary) => noteSummaryToSession(summary, this.selfOwner()));
  }

  async createSelfSession(): Promise<Session> {
    await this.wait();
    if (this.noteError) throw new Error(this.noteError);
    const at = this.tickAt();
    const note: Note = {
      id: `note_${(this.notesMade += 1)}`,
      title: "",
      items: [],
      createdAt: at,
      updatedAt: at,
    };
    this.notes.push(note);
    return noteToSession(copy(note), this.selfOwner());
  }

  async getSelfSession(id: string): Promise<Session> {
    await this.wait();
    return noteToSession(copy(this.noteOf(id)), this.selfOwner());
  }

  /** Closing a note is visibility, not deletion, and reversible — the same as a chat. */
  async setSelfSessionClosed(id: string, closed: boolean): Promise<boolean> {
    await this.wait();
    if (this.noteError) throw new Error(this.noteError);
    const note = this.noteOf(id);
    if (closed) note.closed = true;
    else delete note.closed;
    return true;
  }

  async sendSelfMessage(id: string, text: string, audio?: OutgoingAudio, files?: OutgoingFile[]): Promise<Session> {
    await this.wait();
    if (this.noteError) throw new Error(this.noteError);
    const note = this.noteOf(id);
    if (!text.trim() && !audio && !(files?.length ?? 0)) throw new Error("a note entry cannot be empty");
    const at = this.tickAt();
    const attachments: Attachment[] = [];
    const artifacts: Artifact[] = [];
    if (audio) {
      const attachmentId = `att_${(this.noteAttachmentsMade += 1)}`;
      attachments.push({
        id: attachmentId,
        kind: "audio",
        url: `/api/notes/${note.id}/attachments/${attachmentId}`,
        mime: audio.mime,
        ...(audio.durationMs !== undefined ? { durationMs: Math.round(audio.durationMs) } : {}),
        size: audio.blob.size,
      });
    }
    for (const file of files ?? []) {
      const attachmentId = `att_${(this.noteAttachmentsMade += 1)}`;
      const isHtml = file.mime === "text/html" || /\.(html?|xhtml)$/i.test(file.name);
      const attachment: Attachment = {
        id: attachmentId,
        kind: file.mime.startsWith("image/") ? "image" : file.mime.startsWith("audio/") ? "audio" : "file",
        url: `/api/notes/${note.id}/attachments/${attachmentId}`,
        title: file.name,
        mime: file.mime,
        size: file.blob.size,
      };
      if (isHtml) {
        artifacts.push({
          id: attachmentId,
          kind: "html",
          title: file.name,
          url: `/api/notes/${note.id}/artifacts/${attachmentId}`,
        });
        attachment.artifact = attachmentId;
      }
      attachments.push(attachment);
    }
    const item: NoteItem = {
      id: `entry_${(this.noteItemsMade += 1)}`,
      role: "user",
      text,
      at,
      ...(attachments.length ? { attachments } : {}),
    };
    note.items.push(item);
    if (artifacts.length) note.artifacts = [...(note.artifacts ?? []), ...artifacts];
    note.updatedAt = at;
    if (!note.title) note.title = this.titleOfNoteItem(item);
    return noteToSession(copy(note), this.selfOwner());
  }

  async getSelfArtifacts(id: string): Promise<Artifact[]> {
    await this.wait();
    return copy(this.noteOf(id).artifacts ?? []);
  }

  async updateNote(id: string, patch: NotePatch): Promise<Note> {
    await this.wait();
    if (this.noteError) throw new Error(this.noteError);
    const note = this.noteOf(id);
    if ("title" in patch) note.title = (patch.title ?? "").trim() || this.titleOfNoteItem(note.items[0]);
    if ("tags" in patch) {
      const tags = normaliseTags(patch.tags);
      if (tags.length) note.tags = tags;
      else delete note.tags;
    }
    note.updatedAt = this.tickAt();
    return copy(note);
  }

  async deleteNote(id: string): Promise<boolean> {
    await this.wait();
    if (this.noteError) throw new Error(this.noteError);
    const index = this.notes.findIndex((item) => item.id === id);
    if (index < 0) return false;
    this.notes.splice(index, 1);
    return true;
  }

  async listAgentThreads(agentId: string): Promise<HubThreadSummary[]> {
    await this.wait();
    if (this.threadError) throw new Error(this.threadError);
    return copy(this.agentThreads[agentId] ?? []);
  }

  async getAgentThread(agentId: string, threadId: string): Promise<HubThreadDetail | undefined> {
    await this.wait();
    if (this.threadError) throw new Error(this.threadError);
    const detail = this.agentThreadDetails[threadId];
    if (!detail || !detail.participants.some((participant) => participant.kind === "agent" && participant.id === agentId)) {
      return undefined;
    }
    return copy(detail);
  }

  /** a test can make the bridge refuse a tag edit, so the page's rollback is exercised */
  tagError?: string;

  /** The bridge writes through the plugin; here the agent's own list changes, so a refresh sees it. */
  async setAgentTags(agentId: string, tags: string[]): Promise<string[]> {
    await this.wait();
    if (this.tagError) throw new Error(this.tagError);
    const agent = this.agentList.find((entry) => entry.id === agentId);
    if (!agent) throw new Error("no such agent");
    if (!agent.canTag) throw new Error("this agent does not grant manage");
    agent.tags = [...tags];
    return [...tags];
  }
}

/** the `?fixtures` demo: shaped like the real bridge, and it answers */
export const fakeConnector = new FakeConnector(undefined, undefined, 120, undefined, { projections: true, scripted: true, turnMs: 4000 });
