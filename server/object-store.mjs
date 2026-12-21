// Object delivery for attachments, documents and artifacts.
//
// The bridge never proxies blob bytes. It issues a short-lived upload ticket (a direct-to-storage
// PUT), verifies and promotes the uploaded object from quarantine to the immutable objects prefix,
// and later mints a fresh signed CDN URL after checking the reader's permission. In development and
// tests a filesystem backend implements the same API so the rest of the system does not care which
// store is behind it.

import Database from "better-sqlite3";
import { createHash, createHmac, createSign, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdirSync, existsSync, readFileSync } from "node:fs";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join } from "node:path";
import { S3Client, CopyObjectCommand, DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

const DEFAULT_MAX_BYTES = 50 * 1024 * 1024;
const DEFAULT_UPLOAD_TTL = 10 * 60;
const DEFAULT_DOWNLOAD_TTL = 10 * 60;

const EXT_BY_MIME = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/pdf": ".pdf",
  "text/html": ".html",
  "text/plain": ".txt",
  "text/markdown": ".md",
  "application/json": ".json",
  "audio/mp4": ".m4a",
  "audio/mpeg": ".mp3",
  "audio/wav": ".wav",
  "audio/ogg": ".ogg",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
};

function cleanName(raw) {
  const name = String(raw ?? "").trim().replace(/[\u0000-\u001f\u007f]/g, "").replace(/[\\/]/g, "_");
  if (!name || name === "." || name === "..") return "file";
  return name.slice(0, 180);
}

function cleanMime(raw) {
  // MediaRecorder reports `audio/webm;codecs=opus`; parameters are not a MIME part and would make
  // the type unrecognisable (and fall back to octet-stream), so keep the base type only.
  const mime = String(raw ?? "").split(";")[0].trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mime) && mime.length <= 120) return mime;
  return "application/octet-stream";
}

function cleanAgent(raw) {
  const agent = String(raw ?? "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(agent)) throw Object.assign(new Error("bad agent id"), { status: 400 });
  return agent;
}

function cleanSession(raw) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const session = String(raw).trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,191}$/.test(session)) throw Object.assign(new Error("bad session id"), { status: 400 });
  return session;
}

function cloudFrontSafe(value) {
  return value.replace(/\+/g, "-").replace(/=/g, "_").replace(/\//g, "~");
}

/** A CloudFront signed URL for one immutable object. */
export function signCloudFrontUrl({ url, keyPairId, privateKey, expiresAt }) {
  const resource = url;
  const policy = JSON.stringify({
    Statement: [
      {
        Resource: resource,
        Condition: { DateLessThan: { "AWS:EpochTime": Math.floor(expiresAt / 1000) } },
      },
    ],
  });
  const encodedPolicy = cloudFrontSafe(Buffer.from(policy, "utf8").toString("base64"));
  const signer = createSign("RSA-SHA1");
  signer.update(policy);
  const signature = cloudFrontSafe(signer.sign(privateKey).toString("base64"));
  return `${resource}?Policy=${encodeURIComponent(encodedPolicy)}&Signature=${encodeURIComponent(signature)}&Key-Pair-Id=${encodeURIComponent(keyPairId)}`;
}

/**
 * @param {object} [options]
 */
export function createObjectStore(options = {}) {
  const env = options.env ?? process.env;
  const backend =
    options.backend ??
    (String(env.AVIARY_OBJECTS_BACKEND ?? "").toLowerCase() === "local" || !env.AVIARY_OBJECTS_BUCKET ? "local" : "s3");
  const maxBytes = options.maxBytes ?? Number(env.AVIARY_OBJECTS_MAX_BYTES || DEFAULT_MAX_BYTES);
  const uploadTtl = options.uploadTtlSeconds ?? Number(env.AVIARY_UPLOAD_TTL_SECONDS || DEFAULT_UPLOAD_TTL);
  const downloadTtl = options.downloadTtlSeconds ?? Number(env.AVIARY_DOWNLOAD_TTL_SECONDS || DEFAULT_DOWNLOAD_TTL);
  const dbPath = options.dbPath ?? env.AVIARY_OBJECTS_DB ?? join(process.cwd(), "data", "objects.db");
  if (dbPath !== ":memory:") mkdirSync(dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS files (
      id TEXT PRIMARY KEY,
      agent TEXT NOT NULL,
      session_id TEXT,
      owner TEXT NOT NULL,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      declared_size INTEGER,
      size INTEGER,
      sha256 TEXT,
      upload_key TEXT,
      object_key TEXT,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS files_agent_session ON files(agent, session_id);
  `);
  const insertRow = db.prepare(`
    INSERT INTO files (id, agent, session_id, owner, name, mime, declared_size, sha256, upload_key, status, created_at)
    VALUES (@id, @agent, @session, @owner, @name, @mime, @declared_size, @sha256, @upload_key, 'pending', @created_at)
  `);
  const getRow = db.prepare("SELECT * FROM files WHERE id = ?");
  const promoteRow = db.prepare(
    "UPDATE files SET status = 'active', object_key = @object_key, size = @size, sha256 = COALESCE(@sha256, sha256), completed_at = @completed_at WHERE id = @id AND status = 'pending'",
  );
  const markFailed = db.prepare("UPDATE files SET status = 'failed' WHERE id = ? AND status = 'pending'");
  const insertActive = db.prepare(`
    INSERT INTO files (id, agent, session_id, owner, name, mime, declared_size, size, sha256, upload_key, object_key, status, created_at, completed_at)
    VALUES (@id, @agent, @session, @owner, @name, @mime, @size, @size, @sha256, NULL, @object_key, 'active', @at, @at)
  `);
  const removeRow = db.prepare("DELETE FROM files WHERE id = ?");

  const publicRecord = (row) => ({
    id: row.id,
    agent: row.agent,
    ...(row.session_id ? { sessionId: row.session_id } : {}),
    owner: row.owner,
    name: row.name,
    mime: row.mime,
    size: row.size ?? row.declared_size ?? 0,
    ...(row.sha256 ? { sha256: row.sha256 } : {}),
    status: row.status,
    createdAt: row.created_at,
    ...(row.completed_at ? { completedAt: row.completed_at } : {}),
  });

  const localDir = options.localDir ?? env.AVIARY_OBJECTS_DIR ?? join(process.cwd(), "data", "objects");
  if (backend === "local") mkdirSync(localDir, { recursive: true });
  const localPath = (key) => join(localDir, ...String(key).split("/").filter((part) => part && part !== "." && part !== ".."));
  const localDownloadSecret = options.localSecret ?? env.AVIARY_OBJECTS_SECRET ?? randomUUID();

  const bucket = options.bucket ?? env.AVIARY_OBJECTS_BUCKET;
  const region = options.region ?? env.AVIARY_OBJECTS_REGION ?? env.AWS_REGION ?? "ap-southeast-1";
  const endpoint = options.endpoint ?? env.AVIARY_OBJECTS_ENDPOINT;
  const filesBaseUrl = (options.filesBaseUrl ?? env.AVIARY_FILES_BASE_URL ?? (env.AVIARY_FILES_DOMAIN ? `https://${env.AVIARY_FILES_DOMAIN}` : "")).replace(/\/$/, "");
  const cloudfrontKeyPairId = options.cloudfrontKeyPairId ?? env.AVIARY_CF_KEY_PAIR_ID ?? "";
  const cloudfrontPrivateKey =
    options.cloudfrontPrivateKey ??
    env.AVIARY_CF_PRIVATE_KEY ??
    (env.AVIARY_CF_PRIVATE_KEY_FILE ? readFileSync(env.AVIARY_CF_PRIVATE_KEY_FILE, "utf8") : "");
  const s3 =
    backend === "s3"
      ? new S3Client({
          region,
          ...(endpoint ? { endpoint, forcePathStyle: options.forcePathStyle ?? true } : {}),
          ...(options.credentials ?? {}),
        })
      : undefined;

  const keyFor = (row, name) => {
    const ext = extname(name).slice(0, 16) || EXT_BY_MIME[row.mime] || "";
    return `objects/${row.agent}/${row.session_id ?? "_"}/${row.id}${ext.toLowerCase()}`;
  };

  if (backend === "s3" && !bucket) throw new Error("AVIARY_OBJECTS_BUCKET is required for the s3 backend");

  async function createUpload({ agent, sessionId, owner, name, mime, size, sha256 }) {
    const cleanedAgent = cleanAgent(agent);
    const cleanedSession = cleanSession(sessionId);
    const cleanedName = cleanName(name);
    const cleanedMime = cleanMime(mime);
    const declared = Number.isFinite(Number(size)) ? Math.max(0, Math.floor(Number(size))) : undefined;
    if (declared !== undefined && declared > maxBytes) {
      throw Object.assign(new Error(`file is larger than ${maxBytes} bytes`), { status: 413 });
    }
    const id = `file_${randomUUID()}`;
    const uploadKey = `uploads/${id}`;
    const now = new Date().toISOString();
    insertRow.run({
      id,
      agent: cleanedAgent,
      session: cleanedSession ?? null,
      owner: String(owner ?? ""),
      name: cleanedName,
      mime: cleanedMime,
      declared_size: declared ?? null,
      sha256: typeof sha256 === "string" && /^[a-f0-9]{64}$/i.test(sha256) ? sha256.toLowerCase() : null,
      upload_key: uploadKey,
      created_at: now,
    });
    const expiresAt = new Date(Date.now() + uploadTtl * 1000);
    let url;
    let headers = { "content-type": cleanedMime };
    if (backend === "s3") {
      url = await getSignedUrl(
        s3,
        new PutObjectCommand({ Bucket: bucket, Key: uploadKey, ContentType: cleanedMime }),
        { expiresIn: uploadTtl },
      );
    } else {
      url = `/api/uploads/${encodeURIComponent(id)}/content`;
    }
    return {
      id,
      name: cleanedName,
      mime: cleanedMime,
      size: declared,
      status: "pending",
      upload: { url, method: "PUT", headers, expiresAt: expiresAt.toISOString() },
    };
  }

  async function completeUpload({ id, owner }) {
    const row = getRow.get(String(id));
    if (!row) throw Object.assign(new Error("no such upload"), { status: 404 });
    if (owner !== undefined && row.owner !== owner) throw Object.assign(new Error("no such upload"), { status: 404 });
    if (row.status === "active") return publicRecord(row);
    if (row.status !== "pending") throw Object.assign(new Error("upload is not pending"), { status: 409 });

    let head;
    try {
      if (backend === "s3") {
        const out = await s3.send(new HeadObjectCommand({ Bucket: bucket, Key: row.upload_key }));
        head = { size: Number(out.ContentLength ?? 0), contentType: String(out.ContentType ?? row.mime) };
      } else {
        const path = localPath(row.upload_key);
        if (!existsSync(path)) throw new Error("uploaded object not found");
        const info = await stat(path);
        head = { size: info.size, contentType: row.mime };
      }
    } catch (error) {
      await cleanupUpload(row).catch(() => undefined);
      throw Object.assign(new Error(`upload was not found: ${error?.message ?? error}`), { status: 400 });
    }
    if (head.size <= 0) {
      await cleanupUpload(row).catch(() => undefined);
      throw Object.assign(new Error("uploaded object is empty"), { status: 400 });
    }
    if (head.size > maxBytes) {
      await cleanupUpload(row).catch(() => undefined);
      throw Object.assign(new Error(`file is larger than ${maxBytes} bytes`), { status: 413 });
    }
    if (row.declared_size !== null && row.declared_size !== undefined && head.size !== Number(row.declared_size)) {
      await cleanupUpload(row).catch(() => undefined);
      throw Object.assign(new Error("uploaded size does not match the declared size"), { status: 400 });
    }
    const objectKey = keyFor(row, row.name);
    let actualSha = row.sha256;
    if (backend === "s3") {
      const source = `${bucket}/${row.upload_key.split("/").map(encodeURIComponent).join("/")}`;
      await s3.send(
        new CopyObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          CopySource: source,
          MetadataDirective: "REPLACE",
          ContentType: row.mime,
          CacheControl: "public, max-age=31536000, immutable",
          ContentDisposition: `inline; filename="${row.name.replace(/["\\]/g, "_")}"`,
        }),
      );
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: row.upload_key })).catch(() => undefined);
    } else {
      const from = localPath(row.upload_key);
      const to = localPath(objectKey);
      await mkdir(dirname(to), { recursive: true });
      await copyFile(from, to);
      await rm(from, { force: true });
      if (!actualSha) {
        const bytes = await readFile(to);
        actualSha = createHash("sha256").update(bytes).digest("hex");
      }
    }
    promoteRow.run({
      id: row.id,
      object_key: objectKey,
      size: head.size,
      sha256: actualSha ?? null,
      completed_at: new Date().toISOString(),
    });
    return publicRecord(getRow.get(row.id));
  }

  async function cleanupUpload(row) {
    if (backend === "s3") {
      await s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: row.upload_key })).catch(() => undefined);
    } else {
      await rm(localPath(row.upload_key), { force: true });
    }
    markFailed.run(row.id);
  }

  function getFile(id) {
    const row = getRow.get(String(id));
    if (!row || row.status !== "active") return undefined;
    return publicRecord(row);
  }

  function getRawRow(id) {
    return getRow.get(String(id));
  }

  async function downloadUrl(fileOrId) {
    const row = typeof fileOrId === "string" ? getRow.get(String(fileOrId)) : getRow.get(String(fileOrId?.id));
    if (!row || row.status !== "active") throw Object.assign(new Error("no such file"), { status: 404 });
    const expiresAt = new Date(Date.now() + downloadTtl * 1000);
    if (backend === "s3") {
      if (filesBaseUrl && cloudfrontKeyPairId && cloudfrontPrivateKey) {
        const resource = `${filesBaseUrl}/${String(row.object_key).split("/").map(encodeURIComponent).join("/")}`;
        return { url: signCloudFrontUrl({ url: resource, keyPairId: cloudfrontKeyPairId, privateKey: cloudfrontPrivateKey, expiresAt }), expiresAt: expiresAt.toISOString() };
      }
      const url = await getSignedUrl(s3, new GetObjectCommand({ Bucket: bucket, Key: row.object_key }), { expiresIn: downloadTtl });
      return { url, expiresAt: expiresAt.toISOString() };
    }
    const exp = Math.floor(expiresAt.getTime() / 1000);
    const sig = createHmac("sha256", localDownloadSecret).update(`${row.id}.${exp}`).digest("hex");
    return {
      url: `/api/files/${encodeURIComponent(row.id)}/content?exp=${exp}&sig=${sig}`,
      expiresAt: expiresAt.toISOString(),
    };
  }

  function verifyLocalDownload(id, exp, sig) {
    if (!Number.isFinite(Number(exp)) || Number(exp) * 1000 < Date.now()) return false;
    const expected = createHmac("sha256", localDownloadSecret).update(`${id}.${Number(exp)}`).digest("hex");
    const got = String(sig ?? "");
    if (got.length !== expected.length) return false;
    return timingSafeEqual(Buffer.from(expected), Buffer.from(got));
  }

  async function writeLocalUpload(id, bytes) {
    const row = getRow.get(String(id));
    if (!row || row.status !== "pending") throw Object.assign(new Error("no such upload"), { status: 404 });
    const path = localPath(row.upload_key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    return publicRecord(row);
  }

  async function readLocalObject(row, { range } = {}) {
    if (backend !== "local" || !row || row.status !== "active") throw Object.assign(new Error("no such file"), { status: 404 });
    const path = localPath(row.object_key);
    const bytes = await readFile(path);
    if (!range) return { bytes, status: 200, headers: { "content-length": String(bytes.length) } };
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) return { bytes, status: 200, headers: { "content-length": String(bytes.length) } };
    const start = match[1] ? Number(match[1]) : 0;
    const end = match[2] ? Math.min(Number(match[2]), bytes.length - 1) : bytes.length - 1;
    if (start > end || start >= bytes.length) {
      return { bytes: Buffer.alloc(0), status: 416, headers: { "content-range": `bytes */${bytes.length}` } };
    }
    const slice = bytes.subarray(start, end + 1);
    return {
      bytes: slice,
      status: 206,
      headers: { "content-range": `bytes ${start}-${end}/${bytes.length}`, "content-length": String(slice.length), "accept-ranges": "bytes" },
    };
  }

  /**
   * Store bytes read from a runtime (for example a plugin attachment) under an immutable object key
   * and an active metadata row, so subsequent reads go straight to the CDN instead of the channel.
   */
  async function cacheObject({ id, agent, sessionId, owner = "cache", name, mime, disposition = "inline", bytes }) {
    const existing = getRow.get(String(id));
    if (existing && existing.status === "active") return publicRecord(existing);
    const cleanedAgent = cleanAgent(agent);
    const cleanedSession = cleanSession(sessionId);
    const cleanedName = cleanName(name);
    const cleanedMime = cleanMime(mime);
    const ext = extname(cleanedName).slice(0, 16) || EXT_BY_MIME[cleanedMime] || "";
    const objectKey = `objects/attachments/${cleanedAgent}/${cleanedSession ?? "_"}/${id}${ext.toLowerCase()}`;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    if (backend === "s3") {
      await s3.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: objectKey,
          Body: bytes,
          ContentType: cleanedMime,
          CacheControl: "public, max-age=31536000, immutable",
          ContentDisposition: `${disposition}; filename="${cleanedName.replace(/["\\]/g, "_")}"`,
        }),
      );
    } else {
      const target = localPath(objectKey);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, bytes);
    }
    const now = new Date().toISOString();
    insertActive.run({
      id: String(id),
      agent: cleanedAgent,
      session: cleanedSession ?? null,
      owner: String(owner ?? "cache"),
      name: cleanedName,
      mime: cleanedMime,
      size: bytes.length,
      sha256,
      object_key: objectKey,
      at: now,
    });
    return publicRecord(getRow.get(String(id)));
  }

  function remove(id) {
    const row = getRow.get(String(id));
    if (!row) return false;
    if (backend === "local") {
      if (row.object_key) void rm(localPath(row.object_key), { force: true });
      if (row.upload_key) void rm(localPath(row.upload_key), { force: true });
    } else if (row.object_key) {
      void s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: row.object_key })).catch(() => undefined);
    }
    removeRow.run(row.id);
    return true;
  }

  function close() {
    db.close();
  }

  return {
    backend,
    maxBytes,
    createUpload,
    completeUpload,
    cacheObject,
    getFile,
    getRawRow,
    downloadUrl,
    verifyLocalDownload,
    writeLocalUpload,
    readLocalObject,
    remove,
    close,
  };
}
