// Bytes for notes to self: voice messages, pictures and files attached to a note.
//
// They live on the bridge's data volume beside notes.json (`notes-blobs/`, override
// `AVIARY_NOTE_BLOBS`), keyed by principal and note. Ownership is always checked through the note
// store before a path is built; nothing here is reachable without the note's owner.

import { mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DATA = (() => {
  try {
    return fileURLToPath(new URL("../data/", import.meta.url));
  } catch {
    return join(process.cwd(), "data");
  }
})();
const NOTES_PATH = process.env.AVIARY_NOTES ?? join(DATA, "notes.json");
const BASE = process.env.AVIARY_NOTE_BLOBS ?? join(dirname(NOTES_PATH), "notes-blobs");

const SAFE_ID = /^[A-Za-z0-9_-]{1,120}$/;

/** The directory bucket for a principal: the raw id may contain path characters, so hash it. */
const userDir = (userId) => createHash("sha256").update(String(userId)).digest("hex").slice(0, 24);

const noteDir = (userId, noteId) => {
  if (!SAFE_ID.test(String(noteId ?? ""))) throw new Error("unsafe note id");
  return join(BASE, userDir(userId), noteId);
};

const blobPath = (userId, noteId, attachmentId) => {
  if (!SAFE_ID.test(String(attachmentId ?? ""))) throw new Error("unsafe attachment id");
  return join(noteDir(userId, noteId), attachmentId);
};

export const newAttachmentId = () => `att_${randomUUID()}`;

/** Write one blob atomically at 0600; returns the stored byte count. */
export function writeBlob(userId, noteId, attachmentId, bytes) {
  const dir = noteDir(userId, noteId);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const path = blobPath(userId, noteId, attachmentId);
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, bytes, { mode: 0o600 });
  renameSync(tmp, path);
  return bytes.length;
}

export function removeBlob(userId, noteId, attachmentId) {
  try {
    rmSync(blobPath(userId, noteId, attachmentId), { force: true });
  } catch {
    /* already gone or an unsafe id: nothing to remove */
  }
}

export function removeNoteBlobs(userId, noteId) {
  try {
    rmSync(noteDir(userId, noteId), { recursive: true, force: true });
  } catch {
    /* best effort: the note record is already gone */
  }
}

/** Where a blob lives, and how big it is; undefined when the note has no such file. */
export function blobFile(userId, noteId, attachmentId) {
  try {
    const path = blobPath(userId, noteId, attachmentId);
    const info = statSync(path);
    if (!info.isFile()) return undefined;
    return { path, size: info.size };
  } catch {
    return undefined;
  }
}
