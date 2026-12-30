// Standard A2A edge: AgentCard, JSON-RPC message/send and tasks/get mapped onto the Aviary hub.
//
// External peers speak the open A2A protocol; the hub still owns authorization (the peer is a
// principal in the sharing matrix), the durable request, retries and audit. Internal plugins use the
// adapter contract in docs/AVIARY-MESSAGES.md over the runtime channel, not this wire.

export class A2AProtocolError extends Error {
  constructor(message, code = -32602) {
    super(message);
    this.name = "A2AProtocolError";
    this.jsonrpcCode = code;
  }
}

// A request the target's runtime has taken but not begun is still SUBMITTED: WORKING says an agent
// is on it, and that is only true once it reports `started`.
const TASK_STATE = {
  queued: "TASK_STATE_SUBMITTED",
  accepted: "TASK_STATE_SUBMITTED",
  delivered: "TASK_STATE_SUBMITTED",
  started: "TASK_STATE_WORKING",
  progress: "TASK_STATE_WORKING",
  completed: "TASK_STATE_COMPLETED",
  failed: "TASK_STATE_FAILED",
  cancelled: "TASK_STATE_CANCELED",
  expired: "TASK_STATE_FAILED",
  rejected: "TASK_STATE_REJECTED",
};

export function buildAgentCard({ agentId, agentName, publicUrl, skills = [], description }) {
  const base = String(publicUrl ?? "").replace(/\/$/, "");
  // The /api/* prefix is the public edge path routed to the bridge by CloudFront; the origin also
  // accepts the shorter /a2a/<agent> alias for direct/local use.
  const url = `${base}/api/a2a/edge/${encodeURIComponent(agentId)}`;
  return {
    name: agentName || agentId,
    description: description || `${agentName || agentId} via the Aviary communication hub`,
    version: "1.0.0",
    supportedInterfaces: [{ url, protocolBinding: "JSONRPC" }],
    capabilities: { streaming: false, pushNotifications: false },
    defaultInputModes: ["text/plain", "application/json"],
    defaultOutputModes: ["text/plain", "application/json"],
    securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: "bearer" } } },
    securityRequirements: [{ schemes: { bearer: [] } }],
    skills: skills.map((skill) =>
      typeof skill === "string"
        ? { id: skill, name: skill, description: skill, tags: [] }
        : {
            id: String(skill?.id ?? skill?.name ?? "skill"),
            name: String(skill?.name ?? skill?.id ?? "skill"),
            description: String(skill?.description ?? ""),
            tags: Array.isArray(skill?.tags) ? skill.tags : [],
          },
    ),
  };
}

/**
 * Decode standard A2A `message/send` params into the hub's submit body. The sender identity comes
 * from the authenticated peer, never from the message. Only text and data parts are accepted at
 * this edge for now; a file part is refused instead of silently dropped.
 */
export function decodeStandardSend(params, { peerId } = {}) {
  const message = params?.message;
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    throw new A2AProtocolError("a2a params require a message object");
  }
  const messageId = typeof message.messageId === "string" ? message.messageId.trim() : "";
  if (!messageId || messageId.length > 160) {
    throw new A2AProtocolError("a2a message requires a bounded messageId");
  }
  const role = message.role;
  if (!["ROLE_AGENT", "ROLE_USER", "agent", "user"].includes(role)) {
    throw new A2AProtocolError("a2a message role must be ROLE_AGENT or ROLE_USER");
  }
  const parts = Array.isArray(message.parts) ? message.parts : [];
  if (parts.length === 0) throw new A2AProtocolError("a2a message requires at least one part");

  let text = "";
  let data;
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    if (typeof part.text === "string") {
      text += `${text ? "\n" : ""}${part.text}`;
      continue;
    }
    if (part.data !== undefined) {
      if (data === undefined) data = part.data;
      else if (Array.isArray(data)) data.push(part.data);
      else data = [data, part.data];
      continue;
    }
    if (part.file !== undefined) {
      throw new A2AProtocolError("file parts are not accepted on the standard edge yet", -32001);
    }
    throw new A2AProtocolError("unsupported a2a message part");
  }
  if (!text.trim() && data === undefined) throw new A2AProtocolError("a2a message part has no text or data");

  const metadata = message.metadata && typeof message.metadata === "object" && !Array.isArray(message.metadata) ? message.metadata : {};
  const contextId =
    typeof message.contextId === "string" && message.contextId.trim()
      ? message.contextId.trim()
      : typeof metadata.contextId === "string" && metadata.contextId.trim()
        ? metadata.contextId.trim()
        : undefined;
  const clientId = typeof metadata.clientId === "string" && metadata.clientId.trim() ? metadata.clientId.trim() : messageId;
  const body = {
    clientId,
    ...(text.trim() ? { text } : {}),
    ...(data !== undefined ? { data } : {}),
    ...(typeof metadata.intent === "string" && metadata.intent.trim() ? { intent: metadata.intent.trim() } : {}),
    ...(Array.isArray(metadata.topics) ? { topics: metadata.topics } : {}),
    ...(contextId ? { threadId: contextId } : {}),
    metadata: { ...metadata, protocol: "a2a-standard", ...(peerId ? { peerId } : {}) },
  };
  return { body, messageId, contextId };
}

/** A file as the standard returns it: the short-lived signed URL the hub attaches when it is read. */
const filePart = (part) => ({
  file: {
    uri: typeof part.url === "string" ? part.url : `/api/files/${encodeURIComponent(part.objectId ?? "")}`,
    ...(part.mime ? { mimeType: part.mime } : {}),
  },
});

const standardParts = (parts) =>
  (Array.isArray(parts) ? parts : []).map((part) => {
    if (part?.type === "text") return { text: String(part.text ?? "") };
    if (part?.type === "data") return { data: part.data };
    if (part?.type === "file" || part?.type === "artifact") return filePart(part);
    return { text: "" };
  });

/** Map a hub request (plus its messages) to a standard A2A Task. */
export function taskOf(detail, request = detail?.request) {
  const r = request ?? detail?.request ?? detail;
  const messages = Array.isArray(detail?.messages) ? detail.messages : [];
  const result = messages.find((message) => message.kind === "result" || message.kind === "error");
  const artifacts = [];
  if (result) {
    const textParts = result.parts.filter((part) => part.type === "text").map((part) => part.text);
    if (textParts.length > 0) {
      artifacts.push({
        artifactId: `${r.id}-result`,
        name: "result",
        parts: [{ text: textParts.join("\n") }],
      });
    }
    for (const part of result.parts.filter((item) => item.type === "file" || item.type === "artifact")) {
      artifacts.push({
        artifactId: `${r.id}-${part.artifactId ?? part.objectId}`,
        name: part.title ?? part.name ?? part.objectId,
        parts: [filePart(part)],
      });
    }
  }
  const statusMessage = result
    ? {
        messageId: result.id,
        role: "ROLE_AGENT",
        parts: standardParts(result.parts),
        ...(r.threadId ? { contextId: r.threadId } : {}),
      }
    : undefined;
  return {
    id: r.id,
    contextId: r.threadId,
    status: {
      state: TASK_STATE[r.state] ?? "TASK_STATE_WORKING",
      timestamp: r.stateAt ?? r.updatedAt,
      ...(statusMessage ? { message: statusMessage } : {}),
    },
    ...(r.state === "completed" && statusMessage ? { history: [statusMessage] } : {}),
    ...(artifacts.length ? { artifacts } : {}),
    metadata: {
      "aviary:state": r.state,
      "aviary:threadId": r.threadId,
      "aviary:provenance": r.provenance,
      ...(r.reason ? { "aviary:reason": r.reason } : {}),
    },
  };
}
