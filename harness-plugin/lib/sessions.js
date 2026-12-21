// The mapping: DSH's live session → Aviary's canonical Session and SessionItem. Every field here is
// read defensively — a host payload that grows or loses a field must degrade the window, never throw.

const MAX_ITEMS = 160;
const MAX_TEXT = 4000;
const KEEP_TURNS = 3;

const iso = (value, fallback = Date.now()) => {
  if (typeof value === "number" && Number.isFinite(value)) return new Date(value).toISOString();
  if (typeof value === "string") {
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return new Date(fallback).toISOString();
};

/**
 * Only `source.kind === "user"` is the human's; every other kind is context the harness injected —
 * instructions, runtime snapshot, skill catalog, time, compaction checkpoints (`compact-checkpoint`,
 * measured live 2026-12-08) and whatever comes next. A positive rule, so a new injected kind cannot
 * slip through. No `source` at all is kept: older events may not carry one.
 */
/** A validated sender carried by a message's source; unknown shapes are ignored, never invented. */
export function normaliseSender(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  if (!["human", "agent", "system"].includes(value.kind)) return undefined;
  const id = typeof value.id === "string" ? value.id.trim().slice(0, 128) : "";
  if (!id) return undefined;
  const name = typeof value.name === "string" && value.name.trim() ? value.name.trim().slice(0, 120) : undefined;
  const rawAvatar = value.avatar && typeof value.avatar === "object" && !Array.isArray(value.avatar) ? value.avatar : undefined;
  const avatar = rawAvatar
    ? {
        ...(Number.isInteger(rawAvatar.hue) && rawAvatar.hue >= 0 && rawAvatar.hue < 360 ? { hue: rawAvatar.hue } : {}),
        ...(typeof rawAvatar.initials === "string" && rawAvatar.initials ? { initials: rawAvatar.initials.slice(0, 4) } : {}),
        ...(typeof rawAvatar.image === "string" && rawAvatar.image ? { image: rawAvatar.image.slice(0, 2000) } : {}),
      }
    : undefined;
  return {
    kind: value.kind,
    id,
    ...(name ? { name } : {}),
    ...(avatar && Object.keys(avatar).length ? { avatar } : {}),
  };
}

export const isHumanMessage = (data) => {
  const kind = data?.source?.kind;
  return kind === undefined || kind === "user";
};

export const clamp = (text, max = MAX_TEXT) => {
  const s = typeof text === "string" ? text : "";
  return s.length <= max ? s : `${s.slice(0, max)}\n… (${s.length - max} more characters)`;
};

/** Text parts of a content array (or a plain string), reasoning excluded. */
export function textOf(content) {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .filter((part) => part && part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n")
    .trim();
}

/** A tool call as one line: the command when there is one, else the description, else the name. */
export function toolSummary(name, rawArgs) {
  let args = rawArgs;
  if (typeof rawArgs === "string") {
    try {
      args = JSON.parse(rawArgs);
    } catch {
      return clamp(rawArgs, 160);
    }
  }
  const a = args && typeof args === "object" ? args : {};
  for (const key of ["command", "cmd", "path", "url", "query", "pattern"]) {
    if (typeof a[key] === "string" && a[key].trim()) return clamp(a[key].trim().split("\n")[0], 160);
  }
  return clamp(String(a.description ?? name ?? ""), 160);
}

/**
 * Events → items. Same shape the DSH log projection produces, so switching a runtime from `file` to
 * `plugin` is invisible to the UI (the parity test compares the two).
 */
/**
 * The attachment a content part becomes, if any. A host may call a video a `file` with a video mime;
 * the window still needs to know it can play it, so the mime is the deciding fact in that case.
 */
export function attachmentKind(part) {
  if (!part || typeof part !== "object") return undefined;
  if (part.type === "ui") return typeof part.html === "string" ? "ui" : undefined;
  // a panel-placed file leaves a link in the timeline: a file row, not an inline image
  if (part.type === "link") return "file";
  const mime = String(part.mimeType ?? part.mime ?? "").toLowerCase();
  if (part.type === "image") return "image";
  if (part.type === "audio") return "audio";
  if (part.type === "video") return "video";
  if (part.type === "file") {
    if (mime.startsWith("video/")) return "video";
    if (mime.startsWith("audio/")) return "audio";
    if (mime.startsWith("image/")) return "image";
    return "file";
  }
  return undefined;
}

/**
 * What an item carries besides text. Images, video, voice notes and files are *pointers*: the bytes
 * stay with the harness and the client asks this plugin for them. UI payloads travel inline, capped.
 */
export function attachmentsOf(sessionId, seq, content) {
  const out = [];
  if (!Array.isArray(content)) return out;
  content.forEach((part, index) => {
    const kind = attachmentKind(part);
    if (!kind) return;
    const id = `${seq}-${index}`;
    if (kind === "ui") {
      out.push({ id, kind, url: "", html: part.html.slice(0, 200_000), title: part.title });
      return;
    }
    out.push({
      id,
      kind,
      url: `/attachments/${encodeURIComponent(sessionId)}/${id}`,
      mime: part.mimeType ?? part.mime,
      alt: part.alt ?? part.name,
      title: part.name ?? part.title,
      durationMs: typeof part.durationMs === "number" ? part.durationMs : undefined,
      ...(typeof part.artifact === "string" ? { artifact: part.artifact } : {}),
    });
  });
  return out;
}

/** A content part this projection turns into an attachment row (image, video, file, audio, inline UI). */
const carries = (content) =>
  Array.isArray(content) && content.some((part) => attachmentKind(part) !== undefined);

/**
 * A message's uploaded files are bytes the plugin wrote for its agent, not content the model saw. They
 * are merged into the human event only for projection, so the window shows what was attached without
 * putting an unsupported part into the session history (the audio lesson, SPEC §4.2.3).
 */
export function withUploads(events, uploads) {
  if (!uploads || uploads.size === 0) return events;
  return events.map((event) => {
    if (event?.type !== "user/message") return event;
    const id = event.data?.id;
    const files = id === undefined ? undefined : uploads.get(String(id));
    if (!files?.length) return event;
    const content = Array.isArray(event.data?.content) ? event.data.content : [];
    return {
      ...event,
      data: {
        ...event.data,
        content: [
          ...content,
          ...files.map((file) => ({
            // the window's kind is the mime's; the model still sees only the pointer text
            type: file.kind === "image" ? "image" : "file",
            path: file.path,
            mimeType: file.mime,
            name: file.name,
          })),
        ],
      },
    };
  });
}

/** Would this event become a row? A cursor whose page holds no conversation must not be offered. */
const yieldsItem = (event) =>
  Boolean(
    (event?.type === "user/message" && isHumanMessage(event.data) && (textOf(event.data?.content) || carries(event.data?.content))) ||
      (event?.type === "assistant/message" &&
        (textOf(event.data?.message?.content ?? event.data?.content) || carries(event.data?.message?.content ?? event.data?.content))) ||
      event?.type === "tool/call" ||
      event?.type === "tool/result",
  );

/** The last turn's failure, when the log's tail is that turn. A newer start or a successful end clears it. */
export function lastErrorOf(events) {
  let lastError;
  let running = false;
  for (const event of events) {
    if (event?.type === "turn/start") {
      running = true;
      lastError = undefined;
      continue;
    }
    if (event?.type !== "turn/end") continue;
    running = false;
    const reason = event.data?.reason;
    const failure = reason?.kind === "error" ? reason.error : undefined;
    if (!failure || typeof failure.message !== "string" || !failure.message.trim()) {
      lastError = undefined;
      continue;
    }
    lastError = {
      message: failure.message,
      ...(typeof event.time === "number" ? { at: iso(event.time) } : {}),
      ...(typeof failure.code === "string" ? { code: failure.code } : {}),
      ...(typeof event.data?.turn === "number" ? { turn: event.data.turn } : {}),
    };
  }
  return running ? undefined : lastError;
}

export function projectEvents(events, sessionId = "", { before } = {}) {
  // paging: `before` is the seq of the oldest line the client has; this page ends just before it
  const scoped = before === undefined ? events : events.filter((event) => typeof event?.seq === "number" && event.seq < before);
  const items = [];
  let title;
  for (const event of scoped) {
    if (!event || typeof event !== "object") continue;
    const at = iso(event.time);
    const data = event.data ?? {};
    if (event.type === "session/title" && data.title) title = String(data.title);
    else if (event.type === "user/message") {
      if (!isHumanMessage(data)) continue;
      const text = textOf(data.content);
      const attachments = attachmentsOf(sessionId, event.seq, data.content);
      if (text || attachments.length > 0) {
        const sender = normaliseSender(data?.source?.sender);
        items.push({
          id: `u-${event.seq}`,
          role: "user",
          text: clamp(text),
          at,
          ...(sender ? { sender } : {}),
          ...(attachments.length ? { attachments } : {}),
        });
      }
    } else if (event.type === "assistant/message") {
      const content = data.message?.content ?? data.content;
      const text = textOf(content);
      const attachments = attachmentsOf(sessionId, event.seq, content);
      if (text || attachments.length > 0) items.push({ id: `a-${event.seq}`, role: "assistant", text: clamp(text), at, ...(attachments.length ? { attachments } : {}) });
    } else if (event.type === "tool/call") {
      items.push({
        id: `tc-${event.seq}`,
        role: "tool",
        text: "",
        at,
        tool: { name: data.name ?? "tool", state: "start", summary: toolSummary(data.name, data.arguments) },
      });
    } else if (event.type === "tool/result") {
      const text = textOf(data.message?.content ?? data.content);
      const last = text.split("\n").filter(Boolean).slice(-1)[0] ?? "";
      items.push({
        id: `tr-${event.seq}`,
        role: "tool",
        text: clamp(text),
        at,
        tool: { name: "result", state: "end", summary: last ? clamp(last, 160) : "no output" },
      });
    }
  }
  const seqOf = (item) => {
    const n = Number(String(item.id).split("-").pop());
    return Number.isFinite(n) ? n : undefined;
  };
  const seqs = windowItems(items).map(seqOf).filter((n) => n !== undefined);
  const cursor = seqs.length ? String(Math.min(...seqs)) : undefined;
  const hasMore = cursor !== undefined && scoped.some((event) => typeof event.seq === "number" && event.seq < Number(cursor) && yieldsItem(event));
  // a paged read is history; the failure belongs to the live page only
  const lastError = before === undefined ? lastErrorOf(scoped) : undefined;
  return { items: windowItems(items), title, ...(cursor !== undefined ? { cursor } : {}), ...(lastError ? { lastError } : {}), hasMore };
}

/** Last few turns, a bounded number of tool rows, a bounded item count. */
export function windowItems(items) {
  let trimmed = items.slice(-MAX_ITEMS);
  let excess = trimmed.filter((item) => item.role === "tool").length - 24;
  if (excess > 0) {
    trimmed = trimmed.filter((item) => {
      if (excess > 0 && item.role === "tool") {
        excess -= 1;
        return false;
      }
      return true;
    });
  }
  return trimmed;
}

export { KEEP_TURNS, MAX_ITEMS };
