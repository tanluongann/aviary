// Electron-owned local persistence for the macOS shell.
//
// Following VS Code (state.vscdb SQLite in userData) and ZCode (node:sqlite DatabaseSync plus a
// filesystem store), the desktop app keeps its own durable cache instead of relying on Chromium's
// localStorage quota: a SQLite database for key/value cache (fleet, transcripts, content tabs,
// preferences, read marks, stream cursor) and a content-addressed filesystem blob cache for
// pictures, audio and documents. Both live under userData and survive reloads, upgrades and offline
// launches.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const SCHEMA = 1;
const MIME = /^[\w.+-]+\/[\w.+-]+(?:\s*;.*)?$/;

/** A cached content type is a header value: keep a real MIME, never the string "null". */
const cleanMime = (value) => {
  const mime = String(value ?? "").trim().slice(0, 200);
  return MIME.test(mime) ? mime : "application/octet-stream";
};

export function openLocalStore({ dir, maxBlobBytes = 2 * 1024 * 1024 * 1024, maxValueBytes = 32 * 1024 * 1024 } = {}) {
  if (!dir) throw new Error("local store needs a directory");
  const blobDir = join(dir, "blobs");
  mkdirSync(blobDir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, "aviary.db"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS blobs (
      id TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      file TEXT NOT NULL,
      source_url TEXT,
      created_at TEXT NOT NULL,
      last_used TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS blobs_last_used ON blobs(last_used);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES ('schema', ?)").run(String(SCHEMA));

  const now = () => new Date().toISOString();
  const kvGet = db.prepare("SELECT value FROM kv WHERE key = ?");
  const kvSet = db.prepare(
    "INSERT INTO kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
  );
  const kvDelete = db.prepare("DELETE FROM kv WHERE key = ?");
  const kvKeys = db.prepare("SELECT key FROM kv WHERE key LIKE ? ORDER BY key");
  const blobGet = db.prepare("SELECT * FROM blobs WHERE id = ?");
  const blobPut = db.prepare(
    "INSERT INTO blobs (id, sha256, mime, size, file, source_url, created_at, last_used) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET sha256 = excluded.sha256, mime = excluded.mime, size = excluded.size, file = excluded.file, source_url = excluded.source_url, last_used = excluded.last_used",
  );
  const blobTouch = db.prepare("UPDATE blobs SET last_used = ? WHERE id = ?");
  const blobDeleteStmt = db.prepare("DELETE FROM blobs WHERE id = ?");
  const blobTotal = db.prepare("SELECT COALESCE(SUM(size), 0) AS total FROM blobs");
  const blobOldest = db.prepare("SELECT id, file, size FROM blobs ORDER BY last_used ASC LIMIT 1");
  const blobList = db.prepare("SELECT id FROM blobs ORDER BY last_used DESC");

  const idFor = (key) => createHash("sha256").update(String(key)).digest("hex").slice(0, 32);
  const blobPath = (file) => join(blobDir, file);

  function get(key) {
    const row = kvGet.get(String(key));
    return row ? row.value : null;
  }

  function set(key, value) {
    const k = String(key);
    const v = String(value);
    if (!k || k.length > 1024) throw new Error("invalid cache key");
    if (Buffer.byteLength(v, "utf8") > maxValueBytes) throw new Error("cache value too large");
    kvSet.run(k, v, now());
    return true;
  }

  function remove(key) {
    kvDelete.run(String(key));
    return true;
  }

  function keys(prefix) {
    const pattern = `${String(prefix ?? "").replace(/[%_]/g, (ch) => `\\${ch}`)}%`;
    return kvKeys.all(pattern).map((row) => row.key);
  }

  function evict() {
    let total = Number(blobTotal.get()?.total ?? 0);
    while (total > maxBlobBytes) {
      const row = blobOldest.get();
      if (!row) break;
      try {
        unlinkSync(blobPath(row.file));
      } catch {
        /* the file may already be gone */
      }
      blobDeleteStmt.run(row.id);
      total -= Number(row.size ?? 0);
    }
  }

  /** The local protocol URL for a cached object, or null when it has not been cached yet. */
  function cachedBlobUrl(key) {
    const id = idFor(key);
    const row = blobGet.get(id);
    if (!row) return null;
    const path = blobPath(row.file);
    if (row.mime === "null" || !MIME.test(String(row.mime ?? "")) || !existsSync(path) || statSync(path).size !== Number(row.size)) {
      blobDeleteStmt.run(id);
      try {
        unlinkSync(path);
      } catch {
        /* already gone */
      }
      return null;
    }
    blobTouch.run(now(), id);
    return `aviary-blob://media/${id}`;
  }

  function putBlob(key, bytes, mime = "application/octet-stream", sourceUrl = null) {
    const id = idFor(key);
    const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    if (data.length > maxBlobBytes) throw new Error("blob too large");
    const sha256 = createHash("sha256").update(data).digest("hex");
    const file = `${id}.bin`;
    const target = blobPath(file);
    const temp = `${target}.tmp`;
    writeFileSync(temp, data, { mode: 0o600 });
    renameSync(temp, target);
    const at = now();
    const type = cleanMime(mime);
    blobPut.run(id, sha256, type, data.length, file, sourceUrl ? String(sourceUrl) : null, at, at);
    evict();
    return { id, url: `aviary-blob://media/${id}`, mime: type, size: data.length, sha256 };
  }

  function readBlob(id) {
    const row = blobGet.get(String(id));
    if (!row) return null;
    const path = blobPath(row.file);
    try {
      const bytes = readFileSync(path);
      blobTouch.run(now(), row.id);
      return { id: row.id, mime: row.mime, size: Number(row.size), sha256: row.sha256, bytes };
    } catch {
      blobDeleteStmt.run(row.id);
      return null;
    }
  }

  function stats() {
    return {
      blobs: Number(blobTotal.get()?.total ?? 0),
      blobCount: blobList.all().length,
      values: Number(db.prepare("SELECT COUNT(*) AS n FROM kv").get()?.n ?? 0),
    };
  }

  function close() {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }

  return {
    get,
    set,
    remove,
    keys,
    cachedBlobUrl,
    putBlob,
    readBlob,
    stats,
    close,
  };
}
