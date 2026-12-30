// Notes to self: the human's own session-shaped threads, kept by the bridge under their principal.
// These helpers are the client's reading of the store's shapes — defensive, because a note comes over
// the network — and the small rules the rail, the session view and the content panel share: title
// fallback, newest first, the note's own preference/scope key, and the Session view it renders through.

import type { Artifact, Attachment, Note, NoteItem, NoteSummary, Session, SessionParty } from "../types";
import { normaliseTags } from "./tags";

/** Keep in step with server/notes-store.mjs: a field past its cap is a refusal, never a silent cut. */
export const NOTE_TITLE_MAX = 120;
export const NOTE_ENTRY_MAX = 16_000;

/**
 * The scope key a note uses for everything that is per-session and per-user: drafts, content-panel
 * tabs, the colour pick, and sensitivity overrides. It follows the `runtime|session` shape the privacy
 * helpers build, with a runtime name no fleet agent can have, so a note can never collide with one.
 */
export const NOTE_RUNTIME_KEY = "note:notes";
export const noteScope = (noteId: string) => `${NOTE_RUNTIME_KEY}|${noteId}`;

const cleanAttachment = (value: unknown): Attachment | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const attachment = value as Partial<Attachment>;
  if (typeof attachment.id !== "string" || !attachment.id) return undefined;
  if (!["image", "video", "audio", "file", "ui"].includes(String(attachment.kind))) return undefined;
  if (typeof attachment.url !== "string" || !attachment.url) return undefined;
  return {
    id: attachment.id,
    kind: attachment.kind as Attachment["kind"],
    url: attachment.url,
    ...(typeof attachment.mime === "string" && attachment.mime ? { mime: attachment.mime } : {}),
    ...(typeof attachment.title === "string" && attachment.title ? { title: attachment.title } : {}),
    ...(typeof attachment.alt === "string" && attachment.alt ? { alt: attachment.alt } : {}),
    ...(typeof attachment.durationMs === "number" && Number.isFinite(attachment.durationMs)
      ? { durationMs: attachment.durationMs }
      : {}),
    ...(typeof attachment.size === "number" && Number.isFinite(attachment.size) ? { size: attachment.size } : {}),
    ...(typeof attachment.artifact === "string" && attachment.artifact ? { artifact: attachment.artifact } : {}),
  };
};

const cleanArtifact = (value: unknown): Artifact | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const artifact = value as Partial<Artifact>;
  if (typeof artifact.id !== "string" || !artifact.id) return undefined;
  if (artifact.kind !== "html") return undefined;
  const title = typeof artifact.title === "string" && artifact.title.trim() ? artifact.title.trim() : "artifact";
  const href = typeof artifact.url === "string" && artifact.url ? artifact.url : undefined;
  return {
    id: artifact.id,
    kind: "html",
    title,
    ...(artifact.html ? { html: artifact.html } : {}),
    ...(href ? { url: href } : {}),
  };
};

const cleanItem = (value: unknown): NoteItem | undefined => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Partial<NoteItem>;
  if (typeof item.id !== "string" || !item.id) return undefined;
  if (typeof item.text !== "string" || !item.at) return undefined;
  const attachments = Array.isArray(item.attachments)
    ? item.attachments.map(cleanAttachment).filter((entry): entry is Attachment => Boolean(entry))
    : [];
  return {
    id: item.id,
    role: "user",
    text: item.text,
    at: item.at,
    ...(attachments.length ? { attachments } : {}),
  };
};

/** A note the window can render; anything malformed is dropped rather than guessed at. */
export function cleanNote(value: unknown): Note | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const note = value as Partial<Note> & { entries?: unknown };
  if (typeof note.id !== "string" || !note.id) return undefined;
  // tolerant of the bridge's first shape (`entries`), though it already migrates that to `items`
  const rawItems = Array.isArray(note.items) ? note.items : Array.isArray(note.entries) ? note.entries : undefined;
  if (!rawItems) return undefined;
  const items = rawItems.map(cleanItem).filter((item): item is NoteItem => Boolean(item));
  if (items.length !== rawItems.length) return undefined;
  const createdAt = typeof note.createdAt === "string" ? note.createdAt : "";
  const updatedAt = typeof note.updatedAt === "string" ? note.updatedAt : createdAt;
  if (!createdAt || !updatedAt) return undefined;
  const tags = normaliseTags(note.tags);
  const artifacts = Array.isArray(note.artifacts)
    ? note.artifacts.map(cleanArtifact).filter((artifact): artifact is Artifact => Boolean(artifact))
    : [];
  return {
    id: note.id,
    title: typeof note.title === "string" ? note.title : "",
    items,
    ...(tags.length ? { tags } : {}),
    ...(artifacts.length ? { artifacts } : {}),
    ...(note.closed === true ? { closed: true } : {}),
    createdAt,
    updatedAt,
  };
}

export function cleanNoteSummary(value: unknown): NoteSummary | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const summary = value as Partial<NoteSummary>;
  if (typeof summary.id !== "string" || !summary.id) return undefined;
  const createdAt = typeof summary.createdAt === "string" ? summary.createdAt : "";
  const updatedAt = typeof summary.updatedAt === "string" ? summary.updatedAt : createdAt;
  if (!createdAt || !updatedAt) return undefined;
  const tags = normaliseTags(summary.tags);
  return {
    id: summary.id,
    title: typeof summary.title === "string" ? summary.title : "",
    ...(typeof summary.preview === "string" && summary.preview ? { preview: summary.preview } : {}),
    entryCount:
      typeof summary.entryCount === "number" && Number.isFinite(summary.entryCount) && summary.entryCount >= 0
        ? Math.floor(summary.entryCount)
        : 0,
    createdAt,
    updatedAt,
    ...(tags.length ? { tags } : {}),
    ...(summary.closed === true ? { closed: true } : {}),
  };
}

/** Newest activity first, the same order the bridge's list uses. */
export function sortNotes<T extends { updatedAt: string; createdAt?: string }>(notes: T[]): T[] {
  return [...notes].sort((a, b) => String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")));
}

/** The rail's projection of a full note, so a save updates the row without another read. */
export function summaryOf(note: Note): NoteSummary {
  const last = note.items[note.items.length - 1];
  const lastAttachment = last?.attachments?.[0];
  const excerpt =
    last?.text.replace(/\s+/g, " ").trim() ||
    lastAttachment?.title ||
    (lastAttachment?.kind === "audio" ? "Voice message" : "") ||
    "";
  return {
    id: note.id,
    title: note.title,
    ...(excerpt ? { preview: excerpt.length > 140 ? `${excerpt.slice(0, 139)}…` : excerpt } : {}),
    entryCount: note.items.length,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    ...(note.tags?.length ? { tags: note.tags } : {}),
    ...(note.closed === true ? { closed: true } : {}),
  };
}

/**
 * The Session view a note renders through — a writable `aviary` session with the person's own lines
 * and no agent behind it. The UI's standard session components take this shape unchanged.
 */
export function noteToSession(note: Note, owner?: SessionParty): Session {
  const summary = summaryOf(note);
  return {
    id: note.id,
    title: note.title,
    primary: false,
    acceptsTurns: true,
    surface: "aviary",
    origin: "session",
    ...(owner ? { sender: owner, recipient: owner } : {}),
    items: owner ? note.items.map((item) => ({ ...item, sender: owner })) : note.items,
    artifacts: note.artifacts ?? [],
    approvals: [],
    ...(note.tags?.length ? { tags: note.tags } : {}),
    ...(note.closed === true ? { closed: true } : {}),
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
    asOf: note.updatedAt,
    ...(summary.preview ? { preview: summary.preview } : {}),
    entryCount: summary.entryCount,
  };
}

/** The projection for a rail row (no items or bodies). */
export function noteSummaryToSession(summary: NoteSummary, owner?: SessionParty): Session {
  return {
    id: summary.id,
    title: summary.title,
    primary: false,
    acceptsTurns: true,
    surface: "aviary",
    origin: "session",
    ...(owner ? { sender: owner, recipient: owner } : {}),
    items: [],
    artifacts: [],
    approvals: [],
    ...(summary.tags?.length ? { tags: summary.tags } : {}),
    ...(summary.closed === true ? { closed: true } : {}),
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    asOf: summary.updatedAt,
    ...(summary.preview ? { preview: summary.preview } : {}),
    entryCount: summary.entryCount,
  };
}

/** The shelf row a self session projects back into NoteSummary (preview, entry count, tags). */
export function sessionToNoteSummary(session: Session): NoteSummary {
  return {
    id: session.id,
    title: session.title,
    ...(session.preview ? { preview: session.preview } : {}),
    entryCount: session.entryCount ?? 0,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt ?? session.createdAt,
    ...(session.tags?.length ? { tags: session.tags } : {}),
    ...(session.closed === true ? { closed: true } : {}),
  };
}

const BLOCK_MARK = /^(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/;

/**
 * The title an untitled note gets from its first entry: the first non-empty line, stripped of block
 * marks, one line, capped. Mirrors deriveTitle in server/notes-store.mjs; the bridge is authoritative.
 */
export function deriveNoteTitle(text: string): string {
  const line =
    text
      .split(/\r?\n/)
      .map((part) => part.trim())
      .find(Boolean) ?? "";
  let clean = line;
  while (BLOCK_MARK.test(clean)) clean = clean.replace(BLOCK_MARK, "").trim();
  clean = clean.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  return clean.length > 80 ? `${clean.slice(0, 79)}…` : clean;
}

/** What a row and a header call a note that has not been named yet. */
export function noteTitle(title: string | undefined): string {
  const clean = title?.trim();
  return clean || "Untitled note";
}

/** The newest entry's line for the row under the title; absent on an empty note. */
export function notePreview(summary: Pick<NoteSummary, "preview">): string | undefined {
  const clean = summary.preview?.trim();
  return clean || undefined;
}

/** Keep the composer's words inside the bridge's entry cap; the server refuses anything past it. */
export function clampNoteDraft(text: string): string {
  return text.length > NOTE_ENTRY_MAX ? text.slice(0, NOTE_ENTRY_MAX) : text;
}
