export interface StoredNoteAttachment {
  id: string;
  kind: "image" | "video" | "audio" | "file";
  url: string;
  mime?: string;
  title?: string;
  alt?: string;
  durationMs?: number;
  size?: number;
  artifact?: string;
}

export interface StoredNoteItem {
  id: string;
  role: "user";
  text: string;
  at: string;
  attachments?: StoredNoteAttachment[];
}

export interface StoredNoteArtifact {
  id: string;
  kind: "html";
  title: string;
  url: string;
}

export interface StoredNote {
  id: string;
  title: string;
  items: StoredNoteItem[];
  tags?: string[];
  artifacts?: StoredNoteArtifact[];
  closed?: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface StoredNoteSummary {
  id: string;
  title: string;
  preview?: string;
  entryCount: number;
  createdAt: string;
  updatedAt: string;
  tags?: string[];
  closed?: boolean;
}

export interface NoteMessageInput {
  text?: string;
  audio?: { mime?: string; data: string; durationMs?: number };
  files?: Array<{ name?: string; mime?: string; data: string }>;
}

export interface NotePatch {
  title?: string;
  tags?: string[];
}

export interface NoteFile {
  path: string;
  size: number;
  plain: boolean;
  mime: string;
  title?: string;
}

export const NOTE_LIMITS: {
  notesPerUser: number;
  entriesPerNote: number;
  titleChars: number;
  entryChars: number;
  charsPerUser: number;
  attachmentBytes: number;
  filesPerMessage: number;
  blobBytesPerUser: number;
  tagsPerNote: number;
  previewChars: number;
  derivedTitleChars: number;
};

export function deriveTitle(text: unknown): string;
export function listNotes(userId: string): StoredNoteSummary[];
export function summaryOf(note: StoredNote): StoredNoteSummary;
export function getNote(userId: string, id: string): StoredNote | undefined;
export function createNote(userId: string, now?: number | string | Date): StoredNote;
export function appendItem(
  userId: string,
  id: string,
  input: NoteMessageInput,
  now?: number | string | Date,
): StoredNote;
export function updateNote(
  userId: string,
  id: string,
  patch: NotePatch,
  now?: number | string | Date,
): StoredNote;
export function setNoteClosed(userId: string, id: string, closed: boolean): StoredNote;
export function deleteNote(userId: string, id: string): boolean;
export function removeUserNotes(userId: string): boolean;
export function readAttachment(userId: string, noteId: string, attachmentId: string): NoteFile | undefined;
export function readArtifact(userId: string, noteId: string, artifactId: string): NoteFile | undefined;
