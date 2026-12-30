// Notes to self: the signed-in human's own session-shaped threads, kept by the bridge per principal.
//
// A note is a self-owned record (`surface: "aviary"` in the UI) with no agent, harness, runtime, plugin,
// grant or event stream: its items are the person's own lines, with optional voice/file attachments,
// editable tags and HTML artifacts. The file is a small per-user JSON document (`data/notes.json`,
// 0600): atomic writes via tmp + rename, and unlike preferences a write that fails THROWS, because the
// note is the content, not a cache. Attachment bytes live beside it in `notes-blobs/` (notes-blobs.mjs).
// Reads tolerate a missing or malformed file as empty, and migrate the first `entries` shape to `items`.

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { normaliseTags, validateTags, MAX_TAGS } from "./tags.mjs";
import {
  blobFile,
  newAttachmentId,
  removeBlob,
  removeNoteBlobs,
  writeBlob,
} from "./notes-blobs.mjs";

// import.meta.url is a file URL in the bridge; under a test transform it can be a served URL, so the
// default data directory falls back to the working tree rather than failing at import.
const DATA = (() => {
  try {
    return fileURLToPath(new URL("../data/", import.meta.url));
  } catch {
    return join(process.cwd(), "data");
  }
})();
const STORE = process.env.AVIARY_NOTES ?? join(DATA, "notes.json");

export const NOTE_LIMITS = {
  notesPerUser: 500,
  /** items per note */
  entriesPerNote: 5_000,
  titleChars: 120,
  entryChars: 16_000,
  /** total text one person may store, so a private shelf cannot fill the data volume */
  charsPerUser: 2_000_000,
  /** one attachment: 8 MiB decoded, matching a message's file/voice ceiling */
  attachmentBytes: 8 * 1024 * 1024,
  /** files beside an optional voice note */
  filesPerMessage: 8,
  /** all attachment bytes one person may store */
  blobBytesPerUser: 250 * 1024 * 1024,
  tagsPerNote: MAX_TAGS,
  previewChars: 140,
  derivedTitleChars: 80,
};

/** An error with a status the route can hand back as-is. */
const fail = (status, message) => Object.assign(new Error(message), { status });

const clone = (value) => JSON.parse(JSON.stringify(value));

const isObject = (value) => Boolean(value) && typeof value === "object" && !Array.isArray(value);

const stampOf = (value) => {
  if (typeof value !== "string" || value.length > 64) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};

const isoAt = (now) => new Date(now ?? Date.now()).toISOString();

/** Leading Markdown block marks come off a derived title: "# Plans", "- buy milk", "1. call". */
const BLOCK_MARK = /^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/;

/**
 * What a note is called before it has been renamed: the first non-empty line of its first text entry,
 * stripped of block marks, collapsed to one line and capped so a rail row never becomes a paragraph.
 */
export function deriveTitle(text) {
  const line =
    String(text ?? "")
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find(Boolean) ?? "";
  let clean = line;
  while (BLOCK_MARK.test(clean)) clean = clean.replace(BLOCK_MARK, "").trim();
  clean = clean.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > NOTE_LIMITS.derivedTitleChars
    ? `${clean.slice(0, NOTE_LIMITS.derivedTitleChars - 1)}…`
    : clean;
}

/** A voice-only or file-only first item still names the note. */
function titleFromItem(item) {
  const fromText = deriveTitle(item?.text);
  if (fromText) return fromText;
  const first = item?.attachments?.[0];
  if (!first) return "";
  if (first.kind === "audio" && !first.title) return "Voice note";
  const title = String(first.title ?? "").trim();
  if (!title) return "Attachment";
  return title.length > NOTE_LIMITS.derivedTitleChars
    ? `${title.slice(0, NOTE_LIMITS.derivedTitleChars - 1)}…`
    : title;
}

const SAFE_ATTACHMENT_ID = /^[A-Za-z0-9_-]{1,120}$/;
const ATTACHMENT_KINDS = new Set(["image", "video", "audio", "file"]);

const attachmentUrl = (noteId, attachmentId) =>
  `/api/notes/${encodeURIComponent(noteId)}/attachments/${encodeURIComponent(attachmentId)}`;
const artifactUrl = (noteId, artifactId) =>
  `/api/notes/${encodeURIComponent(noteId)}/artifacts/${encodeURIComponent(artifactId)}`;

const cleanAttachment = (noteId, value) => {
  if (!isObject(value)) return undefined;
  if (typeof value.id !== "string" || !SAFE_ATTACHMENT_ID.test(value.id)) return undefined;
  if (typeof value.kind !== "string" || !ATTACHMENT_KINDS.has(value.kind)) return undefined;
  const out = {
    id: value.id,
    kind: value.kind,
    url: attachmentUrl(noteId, value.id),
  };
  const mime = cleanMime(value.mime, undefined);
  if (mime) out.mime = mime;
  if (typeof value.title === "string" && value.title.trim()) out.title = value.title.trim().slice(0, 200);
  if (typeof value.alt === "string" && value.alt.trim()) out.alt = value.alt.trim().slice(0, 200);
  if (typeof value.durationMs === "number" && Number.isFinite(value.durationMs) && value.durationMs >= 0) {
    out.durationMs = Math.round(value.durationMs);
  }
  if (typeof value.size === "number" && Number.isFinite(value.size) && value.size >= 0) out.size = Math.round(value.size);
  if (typeof value.artifact === "string" && SAFE_ATTACHMENT_ID.test(value.artifact)) out.artifact = value.artifact;
  return out;
};

const cleanArtifact = (noteId, value) => {
  if (!isObject(value)) return undefined;
  if (typeof value.id !== "string" || !SAFE_ATTACHMENT_ID.test(value.id)) return undefined;
  if (value.kind !== "html") return undefined;
  const title = typeof value.title === "string" && value.title.trim() ? value.title.trim().slice(0, 200) : "artifact";
  return { id: value.id, kind: "html", title, url: artifactUrl(noteId, value.id) };
};

const cleanItem = (noteId, value) => {
  if (!isObject(value)) return undefined;
  if (typeof value.id !== "string" || value.id.length === 0 || value.id.length > 200) return undefined;
  if (typeof value.text !== "string" || value.text.length > NOTE_LIMITS.entryChars) return undefined;
  const at = stampOf(value.at);
  if (!at) return undefined;
  const attachments = [];
  if (Array.isArray(value.attachments)) {
    for (const entry of value.attachments) {
      const clean = cleanAttachment(noteId, entry);
      if (clean) attachments.push(clean);
    }
  }
  return {
    id: value.id,
    // notes are written only by their owner; every item is that person's line
    role: "user",
    text: value.text,
    at,
    ...(attachments.length ? { attachments } : {}),
  };
};

const cleanNote = (value) => {
  if (!isObject(value)) return undefined;
  if (typeof value.id !== "string" || value.id.length === 0 || value.id.length > 200) return undefined;
  // the first release stored `entries`; treat it as the same list and save it back as `items`
  const rawItems = Array.isArray(value.items)
    ? value.items
    : Array.isArray(value.entries)
      ? value.entries
      : undefined;
  if (!rawItems || rawItems.length > NOTE_LIMITS.entriesPerNote) return undefined;
  const items = [];
  for (const raw of rawItems) {
    const item = cleanItem(value.id, raw);
    if (item) items.push(item);
  }
  const createdAt = stampOf(value.createdAt);
  const updatedAt = stampOf(value.updatedAt) ?? createdAt;
  if (!createdAt || !updatedAt) return undefined;
  const title = typeof value.title === "string" && value.title.length <= NOTE_LIMITS.titleChars ? value.title : "";
  const tags = normaliseTags(value.tags);
  const artifacts = [];
  if (Array.isArray(value.artifacts)) {
    for (const raw of value.artifacts) {
      const clean = cleanArtifact(value.id, raw);
      if (clean) artifacts.push(clean);
    }
  }
  return {
    id: value.id,
    title,
    items,
    ...(tags.length ? { tags } : {}),
    ...(artifacts.length ? { artifacts } : {}),
    ...(value.closed === true ? { closed: true } : {}),
    createdAt,
    updatedAt,
  };
};

const readAll = () => {
  try {
    const value = JSON.parse(readFileSync(STORE, "utf8"));
    return isObject(value) ? value : {};
  } catch {
    return {};
  }
};

const notesOf = (all, userId) => {
  const bucket = all[userId];
  if (!isObject(bucket) || !Array.isArray(bucket.notes)) return [];
  return bucket.notes.map(cleanNote).filter(Boolean);
};

/** Persist atomically at 0600. A failure throws: a note that did not land must not look saved. */
const persist = (all) => {
  try {
    mkdirSync(dirname(STORE), { recursive: true });
    const tmp = `${STORE}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(all, null, 2), { mode: 0o600 });
    renameSync(tmp, STORE);
  } catch (error) {
    throw fail(500, `could not save the note — ${String(error?.message ?? error)}`);
  }
};

/** Read-modify-write one person's list; `change` receives the notes array and mutates it. */
const withNotes = (userId, change) => {
  const all = readAll();
  const notes = notesOf(all, userId);
  const result = change(notes);
  const bucket = isObject(all[userId]) ? all[userId] : {};
  all[userId] = { ...bucket, notes };
  persist(all);
  return result;
};

const findIndex = (notes, id) => {
  const index = notes.findIndex((note) => note.id === id);
  if (index < 0) throw fail(404, "no such note");
  return index;
};

const previewOf = (note) => {
  const last = note.items[note.items.length - 1];
  if (!last) return undefined;
  const text = last.text.replace(/\s+/g, " ").trim();
  const attachment = last.attachments?.[0];
  const fallback = attachment
    ? attachment.title || (attachment.kind === "audio" ? "Voice message" : "")
    : "";
  const clean = text || fallback;
  if (!clean) return undefined;
  return clean.length > NOTE_LIMITS.previewChars
    ? `${clean.slice(0, NOTE_LIMITS.previewChars - 1)}…`
    : clean;
};

export const summaryOf = (note) => {
  const preview = previewOf(note);
  return {
    id: note.id,
    title: note.title,
    ...(preview ? { preview } : {}),
    entryCount: note.items.length,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    ...(note.tags?.length ? { tags: note.tags } : {}),
    ...(note.closed === true ? { closed: true } : {}),
  };
};

/** This person's notes, newest activity first, without their items. */
export function listNotes(userId) {
  return notesOf(readAll(), userId)
    .map(summaryOf)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** One note, or undefined when it does not exist or belongs to someone else. */
export function getNote(userId, id) {
  if (typeof id !== "string" || !id) return undefined;
  const note = notesOf(readAll(), userId).find((item) => item.id === id);
  return note ? clone(note) : undefined;
}

/** Start an empty note for this person. */
export function createNote(userId, now) {
  return withNotes(userId, (notes) => {
    if (notes.length >= NOTE_LIMITS.notesPerUser) {
      throw fail(409, `you can keep at most ${NOTE_LIMITS.notesPerUser} notes`);
    }
    const at = isoAt(now);
    const note = { id: `note_${randomUUID()}`, title: "", items: [], createdAt: at, updatedAt: at };
    notes.push(note);
    return clone(note);
  });
}

const cleanMime = (value, fallback = "application/octet-stream") => {
  if (typeof value !== "string") return fallback;
  const mime = value.split(";")[0].trim().toLowerCase();
  if (!mime || mime.length > 120) return fallback;
  if (!/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime)) return fallback;
  return mime;
};

const safeTitle = (value, fallback = "file") => {
  const base = typeof value === "string" ? value.split(/[\\/]/).pop() ?? "" : "";
  const clean = base.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200);
  return clean || fallback;
};

const fileKindOf = (mime) => {
  if (mime.startsWith("image/") && mime !== "image/svg+xml") return "image";
  if (mime.startsWith("audio/")) return "audio";
  if (mime.startsWith("video/")) return "video";
  return "file";
};

const looksHtml = (mime, name) =>
  mime === "text/html" || mime === "application/xhtml+xml" || /\.(html?|xhtml)$/i.test(name ?? "");

const decodeBase64 = (value, label = "attachment") => {
  if (typeof value !== "string") throw fail(400, `${label} data must be base64 text`);
  const clean = value.replace(/\s+/g, "");
  if (!clean || clean.length % 4 === 1 || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) {
    throw fail(400, `${label} data is not valid base64`);
  }
  const bytes = Buffer.from(clean, "base64");
  if (!bytes.length) throw fail(400, `${label} is empty`);
  return bytes;
};

const mib = (bytes) => `${Math.round(bytes / (1024 * 1024))} MiB`;

const textUsedBy = (notes) =>
  notes.reduce((sum, note) => sum + note.items.reduce((total, item) => total + item.text.length, 0), 0);

const bytesUsedBy = (notes) =>
  notes.reduce(
    (sum, note) =>
      sum +
      note.items.reduce(
        (total, item) => total + (item.attachments ?? []).reduce((all, attachment) => all + (attachment.size ?? 0), 0),
        0,
      ),
    0,
  );

/**
 * Append one item to a note: text, an optional voice message and/or files (same wire shape as a
 * session message). Writes the blobs first, updates the note atomically, and removes the fresh blobs
 * again if the note could not be saved. HTML files also register a note artifact.
 */
export function appendItem(userId, id, input, now) {
  if (!isObject(input)) throw fail(400, "expected a note message");
  const text = input.text === undefined ? "" : input.text;
  if (typeof text !== "string") throw fail(400, "note text must be a string");
  if (text.length > NOTE_LIMITS.entryChars) {
    throw fail(413, `a note entry can be at most ${NOTE_LIMITS.entryChars} characters`);
  }
  const hasAudio = input.audio !== undefined && input.audio !== null;
  const rawFiles = input.files === undefined || input.files === null ? [] : input.files;
  if (!Array.isArray(rawFiles)) throw fail(400, "files must be a list");
  if (rawFiles.length > NOTE_LIMITS.filesPerMessage) {
    throw fail(400, `at most ${NOTE_LIMITS.filesPerMessage} files per message`);
  }
  if (!text.trim() && !hasAudio && rawFiles.length === 0) {
    throw fail(400, "a note entry cannot be empty");
  }

  let audio;
  if (hasAudio) {
    if (!isObject(input.audio)) throw fail(400, "audio must be an object");
    const mime = cleanMime(input.audio.mime, "audio/webm");
    if (!mime.startsWith("audio/")) throw fail(400, "audio must have an audio mime type");
    const bytes = decodeBase64(input.audio.data, "audio");
    if (bytes.length > NOTE_LIMITS.attachmentBytes) {
      throw fail(413, `an attachment can be at most ${mib(NOTE_LIMITS.attachmentBytes)}`);
    }
    const duration = Number(input.audio.durationMs);
    audio = { mime, bytes, durationMs: Number.isFinite(duration) && duration >= 0 ? Math.round(duration) : undefined };
  }

  const files = rawFiles.map((file, index) => {
    if (!isObject(file)) throw fail(400, "each file must be an object");
    const name = safeTitle(file.name, `file-${index + 1}`);
    const mime = cleanMime(file.mime, "application/octet-stream");
    const bytes = decodeBase64(file.data, name);
    if (bytes.length > NOTE_LIMITS.attachmentBytes) {
      throw fail(413, `an attachment can be at most ${mib(NOTE_LIMITS.attachmentBytes)}`);
    }
    return { name, mime, bytes };
  });

  const all = readAll();
  const notes = notesOf(all, userId);
  const note = notes[findIndex(notes, id)];
  if (note.items.length >= NOTE_LIMITS.entriesPerNote) {
    throw fail(409, `this note is full (${NOTE_LIMITS.entriesPerNote} entries)`);
  }
  if (textUsedBy(notes) + text.length > NOTE_LIMITS.charsPerUser) {
    throw fail(409, `you have reached the notes storage limit (${NOTE_LIMITS.charsPerUser} characters)`);
  }
  const incoming = (audio?.bytes.length ?? 0) + files.reduce((sum, file) => sum + file.bytes.length, 0);
  if (bytesUsedBy(notes) + incoming > NOTE_LIMITS.blobBytesPerUser) {
    throw fail(409, `you have reached the notes attachment storage limit (${mib(NOTE_LIMITS.blobBytesPerUser)})`);
  }

  const at = isoAt(now);
  const item = { id: `entry_${randomUUID()}`, role: "user", text, at };
  const attachments = [];
  const artifacts = [];
  const written = [];
  try {
    if (audio) {
      const attachmentId = newAttachmentId();
      written.push(attachmentId);
      writeBlob(userId, note.id, attachmentId, audio.bytes);
      attachments.push({
        id: attachmentId,
        kind: "audio",
        url: attachmentUrl(note.id, attachmentId),
        mime: audio.mime,
        ...(audio.durationMs !== undefined ? { durationMs: audio.durationMs } : {}),
        size: audio.bytes.length,
      });
    }
    for (const file of files) {
      const attachmentId = newAttachmentId();
      written.push(attachmentId);
      writeBlob(userId, note.id, attachmentId, file.bytes);
      const attachment = {
        id: attachmentId,
        kind: fileKindOf(file.mime),
        url: attachmentUrl(note.id, attachmentId),
        title: file.name,
        mime: file.mime,
        size: file.bytes.length,
      };
      if (looksHtml(file.mime, file.name)) {
        artifacts.push({ id: attachmentId, kind: "html", title: file.name, url: artifactUrl(note.id, attachmentId) });
        attachment.artifact = attachmentId;
      }
      attachments.push(attachment);
    }
    if (attachments.length) item.attachments = attachments;
    note.items.push(item);
    if (artifacts.length) note.artifacts = [...(note.artifacts ?? []), ...artifacts];
    note.updatedAt = at;
    if (!note.title) note.title = titleFromItem(item);
    const bucket = isObject(all[userId]) ? all[userId] : {};
    all[userId] = { ...bucket, notes };
    persist(all);
    return clone(note);
  } catch (error) {
    for (const attachmentId of written) removeBlob(userId, note.id, attachmentId);
    throw error;
  }
}

const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

/** Rename a note and/or replace its tags; an empty title restores the derived one. */
export function updateNote(userId, id, patch, now) {
  if (!isObject(patch)) throw fail(400, "expected a note update");
  const wantsTitle = hasOwn(patch, "title");
  const wantsTags = hasOwn(patch, "tags");
  if (!wantsTitle && !wantsTags) throw fail(400, "nothing to update");

  let nextTitle;
  if (wantsTitle) {
    if (typeof patch.title !== "string") throw fail(400, "note title must be a string");
    nextTitle = patch.title.trim();
    if (nextTitle.length > NOTE_LIMITS.titleChars) {
      throw fail(400, `a note title can be at most ${NOTE_LIMITS.titleChars} characters`);
    }
  }
  let nextTags;
  if (wantsTags) {
    const checked = validateTags(patch.tags);
    if (checked.error) throw fail(400, checked.error);
    nextTags = checked.tags;
  }

  return withNotes(userId, (notes) => {
    const note = notes[findIndex(notes, id)];
    if (wantsTitle) note.title = nextTitle || titleFromItem(note.items[0]);
    if (wantsTags) {
      if (nextTags.length) note.tags = nextTags;
      else delete note.tags;
    }
    note.updatedAt = isoAt(now);
    return clone(note);
  });
}

/** Close or reopen a note for Aviary's rail: visibility, not deletion, and reversible. */
export function setNoteClosed(userId, id, closed) {
  return withNotes(userId, (notes) => {
    const note = notes[findIndex(notes, id)];
    if (closed) note.closed = true;
    else delete note.closed;
    return clone(note);
  });
}

/** Remove one of this person's notes and its attachment bytes; false when there is nothing of theirs. */
export function deleteNote(userId, id) {
  const all = readAll();
  const notes = notesOf(all, userId);
  const index = notes.findIndex((note) => note.id === id);
  if (index < 0) return false;
  notes.splice(index, 1);
  const bucket = isObject(all[userId]) ? all[userId] : {};
  all[userId] = { ...bucket, notes };
  persist(all);
  removeNoteBlobs(userId, id);
  return true;
}

/** Delete every note and attachment this person owns (when the admin removes the person). */
export function removeUserNotes(userId) {
  const all = readAll();
  if (!Object.prototype.hasOwnProperty.call(all, userId)) return false;
  const notes = notesOf(all, userId);
  delete all[userId];
  persist(all);
  for (const note of notes) removeNoteBlobs(userId, note.id);
  return true;
}

/** Resolve one attachment of an owned note to its blob and metadata, or undefined. */
export function readAttachment(userId, noteId, attachmentId) {
  const note = getNote(userId, noteId);
  if (!note) return undefined;
  for (const item of note.items) {
    for (const attachment of item.attachments ?? []) {
      if (attachment.id !== attachmentId) continue;
      const file = blobFile(userId, noteId, attachmentId);
      if (!file) return undefined;
      return {
        path: file.path,
        size: file.size,
        /** an HTML attachment is served through the artifact route as text/plain */
        plain: (note.artifacts ?? []).some((artifact) => artifact.id === attachmentId),
        mime: attachment.mime ?? "application/octet-stream",
        title: attachment.title,
      };
    }
  }
  return undefined;
}

/** Resolve one HTML artifact of an owned note to its blob, always as text so it cannot execute here. */
export function readArtifact(userId, noteId, artifactId) {
  const note = getNote(userId, noteId);
  if (!note) return undefined;
  const artifact = (note.artifacts ?? []).find((item) => item.id === artifactId);
  if (!artifact) return undefined;
  const file = blobFile(userId, noteId, artifactId);
  if (!file) return undefined;
  return { path: file.path, size: file.size, plain: true, mime: "text/plain; charset=utf-8", title: artifact.title };
}
