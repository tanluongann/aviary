// A2A hub threads as the agent page shows them. A hub thread summary becomes a session-shaped row
// for the page's one list, and a thread detail's hub messages become a read-only transcript for
// SessionDetail. The bridge owns the data; these helpers clean it defensively (it comes over the
// network) and resolve participant names and avatars from the fleet.

import type {
  Agent,
  Attachment,
  HubMessage,
  HubMessagePart,
  HubParticipant,
  HubRequestSummary,
  HubThreadDetail,
  HubThreadSummary,
  ItemSender,
  Session,
  SessionItem,
} from "../types";
import { resolveAvatar } from "./theme";

type Raw = Record<string, unknown>;
const isObject = (value: unknown): value is Raw => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);

const cleanParticipant = (value: unknown): HubParticipant | undefined => {
  if (!isObject(value)) return undefined;
  const id = text(value.id);
  if (!id) return undefined;
  const kind: HubParticipant["kind"] = value.kind === "human" || value.kind === "system" ? value.kind : "agent";
  const name = text(value.name);
  const role = text(value.role);
  const joinedAt = text(value.joinedAt);
  return {
    kind,
    id,
    ...(name ? { name } : {}),
    ...(role ? { role } : {}),
    ...(joinedAt ? { joinedAt } : {}),
  };
};

const cleanPrincipal = (value: unknown): { kind: string; id: string } | undefined => {
  if (!isObject(value)) return undefined;
  const id = text(value.id);
  if (!id) return undefined;
  return { kind: text(value.kind) ?? "agent", id };
};

const cleanRequest = (value: unknown): HubRequestSummary | undefined => {
  if (!isObject(value)) return undefined;
  const id = text(value.id);
  const requester = cleanPrincipal(value.requester);
  const target = cleanPrincipal(value.target);
  const state = text(value.state);
  if (!id || !requester || !target || !state) return undefined;
  const intent = text(value.intent);
  const stateSource = text(value.stateSource);
  const error = text(value.error);
  const reason = text(value.reason);
  const createdAt = text(value.createdAt);
  const updatedAt = text(value.updatedAt);
  const completedAt = text(value.completedAt);
  return {
    id,
    requester,
    target,
    state,
    ...(intent ? { intent } : {}),
    ...(stateSource ? { stateSource } : {}),
    ...(error ? { error } : {}),
    ...(reason ? { reason } : {}),
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
    ...(completedAt ? { completedAt } : {}),
    ...(isObject(value.metadata) ? { metadata: value.metadata } : {}),
  };
};

const cleanPart = (value: unknown): HubMessagePart | undefined => {
  if (!isObject(value)) return undefined;
  if (value.type === "text") return typeof value.text === "string" ? { type: "text", text: value.text } : undefined;
  if (value.type === "data") return { type: "data", data: value.data };
  if (value.type === "file" || value.type === "artifact") {
    const objectId = text(value.objectId);
    const name = text(value.name);
    const mime = text(value.mime);
    const url = text(value.url);
    const expiresAt = text(value.expiresAt);
    const artifactId = text(value.artifactId);
    const sessionId = text(value.sessionId);
    const title = text(value.title);
    return {
      type: value.type,
      ...(objectId ? { objectId } : {}),
      ...(artifactId ? { artifactId } : {}),
      ...(sessionId ? { sessionId } : {}),
      ...(title ? { title } : {}),
      ...(name ? { name } : {}),
      ...(mime ? { mime } : {}),
      ...(typeof value.size === "number" && Number.isFinite(value.size) ? { size: value.size } : {}),
      ...(url ? { url } : {}),
      ...(expiresAt ? { expiresAt } : {}),
    };
  }
  return undefined;
};

const cleanMessage = (value: unknown): HubMessage | undefined => {
  if (!isObject(value)) return undefined;
  const id = text(value.id);
  const sender = cleanPrincipal(value.sender);
  const kind = text(value.kind);
  const createdAt = text(value.createdAt);
  if (!id || !sender || !kind || !createdAt) return undefined;
  const seq = typeof value.seq === "number" && Number.isFinite(value.seq) ? value.seq : 0;
  const parts = Array.isArray(value.parts)
    ? value.parts.map(cleanPart).filter((part): part is HubMessagePart => Boolean(part))
    : [];
  const requestId = text(value.requestId);
  return {
    seq,
    id,
    threadId: text(value.threadId) ?? "",
    sender,
    kind,
    parts,
    createdAt,
    ...(requestId ? { requestId } : {}),
    ...(isObject(value.metadata) ? { metadata: value.metadata } : {}),
  };
};

/** A hub thread row from the bridge; malformed input is dropped, never guessed at. */
export function cleanThreadSummary(value: unknown): HubThreadSummary | undefined {
  if (!isObject(value)) return undefined;
  const id = text(value.id);
  const createdAt = text(value.createdAt);
  if (!id || !createdAt) return undefined;
  const updatedAt = text(value.updatedAt) ?? createdAt;
  const title = text(value.title);
  const participants = (Array.isArray(value.participants) ? value.participants : [])
    .map(cleanParticipant)
    .filter((participant): participant is HubParticipant => Boolean(participant));
  const latestRequest = cleanRequest(value.latestRequest);
  const metadata = isObject(value.metadata) ? value.metadata : {};
  return {
    id,
    createdAt,
    updatedAt,
    metadata,
    participants,
    ...(title ? { title } : {}),
    ...(latestRequest ? { latestRequest } : {}),
    ...(typeof value.messageCount === "number" && Number.isFinite(value.messageCount) ? { messageCount: value.messageCount } : {}),
    ...(typeof value.lastSeq === "number" || value.lastSeq === null ? { lastSeq: value.lastSeq as number | null } : {}),
  };
}

/** A hub thread detail: the thread summary plus its messages (in sequence order) and requests. */
export function cleanThreadDetail(value: unknown): HubThreadDetail | undefined {
  if (!isObject(value)) return undefined;
  const threadRaw = isObject(value.thread) ? value.thread : value;
  const rawParticipants = Array.isArray(value.participants)
    ? value.participants
    : Array.isArray(threadRaw.participants)
      ? threadRaw.participants
      : [];
  const participants = rawParticipants
    .map(cleanParticipant)
    .filter((participant): participant is HubParticipant => Boolean(participant));
  const messages = (Array.isArray(value.messages) ? value.messages : [])
    .map(cleanMessage)
    .filter((message): message is HubMessage => Boolean(message))
    .sort((a, b) => a.seq - b.seq);
  const requests = (Array.isArray(value.requests) ? value.requests : [])
    .map(cleanRequest)
    .filter((request): request is HubRequestSummary => Boolean(request));
  const latest = requests.at(-1);
  const thread = cleanThreadSummary({ ...threadRaw, participants, ...(latest ? { latestRequest: latest } : {}) });
  if (!thread) return undefined;
  return { thread, participants, messages, requests };
}

const agentName = (id: string, name: string | undefined, agents: Agent[] = []) =>
  agents.find((agent) => agent.id === id)?.name ?? name ?? id;

/** Everyone in the thread except the agent whose page is open. */
export const threadOthers = (thread: HubThreadSummary, agentId: string): HubParticipant[] =>
  thread.participants.filter((participant) => !(participant.kind === "agent" && participant.id === agentId));

/** The title a thread row reads as: its own title, else the purpose, else "with <others>". */
export function threadTitle(thread: HubThreadSummary, agentId: string, agents: Agent[] = []): string {
  const title = thread.title?.trim();
  if (title) return title;
  const purpose = typeof thread.metadata.purpose === "string" ? thread.metadata.purpose.trim() : "";
  if (purpose) return purpose;
  const names = threadOthers(thread, agentId).map((participant) => agentName(participant.id, participant.name, agents));
  return names.length ? `with ${names.join(", ")}` : "conversation";
}

/** The other agent in a two-agent thread; a wider thread has no single counterparty. */
export function threadPeer(thread: HubThreadSummary, agentId: string, agents: Agent[] = []): Session["peer"] | undefined {
  const others = threadOthers(thread, agentId).filter((participant) => participant.kind === "agent");
  if (others.length !== 1) return undefined;
  return { id: others[0].id, name: agentName(others[0].id, others[0].name, agents) };
}

/** A thread that belongs on an agent's page: all participants are agents and one of them is this agent. */
export function isAgentThread(thread: HubThreadSummary, agentId: string): boolean {
  return (
    thread.participants.length >= 2 &&
    thread.participants.every((participant) => participant.kind === "agent") &&
    thread.participants.some((participant) => participant.id === agentId)
  );
}

/** The hub request state the row and header show for a thread. */
export function threadState(thread: HubThreadSummary, detail?: HubThreadDetail): string | undefined {
  return detail?.requests.at(-1)?.state ?? thread.latestRequest?.state;
}

/** The session-shaped row the agent page lists for a hub thread that lives only in the hub. */
export function threadToSession(
  thread: HubThreadSummary,
  agentId: string,
  agents: Agent[] = [],
  asOf = new Date().toISOString(),
): Session {
  const peer = threadPeer(thread, agentId, agents);
  const hubState = thread.latestRequest?.state;
  return {
    id: thread.id,
    title: threadTitle(thread, agentId, agents),
    primary: false,
    acceptsTurns: false,
    surface: "a2a",
    ...(peer ? { peer } : {}),
    origin: "session",
    ...(hubState ? { hubState } : {}),
    items: [],
    artifacts: [],
    approvals: [],
    createdAt: thread.createdAt,
    updatedAt: thread.updatedAt,
    asOf,
  };
}

const attachmentKind = (mime?: string): Attachment["kind"] => {
  const value = (mime ?? "").toLowerCase();
  if (value.startsWith("image/")) return "image";
  if (value.startsWith("video/")) return "video";
  if (value.startsWith("audio/")) return "audio";
  return "file";
};

const senderOf = (sender: { kind: string; id: string }, agents: Agent[] = []): ItemSender => {
  const kind: ItemSender["kind"] = sender.kind === "human" ? "human" : sender.kind === "system" ? "system" : "agent";
  const roster = kind === "agent" ? agents.find((agent) => agent.id === sender.id) : undefined;
  const avatar = roster ? resolveAvatar(roster) : undefined;
  return {
    kind,
    id: sender.id,
    ...(roster ? { name: roster.name } : {}),
    ...(avatar ? { avatar } : {}),
  };
};

const messageToItem = (message: HubMessage, agentId: string, agents: Agent[] = []): SessionItem => {
  const sender = senderOf(message.sender, agents);
  const own = message.sender.kind === "agent" && message.sender.id === agentId;
  const texts: string[] = [];
  const attachments: Attachment[] = [];
  for (const part of message.parts) {
    if (part.type === "text") {
      if (part.text?.trim()) texts.push(part.text);
    } else if (part.type === "data") {
      texts.push(`data: ${JSON.stringify(part.data)}`);
    } else if (part.type === "file" || part.type === "artifact") {
      const isArtifact = part.type === "artifact";
      const title = isArtifact
        ? part.title ?? part.name ?? part.artifactId ?? part.objectId ?? "artifact"
        : part.name ?? part.objectId ?? "file";
      if (part.url) {
        attachments.push({
          id: part.objectId ?? `${message.id}-${attachments.length}`,
          // an HTML artifact opens as an html tab in the content panel through the same attachment path
          kind: attachmentKind(part.mime),
          url: part.url,
          ...(part.mime ? { mime: part.mime } : {}),
          ...(part.size !== undefined ? { size: part.size } : {}),
          title,
        });
      } else {
        texts.push(`${isArtifact ? "artifact" : "file"}: ${title} (unavailable)`);
      }
    }
  }
  return {
    id: message.id,
    role: own ? "assistant" : "user",
    sender,
    text: texts.join("\n\n"),
    ...(attachments.length ? { attachments } : {}),
    at: message.createdAt,
  };
};

/**
 * The read-only transcript session for a hub thread: the selected agent's own lines are assistant
 * lines (left), another agent's line is a user-role line with that sender's identity (right of an
 * a2a session), and file parts become attachments with the signed URL the bridge attached.
 */
export function threadDetailToSession(
  detail: HubThreadDetail,
  agentId: string,
  agents: Agent[] = [],
  asOf = new Date().toISOString(),
): Session {
  const base = threadToSession(detail.thread, agentId, agents, asOf);
  const hubState = threadState(detail.thread, detail);
  return {
    ...base,
    ...(hubState ? { hubState } : {}),
    items: [...detail.messages]
      .sort((a, b) => a.seq - b.seq)
      .map((message) => messageToItem(message, agentId, agents)),
  };
}

/** A loading placeholder for a thread whose row and detail have not arrived yet. */
export function threadPlaceholderSession(threadId: string, asOf = new Date().toISOString()): Session {
  return {
    id: threadId,
    title: "A2A thread",
    primary: false,
    acceptsTurns: false,
    surface: "a2a",
    origin: "session",
    items: [],
    artifacts: [],
    approvals: [],
    createdAt: asOf,
    updatedAt: asOf,
    asOf,
  };
}
