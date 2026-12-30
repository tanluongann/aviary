// Notes to self: the bridge's per-principal, session-shaped store. It owns the file, the ids, the clock,
// the caps, the attachment bytes and the legacy `entries` migration; a note is content, so a failed
// write must throw and another person must never see it.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let store: typeof import("../server/notes-store.mjs");
const dir = mkdtempSync(join(tmpdir(), "aviary-notes-"));
const file = join(dir, "notes.json");

const writeStore = (value: unknown) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
const b64 = (text: string) => Buffer.from(text).toString("base64");
const at = (min: number) => `2026-12-18T09:${String(min).padStart(2, "0")}:00.000Z`;

beforeAll(async () => {
  process.env.AVIARY_NOTES = file;
  process.env.AVIARY_NOTE_BLOBS = join(dir, "notes-blobs");
  vi.resetModules();
  store = await import("../server/notes-store.mjs");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the notes store", () => {
  it("starts empty and makes an empty note with session-shaped items", () => {
    expect(store.listNotes("avery")).toEqual([]);
    const note = store.createNote("avery", at(0));
    expect(note.id).toMatch(/^note_/);
    expect(note).toEqual({
      id: note.id,
      title: "",
      items: [],
      createdAt: at(0),
      updatedAt: at(0),
    });
    expect(store.getNote("avery", note.id)).toEqual(note);
    expect(store.listNotes("avery")).toEqual([
      { id: note.id, title: "", entryCount: 0, createdAt: note.createdAt, updatedAt: note.updatedAt },
    ]);
  });

  it("appends items, derives the title from the first text item, and lists newest first", () => {
    const first = store.createNote("avery", at(0));
    const second = store.createNote("avery", at(1));
    let saved = store.appendItem("avery", first.id, { text: "  # Plans for the release\n\n- ask Robin about rollout" }, at(2));
    expect(saved.title).toBe("Plans for the release");
    expect(saved.items).toHaveLength(1);
    expect(saved.items[0]).toMatchObject({
      role: "user",
      text: "  # Plans for the release\n\n- ask Robin about rollout",
      at: at(2),
    });
    expect(saved.items[0].id).toMatch(/^entry_/);
    expect(saved.updatedAt).toBe(at(2));
    saved = store.appendItem("avery", first.id, { text: "Second line" }, at(3));
    expect(saved.title).toBe("Plans for the release");
    expect(saved.items).toHaveLength(2);
    const list = store.listNotes("avery");
    expect(list[0]).toMatchObject({ id: first.id, title: "Plans for the release", entryCount: 2, preview: "Second line" });
    expect(list[0]).not.toHaveProperty("items");
    expect(list[1].id).toBe(second.id);
    expect(store.getNote("avery", first.id)).toEqual(saved);
  });

  it("migrates the first release's entries shape to session-valued items", () => {
    writeStore({
      legacy: {
        notes: [
          {
            id: "note_legacy",
            title: "Old note",
            entries: [{ id: "entry_1", text: "written before sessions", at: at(0) }],
            createdAt: at(0),
            updatedAt: at(0),
          },
        ],
      },
    });
    const migrated = store.getNote("legacy", "note_legacy");
    expect(migrated?.items).toEqual([
      { id: "entry_1", role: "user", text: "written before sessions", at: at(0) },
    ]);
    expect(store.listNotes("legacy")[0]).toMatchObject({ id: "note_legacy", entryCount: 1 });
    store.appendItem("legacy", "note_legacy", { text: "after sessions" }, at(1));
    const stored = JSON.parse(readFileSync(file, "utf8")) as {
      legacy: { notes: Array<{ items?: unknown[]; entries?: unknown[] }> };
    };
    expect(stored.legacy.notes[0].items).toHaveLength(2);
    expect(stored.legacy.notes[0].entries).toBeUndefined();
  });

  it("derives readable titles from block-shaped first lines and attachment-only first items", () => {
    expect(store.deriveTitle("# Heading")).toBe("Heading");
    expect(store.deriveTitle("> quoted idea")).toBe("quoted idea");
    expect(store.deriveTitle("- buy milk")).toBe("buy milk");
    expect(store.deriveTitle("12. call the bank")).toBe("call the bank");
    expect(store.deriveTitle("\n\n   plain first line   \nsecond")).toBe("plain first line");
    expect(store.deriveTitle("x".repeat(120))).toBe(`${"x".repeat(79)}…`);
    expect(store.deriveTitle("###")).toBe("###");

    const voice = store.createNote("avery", at(0));
    const spoken = store.appendItem(
      "avery",
      voice.id,
      { audio: { mime: "audio/webm", data: b64("voice"), durationMs: 1200 } },
      at(1),
    );
    expect(spoken.title).toBe("Voice note");
    const doc = store.createNote("avery", at(0));
    const filed = store.appendItem(
      "avery",
      doc.id,
      { files: [{ name: "diagram.png", mime: "image/png", data: b64("png") }] },
      at(1),
    );
    expect(filed.title).toBe("diagram.png");
  });

  it("renames, clears back to the derived title, and updates validated tags", () => {
    const note = store.createNote("avery", at(0));
    store.appendItem("avery", note.id, { text: "Groceries" }, at(1));
    const renamed = store.updateNote("avery", note.id, { title: "  Errands  " }, at(2));
    expect(renamed.title).toBe("Errands");
    expect(renamed.updatedAt).toBe(at(2));
    const cleared = store.updateNote("avery", note.id, { title: "   " }, at(3));
    expect(cleared.title).toBe("Groceries");

    const tagged = store.updateNote("avery", note.id, { tags: ["home", "#home", "nsfw"] }, at(4));
    expect(tagged.tags).toEqual(["home", "nsfw"]);
    expect(store.listNotes("avery").find((row) => row.id === note.id)?.tags).toEqual(["home", "nsfw"]);
    expect(store.getNote("avery", note.id)?.tags).toEqual(["home", "nsfw"]);
    expect(() => store.updateNote("avery", note.id, { tags: ["bad tag"] })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() => store.updateNote("avery", note.id, { tags: "home" as unknown as string[] })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() => store.updateNote("avery", note.id, {})).toThrow(expect.objectContaining({ status: 400 }));
    const untagged = store.updateNote("avery", note.id, { tags: [] }, at(5));
    expect(untagged.tags).toBeUndefined();
  });

  it("closes and reopens a note without deleting it or moving its clock", () => {
    const note = store.createNote("avery", at(0));
    store.appendItem("avery", note.id, { text: "Archive me" }, at(1));
    const before = store.getNote("avery", note.id)!;
    const closed = store.setNoteClosed("avery", note.id, true);
    expect(closed.closed).toBe(true);
    expect(closed.updatedAt).toBe(before.updatedAt);
    expect(store.getNote("avery", note.id)?.closed).toBe(true);
    expect(store.listNotes("avery").find((row) => row.id === note.id)).toMatchObject({ closed: true });
    const reopened = store.setNoteClosed("avery", note.id, false);
    expect(reopened).not.toHaveProperty("closed");
    expect(store.getNote("avery", note.id)).not.toHaveProperty("closed");
    expect(store.listNotes("avery").find((row) => row.id === note.id)).not.toHaveProperty("closed");
    expect(() => store.setNoteClosed("avery", "note_missing", true)).toThrow(expect.objectContaining({ status: 404 }));
    expect(() => store.setNoteClosed("blair", note.id, true)).toThrow(expect.objectContaining({ status: 404 }));
  });

  it("stores voice and file attachments as private blobs, turns HTML files into artifacts, and deletes them with the note", () => {
    const note = store.createNote("avery", at(0));
    const saved = store.appendItem(
      "avery",
      note.id,
      {
        text: "with voice and files",
        audio: { mime: "audio/webm", data: b64("voice-bytes"), durationMs: 950 },
        files: [
          { name: "shot.png", mime: "image/png", data: b64("png-bytes") },
          { name: "report.html", mime: "text/html", data: b64("<h1>Report</h1>") },
        ],
      },
      at(1),
    );
    const item = saved.items[0];
    const audio = item.attachments?.find((attachment) => attachment.kind === "audio");
    const image = item.attachments?.find((attachment) => attachment.kind === "image");
    const html = item.attachments?.find((attachment) => attachment.title === "report.html");
    expect(audio).toMatchObject({ kind: "audio", mime: "audio/webm", durationMs: 950, size: 11 });
    expect(audio?.url).toBe(`/api/notes/${note.id}/attachments/${audio?.id}`);
    expect(image).toMatchObject({ kind: "image", mime: "image/png", title: "shot.png" });
    expect(html).toMatchObject({ kind: "file", mime: "text/html", artifact: html?.id });
    expect(saved.artifacts).toEqual([
      {
        id: html?.id,
        kind: "html",
        title: "report.html",
        url: `/api/notes/${note.id}/artifacts/${html?.id}`,
      },
    ]);

    const read = store.readAttachment("avery", note.id, audio!.id);
    expect(read).toMatchObject({ plain: false, mime: "audio/webm", size: 11 });
    expect(readFileSync(read!.path, "utf8")).toBe("voice-bytes");
    expect(statSync(read!.path).mode & 0o777).toBe(0o600);
    expect(store.readAttachment("avery", note.id, html!.id)).toMatchObject({ plain: true });
    const artifact = store.readArtifact("avery", note.id, html!.id);
    expect(artifact).toMatchObject({ plain: true, mime: "text/plain; charset=utf-8" });
    expect(readFileSync(artifact!.path, "utf8")).toBe("<h1>Report</h1>");
    expect(store.readAttachment("avery", note.id, "att_missing")).toBeUndefined();

    expect(store.deleteNote("avery", note.id)).toBe(true);
    expect(store.readAttachment("avery", note.id, audio!.id)).toBeUndefined();
    expect(store.readArtifact("avery", note.id, html!.id)).toBeUndefined();
  });

  it("deletes a note and reports missing ids with 404", () => {
    const note = store.createNote("avery", at(0));
    expect(store.deleteNote("avery", note.id)).toBe(true);
    expect(store.deleteNote("avery", note.id)).toBe(false);
    expect(store.getNote("avery", note.id)).toBeUndefined();
    expect(() => store.appendItem("avery", note.id, { text: "lost" })).toThrow(
      expect.objectContaining({ status: 404 }),
    );
    expect(() => store.updateNote("avery", note.id, { title: "lost" })).toThrow(
      expect.objectContaining({ status: 404 }),
    );
  });

  it("keeps every person's notes, blobs and artifacts strictly private", () => {
    const mine = store.createNote("avery", at(0));
    const saved = store.appendItem(
      "avery",
      mine.id,
      { text: "only for me", audio: { mime: "audio/webm", data: b64("secret") } },
      at(1),
    );
    const attachmentId = saved.items[0].attachments![0].id;
    expect(store.listNotes("blair")).toEqual([]);
    expect(store.getNote("blair", mine.id)).toBeUndefined();
    expect(store.readAttachment("blair", mine.id, attachmentId)).toBeUndefined();
    expect(() => store.appendItem("blair", mine.id, { text: "intrusion" })).toThrow(
      expect.objectContaining({ status: 404 }),
    );
    expect(() => store.updateNote("blair", mine.id, { title: "intrusion" })).toThrow(
      expect.objectContaining({ status: 404 }),
    );
    expect(store.deleteNote("blair", mine.id)).toBe(false);
    expect(store.getNote("avery", mine.id)?.items).toHaveLength(1);
    expect(store.readAttachment("avery", mine.id, attachmentId)).toBeTruthy();
  });

  it("refuses empty, oversized and malformed messages rather than truncating", () => {
    const note = store.createNote("avery", at(0));
    expect(() => store.appendItem("avery", note.id, { text: "   \n\t " })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() => store.appendItem("avery", note.id, { text: "x".repeat(store.NOTE_LIMITS.entryChars + 1) })).toThrow(
      expect.objectContaining({ status: 413 }),
    );
    expect(() => store.appendItem("avery", note.id, { text: 42 as unknown as string })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() => store.appendItem("avery", note.id, { audio: { mime: "audio/webm", data: "not base64!" } })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() => store.appendItem("avery", note.id, { audio: { mime: "image/png", data: b64("x") } })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() =>
      store.appendItem("avery", note.id, {
        files: Array.from({ length: store.NOTE_LIMITS.filesPerMessage + 1 }, (_, index) => ({
          name: `f${index}.txt`,
          mime: "text/plain",
          data: b64("x"),
        })),
      }),
    ).toThrow(expect.objectContaining({ status: 400 }));
    expect(() =>
      store.appendItem("avery", note.id, {
        audio: { mime: "audio/webm", data: Buffer.alloc(store.NOTE_LIMITS.attachmentBytes + 1).toString("base64") },
      }),
    ).toThrow(expect.objectContaining({ status: 413 }));
    expect(() => store.updateNote("avery", note.id, { title: "t".repeat(store.NOTE_LIMITS.titleChars + 1) })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(() => store.updateNote("avery", note.id, { title: null as unknown as string })).toThrow(
      expect.objectContaining({ status: 400 }),
    );
    expect(store.getNote("avery", note.id)?.items).toEqual([]);
  });

  it("enforces the per-user, per-note, text and attachment caps", () => {
    const stamp = at(0);
    const fullUser = store.NOTE_LIMITS.notesPerUser;
    const seedNotes = Array.from({ length: fullUser }, (_, index) => ({
      id: `note_seed_${index}`,
      title: `seed ${index}`,
      items: [],
      createdAt: stamp,
      updatedAt: stamp,
    }));
    const fullItems = Array.from({ length: store.NOTE_LIMITS.entriesPerNote }, (_, index) => ({
      id: `e${index}`,
      role: "user",
      text: "x",
      at: stamp,
    }));
    const heavyText = Array.from({ length: 125 }, (_, index) => ({
      id: `h${index}`,
      role: "user",
      text: "x".repeat(store.NOTE_LIMITS.entryChars),
      at: stamp,
    }));
    const fullBlobs = Array.from({ length: 32 }, (_, index) => ({
      id: `att_seed_${index}`,
      kind: "file",
      url: `/api/notes/note_blobs/attachments/att_seed_${index}`,
      mime: "application/octet-stream",
      size: 8 * 1024 * 1024,
    }));
    writeStore({
      capped: { notes: seedNotes },
      full: { notes: [{ id: "note_seed_0", title: "full", items: fullItems, createdAt: stamp, updatedAt: stamp }] },
      heavy: { notes: [{ id: "note_heavy", title: "heavy", items: heavyText, createdAt: stamp, updatedAt: stamp }] },
      blobby: {
        notes: [
          {
            id: "note_blobby",
            title: "blobby",
            items: [{ id: "b1", role: "user", text: "seed", at: stamp, attachments: fullBlobs }],
            createdAt: stamp,
            updatedAt: stamp,
          },
        ],
      },
    });
    expect(() => store.createNote("capped", stamp)).toThrow(expect.objectContaining({ status: 409 }));
    expect(() => store.appendItem("full", "note_seed_0", { text: "one more" }, stamp)).toThrow(
      expect.objectContaining({ status: 409 }),
    );
    expect(() => store.appendItem("heavy", "note_heavy", { text: "one more" }, stamp)).toThrow(
      expect.objectContaining({ status: 409 }),
    );
    expect(() =>
      store.appendItem("blobby", "note_blobby", { audio: { mime: "audio/webm", data: b64("more") } }, stamp),
    ).toThrow(expect.objectContaining({ status: 409 }));
    expect(store.createNote("someone-else", stamp).id).toMatch(/^note_/);
  });

  it("removes every note and attachment a deleted person owned without touching others", () => {
    const owner = store.createNote("leaving", at(0));
    store.appendItem(
      "leaving",
      owner.id,
      { files: [{ name: "keepme.txt", mime: "text/plain", data: b64("hello") }] },
      at(1),
    );
    const other = store.createNote("staying", at(0));
    expect(store.removeUserNotes("leaving")).toBe(true);
    expect(store.removeUserNotes("leaving")).toBe(false);
    expect(store.listNotes("leaving")).toEqual([]);
    expect(store.listNotes("staying").map((note) => note.id)).toContain(other.id);
  });

  it("writes atomically at 0600 and tolerates a corrupted file as empty", () => {
    const note = store.createNote("filecheck", at(0));
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const stored = JSON.parse(readFileSync(file, "utf8")) as Record<string, { notes: Array<{ id: string }> }>;
    expect(stored.filecheck.notes[0].id).toBe(note.id);
    writeStore({ broken: { notes: "not a list" }, healthy: { notes: [{ ...note, items: "bad" }] } });
    expect(store.listNotes("healthy")).toEqual([]);
    writeFileSync(file, "{not json", { mode: 0o600 });
    expect(store.listNotes("filecheck")).toEqual([]);
  });
});
