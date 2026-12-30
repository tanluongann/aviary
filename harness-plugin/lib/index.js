// dsh-aviary — the Aviary harness API for DSH (contract 1, see docs/HARNESS-API.md).
//
// A cordis plugin in the same shape as dsh-feishu-mini: `{ name, inject, Config, apply }`. It opens one
// loopback port per instance and answers the contract from the *live* session model — no session log, no
// zstd, no reverse-engineered format.
//
// The plugin only *observes*: it subscribes to `session/event` and keeps a ring of events per session so
// a client can read a transcript. Sending is the one write, and it goes through the same door the Feishu
// surface uses (`agent.steer` while running, `agent.followup` otherwise).

import { createServer } from "node:http";
import { Readable, Writable } from "node:stream";
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, copyFileSync, existsSync, lstatSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, createReadStream, mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { zstdDecompress } from "node:zlib";
import { WebSocket } from "ws";
import { rpc as dshRpc } from "./rpc.js";
import { attachmentMime, attachmentsOf, lastErrorOf, normaliseSender, projectEvents, withUploads } from "./sessions.js";

const unzstd = promisify(zstdDecompress);

/**
 * The host's own `createUserMessage` is `{ ...input, role: 'user', id: randomUUID() }`, frozen. Building
 * it here keeps the plugin dependency-free: a plugin that imports the harness's packages breaks the
 * moment it is installed by a symlink (Node resolves the *real* path, not the profile's node_modules).
 */
const createUserMessage = (input) => Object.freeze({ ...input, role: "user", id: randomUUID() });

/** Attach the voice-turn instruction as DSH's injected next-step context, not inside the user's words. */
const voiceContextMessage = () =>
  createUserMessage({
    content: [{ type: "text", text: VOICE_TURN_INSTRUCTION }],
    source: {
      kind: "voice-call",
      form: "instructions",
      sections: [{ name: "voice-call", text: VOICE_TURN_INSTRUCTION }],
    },
  });

const injectVoiceContext = (agent) => {
  if (agent && typeof agent.inject === "function") agent.inject(voiceContextMessage());
};

export const name = "aviary";
/** The one seam we cannot work without; everything else is feature-detected. */
export const inject = ["agents"];

const MAX_EVENTS = 4000;
const TURN_STATUS_GRACE_MS = 5000;
const BODY_LIMIT = 64 * 1024;
// The one route that carries bytes: 8 MiB decoded files or audio, about 11 MiB as base64 JSON. The
// envelope is raised for the message route only; every other request keeps BODY_LIMIT.
const MAX_MESSAGE_BODY = 12 * 1024 * 1024;
const MAX_FILES = 8;
const MAX_FILE_BYTES = 8 * 1024 * 1024;
// Signed object URLs are fetched off the send request: an agent host on a slow link can take a
// minute or more for a phone photo, and holding the HTTP response open that long made the bridge's
// 50 s timeout (and the window's 55 s one) mark an accepted message "not delivered".
const FILE_FETCH_TIMEOUT_MS = 5 * 60_000;
const FILE_FETCH_ATTEMPTS = 2;
const MAX_MEDIA_BYTES = 8 * 1024 * 1024;
const INBOX = "inbox";
// An artifact is a file the agent writes, not a second API: the plugin projects the HTML it finds.
const ARTIFACT_DIR = "artifacts";
const MAX_ARTIFACTS = 8;
const MAX_ARTIFACT_BYTES = 256 * 1024;
/** A mid-turn line from the agent: heard now, not at the end of the turn. */
const MAX_SAY_CHARS = 4000;
/** The context attached to a spoken turn; source.kind is non-user, so Aviary's transcript hides it. */
const VOICE_TURN_INSTRUCTION =
  "[Voice call — the user is speaking to you live and your reply will be read aloud. " +
  "Reply in the first person as yourself in one or two short, natural spoken sentences. " +
  "Use plain speech: no markdown, lists, tables, code, URLs, file paths, tool names, or raw tool output. " +
  "Do not narrate your process or mention this note. Never refer to yourself as an assistant, a voice model, or a layer behind the voice. " +
  "If something failed or is uncertain, say so briefly.]";

// The agent's own appearance: a small file in its profile dir, with the portrait beside it. The plugin
// reads it (the harness owns the agent's machine); Aviary only ever asks the plugin. A missing or broken
// file is "no appearance", never an error.
const THEME_FILE = "aviary-theme.json";
// The agent's voice for read-aloud and calls (docs/AGENT-VOICE.md): `{voiceId, modelId?}`, its own
// file, read fresh on every request. Missing or broken means "no voice of its own", never an error.
const VOICE_FILE = "aviary-voice.json";
/**
 * Tags are the agent's own too: the same small file it can write with its normal tools
 * (docs/AGENT-TAGS.md). Read fresh on every request, so an agent's edit needs no restart; written
 * atomically when a human saves through Aviary. A missing or broken file is "no tags", never an error.
 */
const TAGS_FILE = "aviary-tags.json";
/**
 * Per-session tags are the same idea at the session level: a map `{ "<sessionId>": ["nsfw"] }` the
 * agent writes on the profile (docs/SESSION-TAGS.md). Read fresh on every request; missing or broken
 * means no session tags, never an error.
 */
const SESSION_TAGS_FILE = "aviary-session-tags.json";
const MAX_TAGS = 12;
const TAG = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,23}$/u;
const IMAGE_TYPES = { gif: "image/gif", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp" };
/** Attachment parts sometimes carry no mime; the file's own extension is then the honest guess. */
const ATTACHMENT_TYPES = {
  ...IMAGE_TYPES,
  svg: "image/svg+xml",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  m4v: "video/x-m4v",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  weba: "audio/webm",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
  html: "text/html",
  pdf: "application/pdf",
};
const MAX_AVATAR = 4 * 1024 * 1024;
const IMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const now = () => new Date().toISOString();

/** A browser filename is a suggestion: keep the base name, drop what a filesystem cannot take. */
function safeFileName(value) {
  const base = String(value ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(/[^\w.\- ]+/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 120);
  return cleaned || "file";
}

/** A MIME can end up in a response header: keep the type, never a control character or a parameter. */
function safeMime(value) {
  const mime = String(value ?? "").replace(/[^\x20-\x7e]/g, "").split(";")[0].trim().toLowerCase().slice(0, 100);
  return /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : "application/octet-stream";
}

/**
 * The browser's zone, if it is the canonical IANA name the host's time-context accepts. A bad zone is
 * dropped rather than passed on: the host throws on a noncanonical value, which would fail the turn.
 */
function canonicalTimeZone(value) {
  if (typeof value !== "string" || value.length > 64) return undefined;
  if (value !== "UTC" && !/^[A-Za-z][A-Za-z0-9_+.-]*(?:\/[A-Za-z0-9_+.-]+)+$/.test(value)) return undefined;
  try {
    const canonical = new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
    return canonical === value ? value : undefined;
  } catch {
    return undefined;
  }
}

/** A session id is a path segment in the inbox; separators and dot-dot are not ids. */
const safeSessionId = (value) =>
  typeof value === "string" && /^[A-Za-z0-9._:-]+$/.test(value) && value !== "." && value !== "..";

/** A title or caption is display text: controls out, length bounded, never empty. */
function cleanTitle(value, fallback) {
  const text = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 200);
  return text || fallback;
}

/** The window's kind for a media file; the MIME decides, not the caller's word. */
const mediaKind = (mime) =>
  mime.startsWith("image/") ? "image" : mime.startsWith("audio/") ? "audio" : mime.startsWith("video/") ? "video" : "file";

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

/**
 * A self-contained panel document for one media or text file. The content panel renders artifacts in a
 * sandbox, so the bytes travel as data URIs; a file too large for the 256 KiB artifact cap is refused
 * by the caller and should use the chat placement instead.
 */
function panelDocument(file, bytes) {
  // An HTML file sent to the panel is a document, not a code sample: render it as itself. The panel
  // already runs artifacts in a sandbox, so the file's own scripts stay inside that sandbox. Wrapping
  // it in `<pre>` showed the markup instead of the page (2026-12-09).
  const looksHtml =
    file.kind === "file" &&
    (file.mime === "text/html" || file.mime === "application/xhtml+xml" || /\.html?$/i.test(file.name || ""));
  if (looksHtml) return bytes.toString("utf8");
  const title = escapeHtml(file.title || file.name);
  const data = `data:${file.mime};base64,${bytes.toString("base64")}`;
  const media =
    file.kind === "image"
      ? `<img src="${data}" alt="${escapeHtml(file.alt || file.title || file.name)}">`
      : file.kind === "audio"
        ? `<audio controls preload="metadata" src="${data}"></audio>`
        : file.kind === "video"
          ? `<video controls preload="metadata" src="${data}"></video>`
          : `<pre>${escapeHtml(bytes.toString("utf8"))}</pre>`;
  const caption = file.alt && file.alt !== file.title ? `<p>${escapeHtml(file.alt)}</p>` : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>:root{color-scheme:light dark}html,body{height:100%;margin:0}body{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;box-sizing:border-box;background:#f7f7f8;color:#1b1b1b;font:14px/1.5 system-ui,sans-serif}@media(prefers-color-scheme:dark){body{background:#161616;color:#eee}h1{color:#eee}p{color:#aaa}}h1{font-size:16px;margin:0;text-align:center}p{margin:0;color:#666;text-align:center}img,video{max-width:100%;max-height:80vh;border-radius:8px}audio{width:min(100%,32rem)}pre{max-width:100%;max-height:80vh;overflow:auto;white-space:pre-wrap;background:rgba(127,127,127,.12);padding:16px;border-radius:8px}</style></head><body><h1>${title}</h1>${media}${caption}</body></html>`;
}

/** A per-session ring of the events a client may read; oldest dropped first. */
function createRing() {
  const bySession = new Map();
  const listeners = new Set();
  return {
    push(sessionId, event) {
      if (!sessionId) return;
      let ring = bySession.get(sessionId);
      if (!ring) {
        ring = { events: [], title: undefined, updatedAt: undefined, turn: undefined };
        bySession.set(sessionId, ring);
      }
      if (event?.type === "session/title" && event.data?.title) {
        // an id is not a title: the host emits the session id as a title while a session is new
        // (measured 2026-12-04, live), and echoing it renames the window's row to a uuid
        const title = String(event.data.title);
        if (title !== sessionId) ring.title = title;
      }
      const receivedAt = Date.now();
      const eventAt = event?.time == null ? receivedAt : new Date(event.time).getTime();
      const at = Number.isFinite(eventAt) ? eventAt : receivedAt;
      if (event?.type === "turn/start" || event?.type === "turn/end") {
        const seq = Number.isFinite(event.seq) && event.seq > 0 ? event.seq : undefined;
        // A future event stamp must not outrank later real events, and seq is the harness's own
        // order when both events carry one (a late/stale start with a bad timestamp cannot override
        // a newer end). An event with no seq falls back to the timestamp. The row's updatedAt still
        // uses the raw event time.
        const orderAt = Math.min(at, receivedAt);
        const current = ring.turn;
        const newer = !current
          ? true
          : current.seq !== undefined && seq !== undefined && current.seq !== seq
            ? seq > current.seq
            : orderAt > current.at || (orderAt === current.at && (seq ?? 0) >= (current.seq ?? 0));
        if (newer) {
          ring.turn = { running: event.type === "turn/start", at: orderAt, seq, observedAt: orderAt };
        }
      }
      if (event?.type && event.type !== "session") ring.events.push(event);
      if (ring.events.length > MAX_EVENTS) ring.events.splice(0, ring.events.length - MAX_EVENTS);
      const stamp = new Date(at).toISOString();
      if (ring.updatedAt === undefined || stamp > ring.updatedAt) ring.updatedAt = stamp;
      for (const listener of listeners) {
        try {
          listener(sessionId, event);
        } catch {
          /* a dead subscriber must not stop the harness */
        }
      }
    },
    read(sessionId) {
      return bySession.get(sessionId);
    },
    ids() {
      return [...bySession.keys()];
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/**
 * The harness's main session. For a DSH profile that is the session its chat surface is bound to (the
 * Feishu binding in the profile dir); a harness without a binding has no main session and says so.
 */
function readPrimaryId(dir) {
  if (!dir) return undefined;
  try {
    const files = readdirSync(dir).filter((f) => f.startsWith("feishu-mini-app-") && f.endsWith(".json"));
    let best;
    let bestAt = 0;
    for (const file of files) {
      const data = JSON.parse(readFileSync(join(dir, file), "utf8"));
      for (const chat of Object.values(data.chats ?? {})) {
        const id = chat?.sessionId;
        if (typeof id === "string" && id) best = id;
      }
      const at = statSync(join(dir, file)).mtimeMs;
      if (at > bestAt) bestAt = at;
    }
    return best;
  } catch {
    return undefined;
  }
}

/** Every session a Feishu chat is bound to; the binding file is the surface's own statement. */
function readFeishuBindings(dir) {
  const ids = new Set();
  if (!dir) return ids;
  try {
    const files = readdirSync(dir).filter((f) => f.startsWith("feishu-mini-app-") && f.endsWith(".json"));
    for (const file of files) {
      const data = JSON.parse(readFileSync(join(dir, file), "utf8"));
      for (const chat of Object.values(data.chats ?? {})) {
        const id = chat?.sessionId;
        if (typeof id === "string" && id) ids.add(id);
      }
    }
  } catch {
    /* a missing or broken binding is "no Feishu sessions", never a reason to fail the plugin */
  }
  return ids;
}

const json = (res, status, body) => {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(payload);
};

async function readBody(req, limit = BODY_LIMIT) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk);
  }
  if (chunks.length === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("body is not JSON");
  }
}

/**
 * A ServerResponse the channel can drive without a socket: the same handler runs, the same bytes are
 * collected, and `finish` is the reply. Keeping one handler is what makes the channel's contract
 * identical to the loopback one instead of a second implementation that drifts.
 */
class Collector extends Writable {
  constructor() {
    super();
    this.chunks = [];
    this.status = 200;
    this.headers = {};
  }
  _write(chunk, _encoding, callback) {
    this.chunks.push(Buffer.from(chunk));
    callback();
  }
  writeHead(status, headers) {
    this.status = status;
    if (headers && typeof headers === "object") this.headers = { ...headers };
    return this;
  }
  setHeader(name, value) {
    this.headers[name] = value;
  }
  getHeader(name) {
    return this.headers[name];
  }
  hasHeader(name) {
    return name in this.headers;
  }
  removeHeader(name) {
    delete this.headers[name];
  }
  flushHeaders() {}
}

/** A byte range a media element asked for, clamped to the file; `undefined` means the whole thing. */
function parseRange(header, size) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header ?? "").trim());
  if (!match) return undefined;
  let start = match[1] === "" ? undefined : Number(match[1]);
  let end = match[2] === "" ? undefined : Number(match[2]);
  if (start === undefined && end === undefined) return undefined;
  if (start === undefined) {
    start = Math.max(0, size - end);
    end = size - 1;
  } else if (end === undefined) {
    end = size - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end < start || start >= size) return undefined;
  return { start, end: Math.min(end, size - 1) };
}

/** The bytes and metadata of an attachment response, or a reason it cannot be served. */
function attachmentBody(part) {
  const mime =
    attachmentMime(part) ||
    ATTACHMENT_TYPES[extname(String(part.path ?? "")).slice(1).toLowerCase()] ||
    "application/octet-stream";
  const headers = {
    "content-type": mime,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    // a top-level HTML/SVG attachment must not run script on the bridge's origin
    "content-security-policy": "sandbox",
    "content-disposition": /^(image|audio|video)\//.test(mime) || mime === "application/pdf" || mime === "application/x-pdf" ? "inline" : "attachment",
  };
  if (typeof part.path === "string" && part.path.startsWith("/")) {
    try {
      const info = statSync(part.path);
      if (!info.isFile()) return undefined;
      return { mime, headers, path: part.path, size: info.size };
    } catch {
      return undefined;
    }
  }
  if (typeof part.data === "string") {
    const base64 = part.data.includes(",") ? part.data.split(",")[1] : part.data;
    const bytes = Buffer.from(base64, "base64");
    return { mime, headers, bytes, size: bytes.length };
  }
  return undefined;
}

/** Send a buffered/streamed attachment with the range a browser asked for. */
function sendAttachment(req, res, body) {
  const range = req.headers.range ? parseRange(req.headers.range, body.size) : undefined;
  if (req.headers.range && !range) {
    res.writeHead(416, { ...body.headers, "content-range": `bytes */${body.size}` });
    return res.end();
  }
  const status = range ? 206 : 200;
  const headers = {
    ...body.headers,
    "accept-ranges": "bytes",
    "content-length": String(range ? range.end - range.start + 1 : body.size),
    ...(range ? { "content-range": `bytes ${range.start}-${range.end}/${body.size}` } : {}),
  };
  res.writeHead(status, headers);
  if (req.method === "HEAD") return res.end();
  if (body.path) {
    createReadStream(body.path, range ? { start: range.start, end: range.end } : undefined)
      .on("error", () => res.destroy())
      .pipe(res);
    return;
  }
  res.end(range ? body.bytes.subarray(range.start, range.end + 1) : body.bytes);
}

/**
 * @param ctx cordis context
 * @param config schema-resolved config
 */
export function apply(ctx, config = {}) {
  const log = ctx.logger ?? console;
  // The loopback server is a debug door only. Production runs channel-only unless `debug_port` (or the
  // legacy `port`) is set explicitly; the channel handler does not need a listener.
  const debugPort = config.debug_port !== undefined ? Number(config.debug_port) : config.port !== undefined ? Number(config.port) : undefined;
  const host = String(config.host ?? "127.0.0.1");
  const ring = createRing();
  let startedAt = Date.now();

  if (config.mode === "off") {
    log.info?.("aviary: mode off — row mounted but inert");
    return;
  }

  const agents = () => ctx.get?.("agents");
  // The harness's durable schedule service, when this profile mounts `@deepseek-ai/dsh-schedule`.
  // It is looked up lazily: plugins mount in order, and a profile without the service is an agent
  // with no schedules rather than a failed boot.
  const scheduleService = () => {
    try {
      return ctx.get?.("schedule");
    } catch {
      return undefined;
    }
  };
  const profileDir = ctx.profileContext?.dir;
  // `profileContext.home` is the DSH root (~/.dsh); the profile's workspace is one level under it, and
  // that is the cwd a session's store directory (and its persisted header) is keyed by
  const profileName = ctx.profileContext?.name;
  const dshRoot = ctx.profileContext?.home ?? join(homedir(), ".dsh");
  // The command an agent types to message through Aviary from this harness: the client that ships beside
  // this plugin when it is there, else the fleet's shared copy, else whatever is on the PATH. A bare
  // command name is on nobody's PATH by default — an agent got `a2a: command not found` from the
  // prompt below and spent a minute searching the disk before finding the script through another
  // agent's skill folder. The client's older name is tried last, for a fleet copy not replaced yet.
  const aviaryCommand = (() => {
    try {
      const beside = join(dirname(fileURLToPath(import.meta.url)), "..");
      const candidates = [
        join(beside, "aviary.py"),
        join(dshRoot, "scripts", "aviary.py"),
        join(beside, "a2a.py"),
        join(dshRoot, "scripts", "a2a.py"),
      ];
      for (const candidate of candidates) {
        try {
          if (statSync(candidate).isFile()) return `python3 ${candidate}`;
        } catch {
          /* not here; try the next one */
        }
      }
    } catch {
      /* loaded under another URL scheme; the PATH is all that is left */
    }
    return "aviary";
  })();
  const workspaceCwd = profileName ? join(dshRoot, profileName) : undefined;
  // The persisted store is the harness's own. The plugin reads it here; the bridge never does.
  // DSH 0.3 canonicalizes the workspace path before keying the store directory, so a symlinked
  // profile workspace can live under the canonical root while older sessions sit under the
  // configured one; read both (deduped) so old and new sessions both survive a restart.
  const storeRoots = (() => {
    if (!workspaceCwd) return [];
    const base = join(dshRoot, "sessions");
    const rootFor = (cwd) => join(base, `--${cwd.slice(1).replaceAll("/", "-")}--`);
    const roots = [rootFor(workspaceCwd)];
    try {
      const canonical = rootFor(realpathSync(workspaceCwd));
      if (!roots.includes(canonical)) roots.push(canonical);
    } catch {
      /* the workspace may not exist yet; the configured root still applies */
    }
    return roots;
  })();
  const webStartup = (() => {
    try {
      return ctx.webStartup ?? ctx.get?.("webStartup");
    } catch {
      return undefined;
    }
  })();
  const rpcPort = Number(config.rpc ?? webStartup?.port ?? 0) || undefined;
  const credentialsFile = process.env.AVIARY_DSH_CREDENTIALS ?? join(dshRoot, ".credentials.yaml");
  const logCache = new Map();
  let rpcCache = { at: 0, rows: undefined };
  const primaryId = readPrimaryId(profileDir);
  const feishuBound = readFeishuBindings(profileDir);
  // The profile's pin (`session.config`) is the agent's own address: cron, task timers and the
  // self-improve pass resolve it live. It is not a dream lane and not a chat — Aviary reads it as
  // **scheduled work**. The dream lane is a fresh `aviary-dream-*` session born by the nightly trigger
  // (2026-12-11).
  let pinCache = { at: 0, id: undefined };
  const pinnedSessionId = () => {
    if (Date.now() - pinCache.at < 30_000) return pinCache.id;
    let id;
    try {
      const text = readFileSync(join(workspaceCwd ?? profileDir ?? "", "session.config"), "utf8");
      const match = /^\s*SESSION_ID=(\S+)/m.exec(text);
      if (match && match[1].startsWith("session-")) id = match[1];
    } catch {
      /* no pin is just no system session */
    }
    pinCache = { at: Date.now(), id };
    return id;
  };
  const isDreamSession = (sessionId) => sessionId.startsWith("aviary-dream-");
  // A peer conversation lives in its own session (`a2a-<sender>-<agent>`), opened when a message from
  // that peer first arrives; a delegation is a subagent row the harness reports. Both are between
  // agents, read-only here.
  //
  // A sender id is whatever the hub admits: a short slug that may carry `.`, `_` or `-` (a service
  // account, an agent created with a hyphenated id). A harness session id keeps only `[A-Za-z0-9_]` and
  // the pair name needs a sender that holds no `-`, so those three characters are written `_2e`, `_5f`
  // and `_2d`. A plain id is its own encoding, so every pair session that already exists keeps its name.
  const A2A_PEER_ESCAPES = { _2e: ".", _5f: "_", _2d: "-" };
  const a2aPeerToken = (senderId) => String(senderId).replace(/[._-]/g, (char) => `_${char.charCodeAt(0).toString(16)}`);
  const a2aPeerIdOf = (token) => token.replace(/_2e|_5f|_2d/g, (code) => A2A_PEER_ESCAPES[code]);
  const peerOf = (sessionId) => {
    if (!sessionId.startsWith("a2a-")) return undefined;
    const match = /^a2a-([A-Za-z0-9_]+)-/.exec(sessionId);
    if (!match) return undefined;
    // The session map names the sender exactly; an older session without an entry is read from its name.
    const remembered = a2aSessions.get(sessionId);
    const sender = typeof remembered?.peer === "string" && remembered.peer ? remembered.peer : remembered?.senderId;
    return { id: typeof sender === "string" && sender ? sender : a2aPeerIdOf(match[1]) };
  };
  const lineageOf = (row) =>
    row?.origin === "subagent" && typeof row.parentSessionId === "string" && row.parentSessionId
      ? { parentId: row.parentSessionId }
      : undefined;
  // The only durable surface facts in this store are the prefixes, the Feishu binding file and the
  // harness's own delegation rows. A subagent/child session is work INSIDE its parent user session, not
  // a conversation between two agents: it stays `other` (internal), with `lineage.parentId` naming the
  // session it belongs to. `a2a` is only a peer exchange, which gets its own `a2a-<sender>-<agent>` id.
  const surfaceOf = (sessionId) =>
    isDreamSession(sessionId)
      ? "dreaming"
      : sessionId.startsWith("aviary-")
        ? "aviary"
        : sessionId.startsWith("fm-app-") || feishuBound.has(sessionId)
          ? "feishu"
          : sessionId.startsWith("a2a-")
            ? "a2a"
            : "other";
  const acceptsTurnsOf = (sessionId) => !isDreamSession(sessionId) && sessionId.startsWith("aviary-");
  /**
   * What the agent has put on display: regular `.html` files directly in `<workspace>/artifacts/`.
   * Writing a file is the producer surface — the agent already has tools for that — and the window
   * sandboxes the markup. A symlink, a dotfile, a giant file or a non-HTML file is not an artifact.
   */
  const artifactMeta = (dir) => {
    try {
      const value = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
      return value && typeof value === "object" && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  };
  const artifactsFor = (sessionId, { html = true } = {}) => {
    // An artifact belongs to the session that made it: one folder per session, never the agent's root.
    if (!safeSessionId(sessionId)) return [];
    const dir = join(workspaceCwd ?? profileDir ?? ".", ARTIFACT_DIR, sessionId);
    // The artifact folder itself must stay inside the workspace's artifacts directory (a symlinked
    // folder would otherwise project files from outside the workspace).
    try {
      const base = realpathSync(join(workspaceCwd ?? profileDir ?? ".", ARTIFACT_DIR));
      const real = realpathSync(dir);
      if (real !== base && !real.startsWith(base + sep)) return [];
    } catch {
      return [];
    }
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return [];
    }
    const meta = artifactMeta(dir);
    return entries
      .filter((entry) => entry.isFile() && !entry.name.startsWith(".") && entry.name.toLowerCase().endsWith(".html"))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, MAX_ARTIFACTS)
      .flatMap((entry) => {
        try {
          const path = join(dir, entry.name);
          const info = statSync(path);
          if (info.size === 0 || info.size > MAX_ARTIFACT_BYTES) return [];
          // A metadata-only read skips the file body: the detail that carries the transcript must not
          // pay for every artifact's HTML; the artifacts route reads them when the panel asks.
          const artifact = {
            id: entry.name,
            kind: "html",
            title: entry.name.replace(/\.html$/i, ""),
            revision: `${info.mtimeMs}-${info.size}`,
            ...(html ? { html: readFileSync(path, "utf8") } : {}),
          };
          const extra = meta[entry.name];
          if (extra && extra.open === "auto") {
            artifact.open = "auto";
            if (typeof extra.sessionId === "string") artifact.sessionId = extra.sessionId;
          }
          return [artifact];
        } catch {
          return [];
        }
      });
  };
  /** One artifact by id, without reading its siblings: the panel's on-demand fallback. */
  const artifactOne = (sessionId, artifactId) => {
    if (!safeSessionId(sessionId)) return undefined;
    if (!artifactId || artifactId.startsWith(".") || !artifactId.toLowerCase().endsWith(".html")) return undefined;
    if (artifactId.includes("/") || artifactId.includes("\\")) return undefined;
    const dir = join(workspaceCwd ?? profileDir ?? ".", ARTIFACT_DIR, sessionId);
    const path = join(dir, artifactId);
    try {
      const base = realpathSync(join(workspaceCwd ?? profileDir ?? ".", ARTIFACT_DIR));
      const realDir = realpathSync(dir);
      if (realDir !== base && !realDir.startsWith(base + sep)) return undefined;
      // lstat, not stat: a symlink named *.html must not expose a file outside the artifact folder
      const info = lstatSync(path);
      if (!info.isFile() || info.size === 0 || info.size > MAX_ARTIFACT_BYTES) return undefined;
      const artifact = {
        id: artifactId,
        kind: "html",
        title: artifactId.replace(/\.html$/i, ""),
        revision: `${info.mtimeMs}-${info.size}`,
        html: readFileSync(path, "utf8"),
      };
      const extra = artifactMeta(dir)[artifactId];
      if (extra && extra.open === "auto") {
        artifact.open = "auto";
        if (typeof extra.sessionId === "string") artifact.sessionId = extra.sessionId;
      }
      return artifact;
    } catch {
      return undefined;
    }
  };

  // Uploaded files live in the agent's own workspace, where its tools already look. The sidecar is the
  // plugin's own record of which message carried which file: the model saw a pointer, the window sees
  // the attachment, and a restart can still project the transcript it wrote.
  const inboxOf = (sessionId) => join(workspaceCwd ?? profileDir ?? ".", INBOX, sessionId);
  const uploadsBySession = new Map();
  const uploadsFor = (sessionId) => {
    let map = uploadsBySession.get(sessionId);
    if (map) return map;
    map = new Map();
    try {
      const text = readFileSync(join(inboxOf(sessionId), "uploads.jsonl"), "utf8");
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (row && typeof row.id === "string" && Array.isArray(row.files)) map.set(row.id, row.files);
        } catch {
          /* a torn line is not a reason to hide the rest */
        }
      }
    } catch {
      /* no inbox yet */
    }
    uploadsBySession.set(sessionId, map);
    return map;
  };
  const writeUploads = (sessionId, files) => {
    const dir = inboxOf(sessionId);
    mkdirSync(dir, { recursive: true });
    return files.map((file, index) => {
      const name = safeFileName(file.name);
      // A screenshot pasted from the clipboard can arrive with an empty or generic mime; the name
      // still says what it is, and the attachment route plus the window both need the right type.
      const mime = attachmentMime({ name, mimeType: file.mime }) || "application/octet-stream";
      const path = join(dir, `${randomUUID()}-${index}-${name}`);
      writeFileSync(path, file.bytes, { flag: "wx" });
      return { name, mime, kind: mediaKind(mime), path };
    });
  };
  const rememberUploads = (sessionId, messageId, records) => {
    uploadsFor(sessionId).set(messageId, records);
    try {
      appendFileSync(join(inboxOf(sessionId), "uploads.jsonl"), `${JSON.stringify({ id: messageId, at: now(), files: records })}\n`);
    } catch {
      /* the model still has the pointer even if the sidecar cannot be written */
    }
  };
  // Outbound media: the agent points at a file; the plugin copies it into its own inbox. `placement:
  // chat` queues it for the next assistant message, `panel` writes a self-contained artifact.
  const outboundBySession = new Map();
  const outboundFor = (sessionId) => {
    let state = outboundBySession.get(sessionId);
    if (state) return state;
    const queue = new Map();
    const attached = new Map();
    const records = new Map();
    const addAttached = (record, seq) => {
      const n = Number(seq);
      if (!record || !Number.isFinite(n)) return;
      const list = attached.get(n) ?? [];
      if (!list.some((item) => item.id === record.id)) list.push(record);
      attached.set(n, list);
    };
    try {
      const text = readFileSync(join(inboxOf(sessionId), "outbound.jsonl"), "utf8");
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (!row || typeof row.id !== "string") continue;
          if (row.type === "queued") {
            records.set(row.id, row);
            queue.set(row.id, row);
          } else if (row.type === "attached") {
            const record = records.get(row.id) ?? queue.get(row.id);
            queue.delete(row.id);
            if (record) addAttached(record, row.seq);
          }
        } catch {
          /* a torn line is not a reason to hide the rest */
        }
      }
    } catch {
      /* nothing queued yet */
    }
    state = { queue, attached, addAttached };
    outboundBySession.set(sessionId, state);
    return state;
  };
  const rememberMedia = (sessionId, record) => {
    outboundFor(sessionId).queue.set(record.id, record);
    try {
      mkdirSync(inboxOf(sessionId), { recursive: true });
      appendFileSync(join(inboxOf(sessionId), "outbound.jsonl"), `${JSON.stringify({ type: "queued", ...record })}\n`);
    } catch {
      /* the in-memory queue still works for this process */
    }
  };
  const takeMedia = (sessionId, seq) => {
    const state = outboundFor(sessionId);
    const records = [...state.queue.values()];
    for (const record of records) {
      state.queue.delete(record.id);
      state.addAttached(record, seq);
      try {
        appendFileSync(join(inboxOf(sessionId), "outbound.jsonl"), `${JSON.stringify({ type: "attached", id: record.id, seq, at: now() })}\n`);
      } catch {
        /* the record was consumed in memory at least */
      }
    }
    return records;
  };
  const mediaParts = (records) =>
    records.map((file) => ({
      type: file.partType ?? file.kind,
      path: file.path,
      mimeType: file.mime,
      name: file.title,
      alt: file.alt,
      ...(file.artifact ? { artifact: file.artifact } : {}),
    }));
  const mediaPartKey = (part) =>
    [part?.type ?? "", part?.path ?? "", part?.name ?? "", part?.artifact ?? ""].join("\u0000");
  const mergeMedia = (event, parts) => {
    if (!parts.length) return event;
    const holder = event.data?.message ?? event.data;
    const content = Array.isArray(holder?.content) ? holder.content : [];
    const merged = [...content, ...parts];
    return event.data?.message
      ? { ...event, data: { ...event.data, message: { ...event.data.message, content: merged } } }
      : { ...event, data: { ...event.data, content: merged } };
  };
  const attachMedia = (sessionId, event) => {
    if (event?.type !== "assistant/message") return event;
    const records = takeMedia(sessionId, event.seq);
    if (records.length === 0) return event;
    return mergeMedia(event, mediaParts(records));
  };
  // The sidecar is durable, the live ring is not: after a restart, re-attach the media recorded as
  // attached to an assistant event so a cold transcript keeps its pictures, music and clips.
  const withOutbound = (sessionId, events) => {
    const state = outboundFor(sessionId);
    if (state.attached.size === 0) return events;
    return events.map((event) => {
      if (event?.type !== "assistant/message") return event;
      const records = state.attached.get(Number(event.seq));
      if (!records?.length) return event;
      const holder = event.data?.message ?? event.data;
      const content = Array.isArray(holder?.content) ? holder.content : [];
      const counts = new Map();
      for (const part of content) {
        const key = mediaPartKey(part);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const extra = [];
      for (const part of mediaParts(records)) {
        const key = mediaPartKey(part);
        const have = counts.get(key) ?? 0;
        if (have > 0) {
          counts.set(key, have - 1);
          continue;
        }
        extra.push(part);
      }
      return mergeMedia(event, extra);
    });
  };
  // Mid-turn say: the agent posts a line while its turn runs. It is durable in the session's inbox and
  // is pushed to the SSE subscribers immediately; the transcript projection merges it with the log.
  const saysBySession = new Map();
  const saysFor = (sessionId) => {
    let says = saysBySession.get(sessionId);
    if (says) return says;
    says = [];
    try {
      const text = readFileSync(join(inboxOf(sessionId), "says.jsonl"), "utf8");
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (!row || typeof row.id !== "string" || typeof row.text !== "string" || typeof row.at !== "string") continue;
          says.push({ id: row.id, role: "assistant", text: row.text, at: row.at });
        } catch {
          /* a torn line is not a reason to hide the rest */
        }
      }
    } catch {
      /* nothing said yet */
    }
    saysBySession.set(sessionId, says);
    return says;
  };
  const rememberSay = (sessionId, text) => {
    const item = { id: `say-${randomUUID()}`, role: "assistant", text, at: now() };
    saysFor(sessionId).push(item);
    try {
      mkdirSync(inboxOf(sessionId), { recursive: true });
      appendFileSync(join(inboxOf(sessionId), "says.jsonl"), `${JSON.stringify({ id: item.id, at: item.at, text })}\n`);
    } catch {
      /* the line is still on screen for this process */
    }
    return item;
  };
  const sayListeners = new Set();
  const subscribeSays = (listener) => {
    sayListeners.add(listener);
    return () => sayListeners.delete(listener);
  };
  // Closing a chat is an Aviary-side visibility flag, not a harness archive: it hides the session from
  // the rail while the agent page keeps it behind the closed toggle. It is reversible and survives a
  // plugin restart. The file lives in the profile, beside the agent's appearance file.
  const CLOSED_FILE = "aviary-closed.json";
  let closedCache;
  const closedSet = () => {
    if (closedCache) return closedCache;
    closedCache = new Set();
    try {
      const raw = JSON.parse(readFileSync(join(profileDir ?? ".", CLOSED_FILE), "utf8"));
      if (Array.isArray(raw?.ids)) for (const id of raw.ids) if (typeof id === "string" && safeSessionId(id)) closedCache.add(id);
    } catch {
      /* no file yet */
    }
    return closedCache;
  };
  const persistClosed = () => {
    if (!profileDir) return;
    try {
      const target = join(profileDir, CLOSED_FILE);
      const temp = `${target}.tmp`;
      writeFileSync(temp, JSON.stringify({ ids: [...closedSet()] }));
      renameSync(temp, target);
    } catch {
      /* the in-memory flag still applies to this process */
    }
  };
  const closedListeners = new Set();
  const subscribeClosed = (listener) => {
    closedListeners.add(listener);
    return () => closedListeners.delete(listener);
  };

  // A session can run several independent jobs at once, so progress is a list keyed by the agent's own
  // stable task id, not one session-wide bar. The file lives in the session's inbox (like says) and the
  // latest entry per id wins, so an estimate change moves one task and leaves its siblings alone.
  const PROGRESS_FILE = "progress.json";
  const PROGRESS_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
  const MAX_PROGRESS_TASKS = 12;
  const progressBySession = new Map();
  const progressFor = (sessionId) => {
    let tasks = progressBySession.get(sessionId);
    if (tasks) return tasks;
    tasks = [];
    try {
      const raw = JSON.parse(readFileSync(join(inboxOf(sessionId), PROGRESS_FILE), "utf8"));
      const cutoff = Date.now() - 10 * 60 * 1000;
      if (Array.isArray(raw?.tasks)) {
        for (const task of raw.tasks) {
          if (!task || typeof task.id !== "string" || !PROGRESS_ID.test(task.id)) continue;
          if (typeof task.label !== "string" || !task.label.trim()) continue;
          if (!["active", "done", "failed"].includes(task.state)) continue;
          // a finished task is feedback for a few minutes, not a permanent row in the file
          if (task.state !== "active" && Date.parse(task.updatedAt) < cutoff) continue;
          tasks.push(task);
        }
      }
    } catch {
      /* no progress yet */
    }
    progressBySession.set(sessionId, tasks);
    return tasks;
  };
  const persistProgress = (sessionId) => {
    try {
      const dir = inboxOf(sessionId);
      mkdirSync(dir, { recursive: true });
      const target = join(dir, PROGRESS_FILE);
      const temp = `${target}.tmp`;
      writeFileSync(temp, JSON.stringify({ tasks: progressFor(sessionId) }));
      renameSync(temp, target);
    } catch {
      /* the in-memory list still applies to this process */
    }
  };
  const progressListeners = new Set();
  const subscribeProgress = (listener) => {
    progressListeners.add(listener);
    return () => progressListeners.delete(listener);
  };
  const notifyProgress = (sessionId, payload) => {
    for (const listener of progressListeners) listener(sessionId, payload);
  };

  const attachSays = (items, sessionId) => {
    const says = saysFor(sessionId);
    if (says.length === 0) return items;
    const seen = new Set(items.map((item) => item.id));
    const extra = says.filter((item) => !seen.has(item.id));
    if (extra.length === 0) return items;
    return [...items, ...extra].sort((a, b) => String(a.at ?? "").localeCompare(String(b.at ?? "")));
  };

  const writePanelArtifact = (file, open, sessionId) => {
    let bytes;
    try {
      bytes = readFileSync(file.path);
    } catch {
      return undefined;
    }
    const html = panelDocument(file, bytes);
    if (Buffer.byteLength(html) > MAX_ARTIFACT_BYTES) return undefined;
    if (!safeSessionId(sessionId)) return undefined;
    const dir = join(workspaceCwd ?? profileDir ?? ".", ARTIFACT_DIR, sessionId);
    mkdirSync(dir, { recursive: true });
    const name = `${safeFileName(file.title || file.name).replace(/\.html$/i, "") || "media"}.html`;
    writeFileSync(join(dir, name), html);
    const meta = artifactMeta(dir);
    if (open === "auto") meta[name] = { open: "auto", sessionId };
    else delete meta[name];
    try {
      writeFileSync(join(dir, "meta.json"), JSON.stringify(meta));
    } catch {
      /* the artifact still opens by click even if the marker cannot be written */
    }
    return name;
  };
  /** The agent's appearance file, validated: (theme, source image name). */
  const appearance = () => {
    if (!profileDir) return { theme: {}, name: undefined };
    let value;
    try {
      value = JSON.parse(readFileSync(join(profileDir, THEME_FILE), "utf8"));
    } catch {
      return { theme: {}, name: undefined };
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return { theme: {}, name: undefined };
    const theme = {};
    if (Number.isInteger(value.hue) && value.hue >= 0 && value.hue < 360) theme.hue = value.hue;
    const input = typeof value.avatar === "string" ? { image: value.avatar } : value.avatar;
    let name;
    if (input && typeof input === "object" && !Array.isArray(input)) {
      const avatar = {};
      if (Number.isInteger(input.hue) && input.hue >= 0 && input.hue < 360) avatar.hue = input.hue;
      if (typeof input.initials === "string" && /^[A-Za-z]{1,3}$/.test(input.initials)) avatar.initials = input.initials.toUpperCase();
      if (typeof input.image === "string" && IMAGE_NAME.test(input.image) && IMAGE_TYPES[input.image.split(".").pop()?.toLowerCase() ?? ""]) {
        try {
          const stat = statSync(join(profileDir, input.image));
          if (stat.size > 0 && stat.size <= MAX_AVATAR) {
            avatar.image = "/avatar";
            avatar.version = `${stat.size}-${Math.round(stat.mtimeMs)}`;
            name = input.image;
          }
        } catch {
          /* the file is named but not there: no portrait */
        }
      }
      if (Object.keys(avatar).length > 0) theme.avatar = avatar;
    }
    return { theme, name };
  };
  /** The agent's voice file, validated: only a safe voice id (and optional model) leaves. */
  const agentVoice = () => {
    if (!profileDir) return {};
    let value;
    try {
      value = JSON.parse(readFileSync(join(profileDir, VOICE_FILE), "utf8"));
    } catch {
      return {};
    }
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    const voiceInput = typeof value.voiceId === "string" ? value.voiceId : typeof value.voice === "string" ? value.voice : "";
    const modelInput = typeof value.modelId === "string" ? value.modelId : typeof value.model === "string" ? value.model : "";
    const out = {};
    if (/^[A-Za-z0-9_-]{1,80}$/.test(voiceInput.trim())) out.voiceId = voiceInput.trim();
    if (/^[A-Za-z0-9._-]{1,60}$/.test(modelInput.trim())) out.modelId = modelInput.trim();
    return out.voiceId ? out : {};
  };

  // ---- the agent's tags (its own file; the plugin validates, nothing else reads it) ----
  const cleanTag = (value) => (typeof value === "string" ? value.trim().replace(/^#+/, "").trim() : "");
  const tagProblem = (value) => {
    const tag = cleanTag(value);
    if (!tag) return "a tag cannot be empty";
    if (tag.length > 24) return "a tag is at most 24 characters";
    if (!TAG.test(tag)) return "a tag uses letters, numbers and . _ - only";
    return undefined;
  };
  const normaliseTagList = (input) => {
    const list = Array.isArray(input) ? input : Array.isArray(input?.tags) ? input.tags : [];
    const out = [];
    const seen = new Set();
    for (const value of list) {
      const tag = cleanTag(value);
      if (tagProblem(tag)) continue;
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(tag);
      if (out.length === MAX_TAGS) break;
    }
    return out;
  };
  const readTags = () => {
    if (!profileDir) return [];
    let raw;
    try {
      raw = JSON.parse(readFileSync(join(profileDir, TAGS_FILE), "utf8"));
    } catch {
      return [];
    }
    return normaliseTagList(raw);
  };
  /** What the agent's session-tags file says, read fresh; accepts `{sessions:{id:[...]}}` or a bare map. */
  const readSessionTagMap = () => {
    const map = new Map();
    if (!profileDir) return map;
    let raw;
    try {
      raw = JSON.parse(readFileSync(join(profileDir, SESSION_TAGS_FILE), "utf8"));
    } catch {
      return map;
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return map;
    const source = raw.sessions && typeof raw.sessions === "object" && !Array.isArray(raw.sessions) ? raw.sessions : raw;
    for (const [id, value] of Object.entries(source)) {
      if (!safeSessionId(id)) continue;
      const tags = normaliseTagList(Array.isArray(value) ? value : value?.tags);
      if (tags.length) map.set(id, tags);
    }
    return map;
  };
  const validateTags = (input) => {
    if (!Array.isArray(input)) return { error: "tags must be a list" };
    const tags = [];
    const seen = new Set();
    for (const value of input) {
      const problem = tagProblem(value);
      if (problem) return { error: problem };
      const tag = cleanTag(value);
      const key = tag.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      tags.push(tag);
    }
    if (tags.length > MAX_TAGS) return { error: `${MAX_TAGS} tags at most` };
    return { tags };
  };
  const writeTags = (tags) => {
    if (!profileDir) throw new Error("no profile directory");
    mkdirSync(profileDir, { recursive: true });
    const target = join(profileDir, TAGS_FILE);
    const temp = `${target}.tmp`;
    writeFileSync(temp, JSON.stringify({ tags }));
    renameSync(temp, target);
  };

  // ---- the harness's own scheduled work ----
  // DSH's `schedule` service holds durable reminders (one-shot, every, daily, weekly, cron) bound to
  // a Session id, but the domain is host-wide: another profile's tasks share the same store. Only
  // this agent's own sessions are listed, using the same ownership rule as its sessions list.
  const shortClock = (value) => {
    const match = /^(\d{2}):(\d{2})/.exec(String(value ?? ""));
    return match ? `${match[1]}:${match[2]}` : String(value ?? "");
  };
  const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const formatEvery = (seconds) => {
    const n = Number(seconds);
    if (!Number.isFinite(n) || n <= 0) return "";
    if (n < 60) return `${Math.round(n)}s`;
    if (n < 3600) return `${Math.round(n / 60)}m`;
    if (n < 86_400) return `${Math.round(n / 3600)}h`;
    return `${Math.round(n / 86_400)}d`;
  };
  const cadenceOf = (entry) => {
    const zone = typeof entry.timeZone === "string" && entry.timeZone ? ` · ${entry.timeZone}` : "";
    if (entry.kind === "daily") return `daily ${shortClock(entry.time)}${zone}`;
    if (entry.kind === "weekly") {
      const days = Array.isArray(entry.weekdays)
        ? entry.weekdays.map((day) => WEEKDAY_NAMES[Number(day) - 1]).filter(Boolean).join(", ")
        : "";
      return `weekly ${days ? `${days} ` : ""}${shortClock(entry.time)}${zone}`;
    }
    if (entry.kind === "cron") return `cron ${entry.expression ?? ""}${zone}`.trim();
    if (entry.kind === "every") return `every ${formatEvery(entry.everySeconds)}`.trim();
    if (entry.kind === "at" || entry.kind === "after") return "one-shot";
    return typeof entry.kind === "string" ? entry.kind : "";
  };

  /** attachment bodies seen while projecting, keyed `${sessionId}/${id}` */
  const attachmentBodies = new Map();
  const liveOf = (sessionId) => {
    try {
      const live = agents()?.get?.(sessionId);
      return live?.agent ?? live;
    } catch {
      return undefined;
    }
  };
  /**
   * Bring a cold session back before a send. DSH ≥0.3 has an explicit resume path, `resolveAgent`;
   * its `create` now only reuses a blank session and silently mints a different id for a real one.
   * Older hosts without `resolveAgent` keep the create path as a compatibility fallback.
   */
  const loadColdAgent = async (sessionId) => {
    const controller = ctx.get?.("sessionController");
    if (!controller) return undefined;
    if (typeof controller.resolveAgent === "function") {
      try {
        const found = await controller.resolveAgent(sessionId);
        if (found?.error) {
          log.warn?.(`aviary: could not resume session ${sessionId}: ${String(found.error.message ?? found.error)}`);
          return undefined;
        }
        const resumed = found?.agent ?? (typeof found?.id === "string" ? found : undefined);
        if (!resumed) return undefined;
        const matches =
          resumed.id === sessionId ||
          resumed.session?.header?.id === sessionId ||
          resumed.session?.id === sessionId ||
          liveOf(sessionId) === resumed;
        return matches ? resumed : undefined;
      } catch (error) {
        log.warn?.(`aviary: resume failed for session ${sessionId}: ${error?.message ?? String(error)}`);
        return undefined;
      }
    }
    const cwd = workspaceCwd ?? ctx.profileContext?.cwd;
    if (typeof controller.create === "function" && cwd) {
      try {
        const created = await controller.create({ sessionId, cwd });
        // A create that returned a different session is the regression, not a load of this one.
        if (created?.sessionId && created.sessionId !== sessionId) return undefined;
      } catch {
        /* a session that cannot be loaded falls through to the 409 below */
      }
      return liveOf(sessionId);
    }
    return undefined;
  };

  // Uploaded files arriving by signed URL are fetched in the background. The session reads as
  // running while the bytes are on their way, and the agent only gets the message once every file
  // is in its inbox — so a slow link delays the turn instead of failing the send.
  const pendingUploads = new Map(); // sessionId -> { count, at }
  const pendingUploadMark = (sessionId, delta) => {
    const current = pendingUploads.get(sessionId);
    const count = (current?.count ?? 0) + delta;
    if (count > 0) pendingUploads.set(sessionId, { count, at: current?.at ?? Date.now() });
    else pendingUploads.delete(sessionId);
  };
  const pendingUploadAt = (sessionId) => {
    const hit = pendingUploads.get(sessionId);
    return hit ? new Date(hit.at).toISOString() : undefined;
  };
  const pendingUploadActive = (sessionId) => (pendingUploads.get(sessionId)?.count ?? 0) > 0;

  const downloadUploadFile = async (file, index) => {
    let lastError;
    for (let attempt = 0; attempt < FILE_FETCH_ATTEMPTS; attempt += 1) {
      try {
        const response = await fetch(file.url, { signal: AbortSignal.timeout(FILE_FETCH_TIMEOUT_MS) });
        if (!response.ok) throw new Error(`the download answered ${response.status}`);
        let bytes;
        if (response.body) {
          const chunks = [];
          let size = 0;
          for await (const piece of response.body) {
            const part = Buffer.from(piece);
            size += part.length;
            if (size > MAX_FILE_BYTES) throw Object.assign(new Error("file is too large"), { tooLarge: true });
            chunks.push(part);
          }
          bytes = Buffer.concat(chunks, size);
        } else {
          bytes = Buffer.from(await response.arrayBuffer());
        }
        if (bytes.length === 0) throw Object.assign(new Error("file is empty"), { tooLarge: true });
        if (bytes.length > MAX_FILE_BYTES) throw Object.assign(new Error("file is too large"), { tooLarge: true });
        return { name: file.name, mime: file.mime, bytes };
      } catch (error) {
        lastError = error;
        // A timeout or a bad size is not a blip worth repeating; a refused connection is.
        if (error?.tooLarge || error?.name === "TimeoutError" || error?.name === "AbortError") break;
        if (attempt + 1 < FILE_FETCH_ATTEMPTS) await new Promise((resolve) => setTimeout(resolve, 600));
      }
    }
    throw new Error(`could not download file ${index + 1}: ${String(lastError?.message ?? lastError)}`);
  };

  const deliverUploadMessage = async ({ sessionId, text, zone, sender, inline, remote, voice }) => {
    pendingUploadMark(sessionId, 1);
    try {
      const downloaded = await Promise.all(remote.map((file, index) => downloadUploadFile(file, index)));
      const total =
        inline.reduce((sum, file) => sum + file.bytes.length, 0) +
        downloaded.reduce((sum, file) => sum + file.bytes.length, 0);
      if (total > MAX_FILE_BYTES) throw new Error("files are too large; 8 MiB in total");
      // The files land in the agent's own workspace; the model gets a pointer, never a part it cannot
      // represent. The window gets the bytes back through the projection (withUploads).
      const records = writeUploads(sessionId, [...inline, ...downloaded]);
      const pointer = records.length ? `Attached:\n${records.map((file) => `- ${file.name}: ${file.path}`).join("\n")}` : "";
      const content = [text, pointer].filter(Boolean).join("\n\n");
      const source = {
        kind: "user",
        ...(zone ? { rpcId: randomUUID(), clientTimeZone: zone } : {}),
        ...(sender ? { sender } : {}),
      };
      const message = createUserMessage({ content: [{ type: "text", text: content }], source });
      let agent = liveOf(sessionId);
      if (!agent) agent = await loadColdAgent(sessionId);
      if (!agent) throw new Error("this harness could not load that session");
      if (records.length) rememberUploads(sessionId, message.id, records);
      if (voice) injectVoiceContext(agent);
      if (agent.status === "running") {
        if (voice) {
          if (typeof agent.cancel === "function") agent.cancel({ kind: "user" }, { keepInbox: true });
          else if (typeof agent.interrupt === "function") agent.interrupt();
          else if (typeof agent.stop === "function") agent.stop();
          if (typeof agent.followup === "function") agent.followup(message);
          else agent.steer?.(message);
        } else {
          agent.steer?.(message);
        }
      } else agent.followup?.(message);
    } finally {
      pendingUploadMark(sessionId, -1);
    }
  };

  // ---- Aviary communication adapter (docs/AVIARY-MESSAGES.md) --------------------------
  // The hub is the authority for every request; this plugin maps it into the DSH pair session and
  // reports lifecycle transitions back over the authenticated HTTP door. It never talks to another
  // agent's plugin, DSH port or session store. No bridge/token means a local-only plugin: inbound
  // requests still run, but outbound and state reports answer 501/unavailable.
  const agentId = ctx.profileContext?.name ?? ctx.profileContext?.instance ?? "dsh";
  // Onboarding writes the runtime credentials to a 0600 enrollment file; explicit config wins.
  const enrolledConfig = (() => {
    const candidates = [
      profileDir ? join(profileDir, "aviary-enroll.json") : undefined,
      workspaceCwd ? join(workspaceCwd, "aviary-enroll.json") : undefined,
    ].filter(Boolean);
    for (const path of candidates) {
      try {
        const value = JSON.parse(readFileSync(path, "utf8"));
        if (value && typeof value === "object" && !Array.isArray(value)) return value;
      } catch {
        /* a missing or broken enrollment file leaves the plugin local-only */
      }
    }
    return {};
  })();
  const bridgeBase =
    typeof config.bridge === "string" && config.bridge.trim()
      ? config.bridge.trim().replace(/\/$/, "")
      : typeof enrolledConfig.bridge === "string"
        ? enrolledConfig.bridge.trim().replace(/\/$/, "")
        : "";
  const runtimeToken =
    typeof config.token === "string" && config.token.trim()
      ? config.token.trim()
      : typeof enrolledConfig.token === "string"
        ? enrolledConfig.token.trim()
        : "";
  const a2aRequests = new Map();
  // Smart sessions: a purpose gets its own session; a fresh open session for the same peer + purpose is
  // reused, an older or closed one stays in the list and a new one is created (chooseSession below).
  const A2A_SESSION_REUSE_MS = Number(process.env.AVIARY_A2A_SESSION_REUSE_MS ?? 24 * 60 * 60 * 1000) || 24 * 60 * 60 * 1000;
  // Which session belongs to which peer and purpose: `a2a-…` pair sessions and, with `chat: true`, the
  // chats an agent's own messages opened. Entries written before chats existed carry `senderId` for `peer`.
  const a2aSessions = new Map();
  const a2aSessionsPath = profileDir ? join(profileDir, "aviary-a2a-sessions.json") : undefined;
  const saveA2aSessions = () => {
    if (!a2aSessionsPath) return;
    try {
      mkdirSync(profileDir, { recursive: true });
      const rows = {};
      const known = new Set(knownIds());
      for (const [id, meta] of a2aSessions) {
        if (known.size && !known.has(id)) continue;
        rows[id] = meta;
      }
      const tmp = `${a2aSessionsPath}.tmp`;
      writeFileSync(tmp, JSON.stringify({ sessions: rows }, null, 2), { mode: 0o600 });
      renameSync(tmp, a2aSessionsPath);
    } catch {
      /* the harness session is the source of truth; the sidecar only remembers the purpose mapping */
    }
  };
  (() => {
    try {
      const value = JSON.parse(readFileSync(a2aSessionsPath, "utf8"));
      for (const [id, meta] of Object.entries(value?.sessions ?? {})) {
        if (!meta || typeof meta !== "object") continue;
        a2aSessions.set(id, meta);
      }
    } catch {
      /* no prior session map */
    }
  })();
  const a2aStatePath = profileDir ? join(profileDir, "aviary-a2a-requests.json") : undefined;
  const saveA2aState = () => {
    if (!a2aStatePath) return;
    try {
      mkdirSync(profileDir, { recursive: true });
      const rows = {};
      for (const [id, record] of a2aRequests) {
        if (record.state === "completed" || record.state === "failed" || record.state === "cancelled") continue;
        rows[id] = record;
      }
      const tmp = `${a2aStatePath}.tmp`;
      writeFileSync(tmp, JSON.stringify({ requests: rows }), { mode: 0o600 });
      renameSync(tmp, a2aStatePath);
    } catch {
      /* the hub is the durable record; a sidecar miss must not stop delivery */
    }
  };
  (() => {
    try {
      const value = JSON.parse(readFileSync(a2aStatePath, "utf8"));
      for (const [id, record] of Object.entries(value?.requests ?? {})) {
        if (record && typeof record === "object" && typeof record.sessionId === "string") a2aRequests.set(id, record);
      }
    } catch {
      /* no prior requests */
    }
  })();
  const a2aHubCall = async (method, path, body) => {
    if (!bridgeBase || !runtimeToken) {
      return { ok: false, status: 501, body: { error: "Aviary bridge is not configured for this plugin" } };
    }
    try {
      const response = await fetch(`${bridgeBase}${path}`, {
        method,
        headers: { authorization: `Bearer ${runtimeToken}`, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(20_000),
      });
      const text = await response.text();
      let parsed;
      try {
        parsed = text ? JSON.parse(text) : {};
      } catch {
        parsed = { raw: text.slice(0, 500) };
      }
      return { ok: response.ok, status: response.status, body: parsed };
    } catch (error) {
      return { ok: false, status: 502, body: { error: String(error?.message ?? error) } };
    }
  };
  const a2aReport = async (requestId, payload) => {
    const result = await a2aHubCall("POST", `/api/a2a/runtime/requests/${encodeURIComponent(requestId)}/state`, payload);
    if (!result.ok) {
      log.warn?.(`aviary: a2a state report failed for ${requestId}: ${String(result.body?.error ?? result.status)}`);
    }
    return result;
  };
  /** Upload one file's bytes to the hub object store; returns the object ref fields. */
  const a2aUploadBytes = async ({ name, mime, bytes }) => {
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const ticketResult = await a2aHubCall("POST", "/api/a2a/runtime/uploads", {
      name,
      mime,
      size: bytes.length,
      sha256,
    });
    if (!ticketResult.ok) {
      throw Object.assign(new Error(String(ticketResult.body?.error ?? "upload ticket failed")), {
        status: ticketResult.status,
      });
    }
    const ticket = ticketResult.body;
    const uploadUrl = /^https?:\/\//i.test(ticket.upload?.url ?? "")
      ? ticket.upload.url
      : `${bridgeBase}${ticket.upload?.url ?? ""}`;
    const put = await fetch(uploadUrl, {
      method: ticket.upload?.method ?? "PUT",
      headers: { ...(ticket.upload?.headers ?? {}), "content-type": mime },
      body: bytes,
      signal: AbortSignal.timeout(30_000),
    });
    if (!put.ok) throw Object.assign(new Error(`upload failed (${put.status})`), { status: 502 });
    const done = await a2aHubCall("POST", `/api/a2a/runtime/uploads/${encodeURIComponent(ticket.id)}/complete`, {});
    if (!done.ok) {
      throw Object.assign(new Error(String(done.body?.error ?? "upload completion failed")), { status: done.status });
    }
    const file = done.body;
    return {
      objectId: file.objectId ?? file.id,
      name: file.name ?? name,
      mime: file.mime ?? mime,
      size: file.size ?? bytes.length,
      ...(file.sha256 ?? sha256 ? { sha256: file.sha256 ?? sha256 } : {}),
    };
  };
  /** Upload agent workspace files to the hub object store; returns object refs for message parts. */
  const a2aUploadFiles = async (files) => {
    if (!Array.isArray(files) || files.length === 0) return [];
    const root = realpathSync(workspaceCwd ?? profileDir ?? ".");
    const out = [];
    let total = 0;
    for (const raw of files) {
      if (!raw || typeof raw !== "object") throw Object.assign(new Error("each file must be an object"), { status: 400 });
      if (typeof raw.objectId === "string" && raw.objectId) {
        out.push(raw);
        continue;
      }
      const source = typeof raw.path === "string" ? raw.path : typeof raw.file === "string" ? raw.file : "";
      if (!source) throw Object.assign(new Error("a file needs a path"), { status: 400 });
      const candidate = isAbsolute(source) ? source : join(root, source);
      let real;
      let info;
      try {
        real = realpathSync(candidate);
        info = statSync(real);
      } catch {
        throw Object.assign(new Error(`no such file: ${source} (looked for ${candidate} inside the workspace ${root})`), {
          status: 404,
        });
      }
      if (real !== root && !real.startsWith(root + sep)) {
        throw Object.assign(new Error("path is outside the agent's workspace"), { status: 403 });
      }
      if (!info.isFile() || info.size === 0) throw Object.assign(new Error("not a regular non-empty file"), { status: 400 });
      if (info.size > MAX_FILE_BYTES) throw Object.assign(new Error("file is too large; 8 MiB"), { status: 413 });
      total += info.size;
      if (total > MAX_FILE_BYTES) throw Object.assign(new Error("files are too large; 8 MiB in total"), { status: 413 });
      const name = safeFileName(raw.name ?? basename(real));
      const mime = safeMime(raw.mime ?? ATTACHMENT_TYPES[extname(real).slice(1).toLowerCase()]);
      const bytes = await readFile(real);
      out.push(await a2aUploadBytes({ name, mime, bytes }));
    }
    return out;
  };
  /**
   * Upload HTML artifacts from the workspace to the object store as `artifact` refs. The bytes are
   * the artifact snapshot at send time; the ref keeps its id, session and title so the peer's client
   * renders it as an artifact instead of a raw file, and only one reference travels.
   */
  const a2aUploadArtifacts = async (artifacts) => {
    if (!Array.isArray(artifacts) || artifacts.length === 0) return [];
    const root = realpathSync(workspaceCwd ?? profileDir ?? ".");
    const artifactsRoot = join(root, "artifacts");
    const out = [];
    let total = 0;
    for (const raw of artifacts) {
      if (!raw || typeof raw !== "object") throw Object.assign(new Error("each artifact must be an object"), { status: 400 });
      if (typeof raw.objectId === "string" && raw.objectId) {
        out.push({ type: "artifact", ...raw });
        continue;
      }
      const source = typeof raw.path === "string" ? raw.path : typeof raw.file === "string" ? raw.file : "";
      if (!source) throw Object.assign(new Error("an artifact needs a path"), { status: 400 });
      const candidate = isAbsolute(source) ? source : join(root, source);
      let real;
      let info;
      try {
        real = realpathSync(candidate);
        info = statSync(real);
      } catch {
        throw Object.assign(new Error(`no such artifact: ${source} (looked for ${candidate} inside the workspace ${root})`), {
          status: 404,
        });
      }
      if (real !== root && !real.startsWith(root + sep)) {
        throw Object.assign(new Error("path is outside the agent's workspace"), { status: 403 });
      }
      if (!info.isFile() || info.size === 0) throw Object.assign(new Error("not a regular non-empty file"), { status: 400 });
      if (info.size > MAX_ARTIFACT_BYTES) throw Object.assign(new Error("artifact is too large; 256 KiB"), { status: 413 });
      total += info.size;
      if (total > MAX_ARTIFACT_BYTES) throw Object.assign(new Error("artifacts are too large; 256 KiB in total"), { status: 413 });
      const fileName = basename(real);
      if (!/\.html?$/i.test(fileName)) throw Object.assign(new Error("an artifact must be an HTML file (.html)"), { status: 400 });
      const name = safeFileName(raw.name ?? fileName);
      const bytes = await readFile(real);
      const stored = await a2aUploadBytes({ name, mime: "text/html", bytes });
      const insideArtifacts = real.startsWith(artifactsRoot + sep);
      const relative = insideArtifacts ? real.slice(artifactsRoot.length + 1).split(sep) : [];
      const artifactId =
        typeof raw.artifactId === "string" && raw.artifactId.trim()
          ? raw.artifactId.trim()
          : relative.length === 2
            ? relative[1]
            : fileName;
      const sessionId =
        typeof raw.sessionId === "string" && raw.sessionId.trim()
          ? raw.sessionId.trim()
          : relative.length === 2
            ? relative[0]
            : undefined;
      const title =
        typeof raw.title === "string" && raw.title.trim()
          ? raw.title.trim()
          : fileName.replace(/\.html?$/i, "").replace(/[-_]+/g, " ").trim() || "artifact";
      out.push({
        type: "artifact",
        ...stored,
        artifactId,
        ...(sessionId ? { sessionId } : {}),
        title,
      });
    }
    return out;
  };

  /**
   * Fetch file parts into a workspace inbox, for both directions: a request's attachments for the
   * agent that received it, and an answer's files for the agent that asked. One entry per file
   * part — `path` when the bytes are on disk, `note` saying why not. With `reuse` the files keep
   * their names and a copy already fetched is used again instead of being fetched twice.
   */
  const a2aFetchFiles = async (dir, parts, { reuse = false } = {}) => {
    const due = (Array.isArray(parts) ? parts : []).filter((part) => part?.type === "file" || part?.type === "artifact");
    if (due.length === 0) return [];
    mkdirSync(dir, { recursive: true });
    const out = [];
    let total = 0;
    for (const [index, part] of due.entries()) {
      const name = safeFileName(part.name ?? part.title ?? part.objectId ?? `file-${index + 1}`);
      const entry = { part, name, path: undefined, note: undefined };
      out.push(entry);
      let target = join(dir, `${randomUUID()}-${name}`);
      if (reuse) {
        const dot = name.lastIndexOf(".");
        const stem = dot > 0 ? name.slice(0, dot) : name;
        const extension = dot > 0 ? name.slice(dot) : "";
        let candidate = name;
        for (let n = 2; out.some((other) => other.path === join(dir, candidate)); n += 1) candidate = `${stem}-${n}${extension}`;
        target = join(dir, candidate);
        if (existsSync(target)) {
          entry.path = target;
          continue;
        }
      }
      if (typeof part.url !== "string" || !/^https?:\/\//i.test(part.url)) {
        entry.note = `attachment unavailable${part.objectId ? ` (objectId ${part.objectId})` : ""}`;
        continue;
      }
      try {
        const response = await fetch(part.url, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok) throw new Error(`download failed (${response.status})`);
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length === 0 || bytes.length > MAX_FILE_BYTES) throw new Error("bad attachment size");
        total += bytes.length;
        if (total > MAX_FILE_BYTES) throw new Error("total attachments exceed 8 MiB");
        writeFileSync(target, bytes, { flag: "wx" });
        entry.path = target;
      } catch (error) {
        entry.note = `could not attach (${String(error?.message ?? error)})`;
      }
    }
    return out;
  };

  /** A received request's attachments; the prompt carries their local paths. */
  const a2aDownloadFiles = async (sessionId, parts) => {
    const entries = await a2aFetchFiles(inboxOf(sessionId), parts);
    return entries.length ? `Attached:\n${entries.map((entry) => `- ${entry.name}: ${entry.path ?? entry.note}`).join("\n")}` : "";
  };

  /**
   * The files in an answer to a request this agent sent, fetched once into `inbox/<request id>/` and
   * named by `path` on each part, so the client can hand the agent a file it can open.
   */
  const a2aPlaceAnswerFiles = async (detail) => {
    const requestId = detail?.request?.id;
    const parts = (Array.isArray(detail?.messages) ? detail.messages : [])
      .filter((message) => message?.kind === "result" || message?.kind === "error")
      .flatMap((message) => (Array.isArray(message.parts) ? message.parts : []))
      .filter((part) => part?.type === "file" || part?.type === "artifact");
    if (!requestId || parts.length === 0) return;
    for (const { part, path, note } of await a2aFetchFiles(inboxOf(requestId), parts, { reuse: true })) {
      if (path) part.path = path;
      else if (note) part.note = note;
    }
  };

  const a2aText = (content) => {
    if (typeof content === "string") return content.trim();
    if (!Array.isArray(content)) return "";
    return content
      .filter((part) => part && part.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .join("\n")
      .trim();
  };
  const a2aPurposeOf = (request, thread) => {
    const candidates = [
      request?.metadata?.purpose,
      thread?.metadata?.purpose,
      request?.intent && request.intent !== "message" ? request.intent : "",
    ];
    for (const value of candidates) {
      if (typeof value === "string" && value.trim()) return value.trim().slice(0, 80);
    }
    return "";
  };
  const a2aPurposeSlug = (purpose) =>
    String(purpose ?? "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
  const a2aPrompt = (request, message, thread) => {
    const parts = Array.isArray(message?.parts) ? message.parts : [];
    const body = parts
      .map((part) => {
        if (part?.type === "text") return String(part.text ?? "");
        if (part?.type === "data") return `data: ${JSON.stringify(part.data)}`;
        if (part?.type === "file") {
          return `file: ${part.name ?? part.objectId} (${part.mime ?? "application/octet-stream"}, objectId ${part.objectId})`;
        }
        if (part?.type === "artifact") {
          return `artifact: ${part.title ?? part.name ?? part.objectId} (${part.mime ?? "text/html"}, objectId ${part.objectId})`;
        }
        return "";
      })
      .filter(Boolean)
      .join("\n\n");
    const requester = request?.requester ? `${request.requester.kind}:${request.requester.id}` : "unknown";
    const purpose = a2aPurposeOf(request, thread);
    const lines = [
      `[Aviary request ${request?.id ?? "?"}]`,
      `from: ${requester}`,
      `intent: ${request?.intent ?? "message"}`,
      ...(purpose ? [`purpose: ${purpose}`] : []),
      ...(Array.isArray(request?.topics) && request.topics.length ? [`topics: ${request.topics.join(", ")}`] : []),
      "",
      body,
      "",
      "---",
      "This is a request from another agent through Aviary. Reply in this turn or, when the work outlives the turn, record the final answer with the client:",
      `  ${aviaryCommand} reply ${request?.id ?? "<request-id>"} --text "<final answer>"`,
      "When the requester asked for a file, add --file <path in this workspace> for each one; to share an HTML artifact from this workspace, add --artifact <path> instead.",
      `Interim status, display only:  ${aviaryCommand} progress ${request?.id ?? "<request-id>"} --label "<status>"`,
      `The client speaks as this agent; do not use --from. If you do not call reply, the last assistant text at the end of your turn is reported as a turn-end completion.`,
      `Discover who you can talk to and their interests with:  ${aviaryCommand} agents`,
    ];
    return lines.join("\n");
  };
  /** `a2a-<sender>-<agent>`, with the sender written so the name holds only what a session id may. */
  const a2aPairBase = (senderId) => `a2a-${a2aPeerToken(senderId)}-${agentId}`;
  const a2aPairSession = (senderId, purpose = "") => {
    const base = a2aPairBase(senderId);
    const slug = a2aPurposeSlug(purpose);
    return slug ? `${base}-${slug}` : base;
  };
  const a2aMatchesPair = (sessionId, senderId) => {
    const base = a2aPairBase(senderId);
    return sessionId === base || sessionId.startsWith(`${base}-`);
  };
  /**
   * The purpose a session was opened for: what the sidecar recorded or, for a pair session older than
   * the sidecar, what its name says. A session with none is a general conversation.
   */
  const purposeOfSession = (sessionId) => {
    const meta = a2aSessions.get(sessionId);
    if (typeof meta?.purpose === "string") return meta.purpose.trim().toLowerCase();
    const peer = peerOf(sessionId);
    if (!peer) return "";
    const base = `${a2aPairBase(peer.id)}-`;
    return sessionId.startsWith(base) ? a2aPurposeSlug(sessionId.slice(base.length)) : "";
  };
  // The words a conversation is about: a pair session's purpose, a chat's title. Short words and the
  // words every message has carry no context.
  const STOPWORDS = new Set(
    "about after again also been before being could does each else from have into just like made make more most much must over same should some such than that them then they this those through were what when where which while will with would your".split(
      " ",
    ),
  );
  const wordsOf = (value) => {
    const words = new Set();
    for (const word of String(value ?? "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)) {
      if (word.length >= 4 && !STOPWORDS.has(word)) words.add(word);
    }
    return words;
  };
  const contextWordsOf = (sessionId, projected) => wordsOf(peerOf(sessionId) ? purposeOfSession(sessionId) : projected?.title);
  /**
   * When a session was last used for its peer: the later of the sidecar's record and what the harness
   * last wrote in it. An older pair session with neither was the plain pair name, where everything went.
   */
  const lastUsedOf = (sessionId, projected) => {
    const times = [a2aSessions.get(sessionId)?.lastUsedAt, projected?.updatedAt]
      .map((value) => Date.parse(value ?? ""))
      .filter(Number.isFinite);
    if (times.length) return Math.max(...times);
    return sessionId === a2aPairBase(peerOf(sessionId)?.id ?? "") ? Date.now() : 0;
  };
  /** A pair session name not taken yet: `a2a-<peer>-<agent>[-<purpose>]`, then `-2`, `-3`. */
  const freshPairName = (peer, purpose) => {
    const base = a2aPairSession(peer, purpose);
    let candidate = base;
    let suffix = 2;
    while (knownIds().includes(candidate) || a2aSessions.has(candidate) || closedSet().has(candidate)) {
      candidate = `${base}-${suffix}`;
      suffix += 1;
    }
    return candidate;
  };
  /**
   * What a chat opened for a message is called until the harness titles it: the purpose, else the
   * message's first line.
   */
  const chatTitleOf = (purpose, text) => {
    const line =
      String(purpose ?? "").trim() || String(text ?? "").split("\n").find((part) => part.trim())?.trim() || "";
    return line.length > 60 ? `${line.slice(0, 60).replace(/\s+\S*$/, "")}…` : line;
  };
  /**
   * Make a session real through the harness's OWN creation path: it resolves the default model and
   * composes the agent's preset and tools. A bare `agents.create` makes an agent with no provider/model,
   * so its first turn dies at the provider check (measured live 2026-12-04) — a session that cannot run.
   * Returns the id asked for and whatever the harness handed back (a host may return the agent itself).
   */
  const createSession = async ({ sessionId, cwd = workspaceCwd ?? profileDir, agentPreset } = {}) => {
    const controller = ctx.get?.("sessionController");
    if (controller && typeof controller.create === "function") {
      const made = await controller.create({ sessionId, cwd, ...(agentPreset ? { agentPreset } : {}) });
      return { sessionId, made };
    }
    const service = agents();
    if (!service || typeof service.create !== "function") {
      throw Object.assign(new Error("this harness cannot create sessions"), { status: 501 });
    }
    const model = ctx.get?.("agentDefaultModel")?.currentSelection?.();
    const agentOptions = model?.provider && model?.model ? { provider: model.provider, model: model.model } : undefined;
    await service.create({ sessionId, meta: { cwd }, ...(agentOptions ? { agentOptions } : {}) });
    return { sessionId };
  };
  const a2aRememberSession = (sessionId, senderId, purpose, threadId) => {
    const previous = a2aSessions.get(sessionId);
    const at = now();
    a2aSessions.set(sessionId, {
      ...(previous ?? { createdAt: at }),
      peer: senderId,
      purpose: String(purpose ?? ""),
      ...(threadId ? { threadId } : {}),
      lastUsedAt: at,
    });
    saveA2aSessions();
  };
  /** A chat this agent said a line in, for the same record: which person, which purpose, what it is called. */
  const rememberChatSession = (sessionId, { peer, purpose = "", threadId, title } = {}) => {
    const previous = a2aSessions.get(sessionId);
    const at = now();
    a2aSessions.set(sessionId, {
      ...(previous ?? { createdAt: at }),
      chat: true,
      peer,
      purpose: String(purpose ?? ""),
      ...(previous?.title || title ? { title: previous?.title || title } : {}),
      ...(threadId ? { threadId } : {}),
      lastUsedAt: at,
    });
    saveA2aSessions();
  };
  // Request ids of lines already said, so the hub's at-least-once delivery says one line once.
  const a2aSaid = new Map();
  /** A pair session ready for a turn: live, else resumed cold, else created. */
  const a2aEnsureSession = async (sessionId) => {
    let agent = liveOf(sessionId) ?? (await loadColdAgent(sessionId));
    if (!agent) {
      let made;
      try {
        made = (await createSession({ sessionId })).made;
        if (made?.sessionId && made.sessionId !== sessionId) throw new Error("the harness created a different session");
      } catch (error) {
        log.warn?.(`aviary: a2a pair session create failed: ${error?.message ?? error}`);
      }
      agent = liveOf(sessionId) ?? made?.agent ?? (made?.id === sessionId ? made : undefined) ?? (await loadColdAgent(sessionId));
    }
    if (!agent) throw Object.assign(new Error("could not load the pair session"), { status: 409 });
    ring.push(sessionId, { type: "session", seq: 0, time: Date.now(), data: { id: sessionId } });
    return agent;
  };
  // ---- one routine decides where a message to a peer goes ------------------------------------
  // The same ladder for a conversation with another agent (a pair session, `a2a-…`) and with a person
  // (a chat): the session the caller named, else the one already used for this purpose, else — for a
  // message that names no purpose — the one whose words fit the message's, else the most recent, else a
  // new one. A rung that has nothing, or names a session that cannot be used, steps down to the next.
  //
  // A conversation opened for a purpose belongs to that purpose. It is a candidate only for a message
  // that declares the same one, and a message that declares one never falls into another's: it uses that
  // purpose's session or gets a new one. What a message without a purpose may use is a general
  // conversation — a chat the person started, a pair session with no purpose.
  //
  // Usable means not closed and, for a pair session, live or used within the reuse window: an old cold
  // pair session keeps its history and is left alone. A chat is usable for as long as it is open.
  const chooseSession = async ({ surface, peer, purpose = "", topics = [], text = "", boundId }) => {
    const declared = String(purpose ?? "").trim().toLowerCase();
    const candidates = knownIds().filter((id) => (surface === "pair" ? a2aMatchesPair(id, peer) : acceptsTurnsOf(id)));
    const rows = await rpcRows();
    const projected = new Map(candidates.map((id) => [id, sessionOf(id, rows?.get(id))]));
    const lastUsed = (id) => lastUsedOf(id, projected.get(id));
    const usable = (id) =>
      Boolean(id) &&
      candidates.includes(id) &&
      !closedSet().has(id) &&
      (surface !== "pair" || Boolean(liveOf(id)) || Date.now() - lastUsed(id) <= A2A_SESSION_REUSE_MS);
    const newestFirst = (ids) => ids.sort((a, b) => lastUsed(b) - lastUsed(a));
    const decision = (sessionId, via) => ({ sessionId, via });
    const tried = [];
    if (boundId) {
      if (usable(boundId)) return decision(boundId, "named");
      const kind = surface === "pair" ? "pair session" : "chat";
      tried.push(
        !candidates.includes(boundId)
          ? `the named ${kind} ${boundId} is not this agent's`
          : closedSet().has(boundId)
            ? `the named ${kind} ${boundId} is closed`
            : `the named ${kind} ${boundId} was last used more than ${Math.round(A2A_SESSION_REUSE_MS / 3_600_000)} h ago`,
      );
    }
    if (declared) {
      const match = newestFirst(candidates.filter((id) => usable(id) && purposeOfSession(id) === declared))[0];
      if (match) return decision(match, "purpose");
      tried.push(`no open session for the purpose "${declared}"`);
    } else {
      const open = candidates.filter((id) => usable(id) && !purposeOfSession(id));
      if (!open.length) tried.push("no open conversation yet");
      const wanted = wordsOf([...(Array.isArray(topics) ? topics : []), text].filter(Boolean).join(" "));
      if (wanted.size && open.length) {
        const scored = open
          .map((id) => {
            const about = contextWordsOf(id, projected.get(id));
            let overlap = 0;
            for (const word of about) if (wanted.has(word)) overlap += 1;
            return { id, overlap };
          })
          .filter((entry) => entry.overlap > 0)
          .sort((a, b) => b.overlap - a.overlap);
        // Clear means two words in common and more than any other conversation's.
        if (scored[0]?.overlap >= 2 && scored[0].overlap > (scored[1]?.overlap ?? 0)) return decision(scored[0].id, "context");
        tried.push(`no open conversation is clearly about ${[...wanted].slice(0, 3).join(", ")}`);
      }
      const recent = newestFirst(open)[0];
      if (recent) return decision(recent, "recent");
    }
    const sessionId = surface === "pair" ? freshPairName(peer, declared) : `aviary-${randomUUID()}`;
    try {
      await createSession({ sessionId });
    } catch (error) {
      throw Object.assign(
        new Error(
          `no session could take this message: ${tried.join("; ")}; creating a new one failed: ${error?.message ?? error}`,
        ),
        { status: 409 },
      );
    }
    ring.push(sessionId, { type: "session", seq: 0, time: Date.now(), data: { id: sessionId } });
    return decision(sessionId, "new");
  };
  const a2aOpenFor = (sessionId) => {
    let found;
    for (const record of a2aRequests.values()) {
      if (record.sessionId !== sessionId) continue;
      if (!["delivered", "started", "progress"].includes(record.state)) continue;
      if (!found || String(record.at ?? "").localeCompare(String(found.at ?? "")) < 0) found = record;
    }
    return found;
  };
  const a2aOnSessionEvent = (sessionId, event) => {
    if (!event?.type) return;
    const record = a2aOpenFor(sessionId);
    if (!record) return;
    try {
      if (event.type === "turn/start") {
        if (record.state === "delivered" && !record.explicit) {
          record.state = "started";
          record.at = now();
          saveA2aState();
          void a2aReport(record.requestId, { state: "started", provenance: "harness" });
        }
      } else if (event.type === "assistant/message") {
        const text = a2aText(event?.data?.message?.content ?? event?.data?.content);
        if (text) record.lastAssistantText = text.slice(0, 20_000);
      } else if (event.type === "turn/end") {
        if (record.explicit) return;
        const reason = event?.data?.reason;
        record.at = now();
        if (reason && reason.kind === "error") {
          record.state = "failed";
          saveA2aState();
          const message = String(reason?.error?.message ?? "turn failed").slice(0, 2000);
          void a2aReport(record.requestId, { state: "failed", error: message, provenance: "turn_end" });
        } else {
          record.state = "completed";
          saveA2aState();
          void a2aReport(record.requestId, {
            state: "completed",
            provenance: "turn_end",
            result: { text: record.lastAssistantText ?? "" },
          });
        }
      }
    } catch (error) {
      log.warn?.(`aviary: a2a event handling failed: ${error?.message ?? error}`);
    }
  };

  const describe = () => {
    const schedules = scheduleService() !== undefined;
    return {
    contract: 1,
    agent: ctx.profileContext?.name ?? ctx.profileContext?.instance ?? "dsh",
    runtime: {
      id: `dsh-${ctx.profileContext?.name ?? ctx.profileContext?.instance ?? "instance"}`,
      kind: "dsh",
      instance: ctx.profileContext?.name ?? ctx.profileContext?.instance ?? "instance",
      host: "localhost",
      endpoint: debugPort ? `${host}:${debugPort}` : "channel",
    },
    primarySessionId: primaryId,
    // no `voice`: DSH's providers accept text and image content. An audio part is unrepresentable
    // (`UNSUPPORTED_CONTENT`, measured live 2026-12-07) and poisons every later turn in that session;
    // the browser dictates instead. The contract keeps `voice` for a harness whose model takes audio.
    capabilities: ["sessions", "transcript", "steering", "interrupt", "progress", "stream", "create", "attachments", "files", "artifacts", "media", "theme", "tags", "a2a", ...(schedules ? ["schedules"] : [])],
    // What a message may carry. `files` is the plugin making bytes readable to the agent; `images`
    // would mean the model sees the picture, which this fleet has not measured, so it is false.
    accepts: { text: true, images: false, files: true, audio: false },
    // The handshake is also the discovery surface: an agent should not have to guess `/attachments`.
    routes: {
      describe: "GET /describe",
      health: "GET /health",
      sessions: "GET /sessions",
      session: "GET /sessions/:id?before=<seq>",
      create: "POST /sessions",
      message: "POST /sessions/:id/messages",
      interrupt: "POST /sessions/:id/interrupt",
      closed: "GET /closed",
      close: "POST /sessions/:id/close",
      unclose: "POST /sessions/:id/unclose",
      attachments: "GET /attachments/:session/:id",
      media: "POST /sessions/:id/media",
      say: "POST /sessions/:id/say",
      progress: "GET|POST /sessions/:id/progress",
      progressRemove: "DELETE /sessions/:id/progress/:taskId",
      events: "GET /events",
      theme: "GET /theme",
      voice: "GET /voice",
      avatar: "GET /avatar",
      tags: "GET|PUT /tags",
      ...(schedules ? { schedules: "GET /schedules" } : {}),
      a2aRequests: "POST /a2a/requests",
      a2aToPerson: "POST /a2a/to-person",
      a2aSend: "POST /a2a/send",
      a2aThreads: "GET /a2a/threads",
      a2aSessions: "GET /a2a/sessions",
      a2aAgents: "GET /a2a/agents",
      a2aAdmin: "POST /a2a/admin",
      a2aRequest: "GET /a2a/requests/:id",
      a2aReply: "POST /a2a/requests/:id/reply",
      a2aProgress: "POST /a2a/requests/:id/progress",
      a2aCancel: "POST /a2a/requests/:id/cancel",
    },
    a2a: {
      contract: 1,
      accepts: ["text", "data", "file", "artifact"],
      completion: ["explicit", "turn_end"],
    },
    // what the plugin can actually see, so a client never has to guess
    service: {
      agents: agents() !== undefined,
      approval: ctx.get?.("approval") !== undefined,
      userQuestions: ctx.get?.("userQuestions") !== undefined,
      schedule: schedules,
    },
    uptimeMs: Date.now() - startedAt,
    };
  };

  // ---- the harness's persisted store (owned here, not by the bridge) ----
  const logFile = (sessionId) => {
    if (!safeSessionId(sessionId)) return undefined;
    for (const root of storeRoots) {
      const file = join(root, sessionId, "session.v4.jsonl.zstd");
      try {
        statSync(file);
        return file;
      } catch {
        /* try the other workspace spelling */
      }
    }
    return undefined;
  };
  const logStat = (sessionId) => {
    const file = logFile(sessionId);
    if (!file) return undefined;
    try {
      return { file, stat: statSync(file) };
    } catch {
      return undefined;
    }
  };
  const bornAt = (stat) => {
    const born = stat.birthtime;
    if (!Number.isFinite(born.getTime()) || born.getTime() <= 0) return undefined;
    // a filesystem that cannot report birth time hands back the mtime; a start after the last write is not one
    if (born.getTime() > stat.mtimeMs + 2000) return undefined;
    return born.toISOString();
  };
  const persistedIds = () => {
    const ids = new Set();
    for (const root of storeRoots) {
      try {
        for (const entry of readdirSync(root, { withFileTypes: true })) {
          if (entry.isDirectory() && safeSessionId(entry.name)) ids.add(entry.name);
        }
      } catch {
        /* a missing root simply contributes no sessions */
      }
    }
    return [...ids];
  };
  /** A cold transcript: the persisted log, decompressed off the harness's event loop. */
  const readPersisted = async (sessionId) => {
    const found = logStat(sessionId);
    if (!found) return undefined;
    const key = `${found.stat.mtimeMs}:${found.stat.size}`;
    const hit = logCache.get(found.file);
    if (hit?.key === key) return hit.value;
    try {
      const text = (await unzstd(await readFile(found.file))).toString("utf8");
      const events = [];
      for (const line of text.split("\n")) {
        if (!line.trim()) continue;
        try {
          events.push(JSON.parse(line));
        } catch {
          /* a torn tail while the session is live */
        }
      }
      const value = { events, stat: found.stat };
      logCache.set(found.file, { key, value });
      return value;
    } catch {
      return undefined;
    }
  };
  /** Remember every part whose bytes an attachment request may ask for. */
  const indexAttachmentParts = (sessionId, events) => {
    for (const event of events) {
      const content = event?.data?.content ?? event?.data?.message?.content;
      if (!Array.isArray(content) || typeof event?.seq !== "number") continue;
      for (const [index, part] of content.entries()) {
        if (!part || typeof part !== "object") continue;
        if (part.data || part.path) attachmentBodies.set(`${sessionId}/${event.seq}-${index}`, part);
      }
    }
  };
  /**
   * The decorated, projection-ready events of a session: the live ring and the persisted log merged
   * by seq, with the sidecars (uploads and outbound media) applied, and their parts indexed for the
   * attachment route. Reading the transcript is not a precondition for a live delta's media: the
   * attachment route calls this lazily when bytes are asked for before the next detail read.
   */
  const decoratedEvents = async (sessionId) => {
    const entry = ring.read(sessionId);
    const persisted = await readPersisted(sessionId);
    if (!entry && !persisted) return undefined;
    let rawEvents;
    if (entry && persisted) {
      const bySeq = new Map();
      const rest = [];
      for (const event of persisted.events) {
        if (typeof event?.seq === "number") bySeq.set(event.seq, event);
        else rest.push(event);
      }
      for (const event of entry.events) {
        if (typeof event?.seq === "number") bySeq.set(event.seq, event);
        else rest.push(event);
      }
      rawEvents = [...rest, ...[...bySeq.entries()].sort((a, b) => a[0] - b[0]).map(([, event]) => event)];
    } else {
      rawEvents = entry ? entry.events : persisted.events;
    }
    // The sidecar files are merged for projection only: the model's history stays text.
    const events = withOutbound(sessionId, withUploads(rawEvents, uploadsFor(sessionId)));
    indexAttachmentParts(sessionId, events);
    return { entry, persisted, events };
  };
  /**
   * The harness's own `session/list`. It is global, so the rows are keyed by id and only the ids this
   * store owns are used; a harness without the grant still lists its persisted ids (titles absent).
   */
  const rpcRows = async () => {
    if (!rpcPort) return undefined;
    if (Date.now() - rpcCache.at < 5000) return rpcCache.rows;
    let rows;
    try {
      const value = await dshRpc(rpcPort, "session/list", { _request: {} }, credentialsFile, 2500);
      rows = new Map(
        (Array.isArray(value?.items) ? value.items : [])
          .filter((row) => safeSessionId(row?.sessionId))
          .map((row) => [String(row.sessionId), row]),
      );
    } catch {
      rows = undefined;
    }
    rpcCache = { at: Date.now(), rows };
    return rows;
  };
  const rpcTitle = (row, sessionId) => {
    const title = row?.projections?.values?.title;
    return typeof title === "string" && title.trim() && title !== sessionId ? title : undefined;
  };
  /**
   * What a session is called on Aviary's surfaces. A place (the dream lane, the agent's own pin) and a
   * relation (a peer conversation, a delegation) are named for what they are, ahead of whatever the
   * harness called the session after its first prompt; a chat keeps the harness's own title.
   */
  const titleOf = (sessionId, row, sources = {}) => {
    if (isDreamSession(sessionId)) return "dreaming";
    const peer = peerOf(sessionId);
    if (peer) {
      const purpose = a2aSessions.get(sessionId)?.purpose;
      return typeof purpose === "string" && purpose.trim() ? `from ${peer.id} · ${purpose.trim()}` : `from ${peer.id}`;
    }
    const label = row?.projections?.values?.subagent?.label;
    if (typeof label === "string" && label.trim()) return label.trim();
    if (sessionId === pinnedSessionId()) return "scheduled work";
    const harnessTitle =
      (sources.projected && sources.projected !== sessionId ? sources.projected : undefined) ??
      (sources.ring && sources.ring !== sessionId ? sources.ring : undefined) ??
      rpcTitle(row, sessionId);
    // A chat this agent opened for a message of its own has no harness title until a turn runs in it:
    // until then it is called what it was opened for.
    return harnessTitle ?? (acceptsTurnsOf(sessionId) ? a2aSessions.get(sessionId)?.title : undefined);
  };

  /**
   * A project of one session. The title is the ring's when it saw one, else the harness's own
   * `session/list`; the timestamps are the persisted log's, which is why a restarted plugin still
   * knows a cold session's age. Nothing is invented.
   */
  const sessionOf = (sessionId, row) => {
    const ringEntry = ring.read(sessionId);
    const live = liveOf(sessionId);
    const values = row?.projections?.values ?? {};
    const model = values.modelSelection?.lastUsed ?? values.modelSelection?.next;
    const pressure = values.contextPressure ?? {};
    const log = logStat(sessionId);
    const parsed = row?.updatedAt ? new Date(row.updatedAt) : undefined;
    const rowUpdated = parsed && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : undefined;
    // The row must move when the live session moves: a turn start or a tool call is activity even
    // when the harness's persisted row still carries the previous write. The incremental list filters
    // on this stamp, so a max (not a fallback chain) is what keeps a running turn out of the stale set.
    const updatedAt = [rowUpdated, ringEntry?.updatedAt, log?.stat.mtime.toISOString(), pendingUploadAt(sessionId)]
      .filter(Boolean)
      .sort()
      .at(-1);
    const createdAt = log ? bornAt(log.stat) ?? updatedAt : updatedAt;
    const title = titleOf(sessionId, row, { ring: ringEntry?.title });
    // Turn events are the profile-local authority for the short interval while a live service row
    // catches up. Without this, an idle projection can flip a session to thinking/idle twice
    // after turn/start and before turn/end.
    const turn = ringEntry?.turn;
    const projectionIsNewer = rowUpdated && parsed.getTime() > (turn?.at ?? 0);
    const running = pendingUploadActive(sessionId) || (turn && Date.now() - turn.observedAt < TURN_STATUS_GRACE_MS
      ? turn.running
      : typeof live?.status === "string"
        ? live.status === "running"
        : typeof row?.running === "boolean" && (!turn || projectionIsNewer)
          ? row.running
          : turn?.running ?? false);
    const peer = peerOf(sessionId);
    const threadId = a2aSessions.get(sessionId)?.threadId;
    const lineage = lineageOf(row);
    // The list is the fleet's state: a failed turn must be visible without opening the session.
    const failure = ringEntry ? lastErrorOf(ringEntry.events) : undefined;
    return {
      id: sessionId,
      ...(failure ? { lastError: failure } : {}),
      ...(title ? { title } : {}),
      primary: sessionId === primaryId,
      ...(closedSet().has(sessionId) ? { closed: true } : {}),
      acceptsTurns: acceptsTurnsOf(sessionId),
      surface: surfaceOf(sessionId),
      ...(peer ? { peer } : {}),
      // The hub thread a pair session or a chat from the bridge belongs to.
      ...(typeof threadId === "string" && threadId ? { threadId } : {}),
      ...(lineage ? { lineage } : {}),
      origin: "session",
      status: running ? "running" : "idle",
      ...(model?.provider && model?.model ? { model: { provider: model.provider, model: model.model } } : {}),
      ...(pressure.contextWindow > 0
        ? { context: { usedTokens: pressure.pressureTokens ?? 0, windowTokens: pressure.contextWindow } }
        : {}),
      items: [],
      artifacts: [],
      approvals: [],
      ...(createdAt ? { createdAt } : {}),
      ...(updatedAt ? { updatedAt } : {}),
      asOf: now(),
    };
  };

  /**
   * Every session this instance can name: the persisted store (the complete index), the live ring, and
   * whatever the harness's in-memory service has loaded. The bridge used to do this walk; it is the
   * plugin's job now.
   */
  /**
   * Every session this agent owns: its own persisted store (the complete index) and the live ring
   * (sessions this process has seen). The harness's `sessions` service store is deliberately NOT a
   * source: it is not scoped to this profile and can hold a session another agent owns. Listing it
   * leaked one agent's sessions into another's rail (measured 2026-12-14: two agents' sessions were
   * listed under each other). Ownership is this profile's store, not whatever the host has loaded.
   */
  const knownIds = () => [...new Set([...ring.ids(), ...persistedIds()])];
  /** Is this id one of this agent's own sessions? Content writes must not reach another agent's. */
  const ownsSession = (id) => knownIds().includes(id);
  /**
   * This agent's active scheduled tasks, read from the harness's schedule catalog and filtered to the
   * sessions this profile owns. Undefined means the profile has no schedule service (unsupported);
   * inactive rows are finished one-shots or ended rules and are not upcoming work.
   */
  const schedulesForAgent = async () => {
    const service = scheduleService();
    if (!service || typeof service.catalog !== "function") return undefined;
    const entries = await service.catalog();
    if (!Array.isArray(entries)) return [];
    const owned = new Set(knownIds());
    const out = [];
    for (const entry of entries) {
      if (!entry || entry.status !== "active") continue;
      const sessionId = typeof entry.sessionId === "string" ? entry.sessionId : "";
      if (!sessionId || !owned.has(sessionId)) continue;
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      const title = typeof entry.title === "string" ? entry.title.trim() : "";
      if (!id || !title) continue;
      const cadence = cadenceOf(entry);
      const last = entry.lastDelivery && typeof entry.lastDelivery === "object" ? entry.lastDelivery : undefined;
      const lastAt = typeof last?.deliveredAt === "string" && last.deliveredAt ? last.deliveredAt : undefined;
      out.push({
        id: id.slice(0, 200),
        title: title.slice(0, 200),
        kind: typeof entry.kind === "string" ? entry.kind : "schedule",
        ...(cadence ? { cadence } : {}),
        ...(typeof entry.scheduledAt === "string" && entry.scheduledAt ? { nextAt: entry.scheduledAt } : {}),
        ...(lastAt ? { lastAt } : {}),
        enabled: true,
        sessionId,
      });
    }
    return out.sort(
      (a, b) =>
        String(a.nextAt ?? "9999").localeCompare(String(b.nextAt ?? "9999")) || a.id.localeCompare(b.id),
    );
  };
  const order = (a, b) =>
    (a.status === "running") !== (b.status === "running")
      ? a.status === "running"
        ? -1
        : 1
      : String(b.updatedAt ?? b.asOf).localeCompare(String(a.updatedAt ?? a.asOf));

  const handle = async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host ?? host}`);
    try {
      if (url.pathname === "/describe" || url.pathname === "/health") return json(res, 200, describe());

      // ---- Aviary communication adapter (docs/AVIARY-MESSAGES.md) ----
      // Hub → plugin: deliver one request into its pair session (idempotent by request id).
      if (url.pathname === "/a2a/requests" && req.method === "POST") {
        const body = (await readBody(req, 64 * 1024)) ?? {};
        const request = body.request;
        const message = body.message;
        const thread = body.thread;
        if (!request || typeof request.id !== "string" || !request.requester || typeof request.requester.id !== "string") {
          return json(res, 400, { error: "request with an id and requester is required" });
        }
        const requestId = request.id;
        const existing = a2aRequests.get(requestId);
        if (existing) return json(res, 202, { accepted: true, duplicate: true, requestId, state: existing.state });
        const senderId = request.requester.id;
        // The hub admits short slugs (letters, digits, `.`, `_`, `-`); the session name encodes what it must.
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(senderId)) return json(res, 400, { error: "unsupported sender id" });
        const purpose = a2aPurposeOf(request, thread);
        const threadId = typeof request.threadId === "string" ? request.threadId : thread?.id;
        // Where it goes is one decision for every message this agent takes (chooseSession).
        const { sessionId } = await chooseSession({ surface: "pair", peer: senderId, purpose });
        const record = {
          requestId,
          sessionId,
          senderId,
          purpose,
          ...(threadId ? { threadId } : {}),
          state: "delivered",
          at: now(),
          lastAssistantText: "",
          explicit: false,
        };
        a2aRequests.set(requestId, record);
        try {
          const agent = await a2aEnsureSession(sessionId);
          a2aRememberSession(sessionId, senderId, purpose, threadId);
          const attachments = await a2aDownloadFiles(sessionId, message?.parts);
          const content = [a2aPrompt(request, message, thread), attachments].filter(Boolean).join("\n\n");
          const source = { kind: "user", sender: { kind: "agent", id: senderId } };
          const userMessage = createUserMessage({ content: [{ type: "text", text: content }], source });
          // A request is its own turn: queue a follow-up even if the session is busy so two requests
          // in the same pair session complete independently.
          if (typeof agent.followup === "function") agent.followup(userMessage);
          else agent.steer?.(userMessage);
          saveA2aState();
          return json(res, 202, { accepted: true, requestId, state: "delivered" });
        } catch (error) {
          a2aRequests.delete(requestId);
          saveA2aState();
          return json(res, Number(error?.status) || 500, { error: String(error?.message ?? error) });
        }
      }
      // Hub → plugin: one line of this agent's into its chat with a person. The person reads it in that
      // chat and their next turn there is the reply; nothing stays open on the agent's side.
      if (url.pathname === "/a2a/to-person" && req.method === "POST") {
        const body = (await readBody(req, 512 * 1024)) ?? {};
        const request = body.request;
        const person = request?.target;
        if (!request || typeof request.id !== "string" || typeof person?.id !== "string") {
          return json(res, 400, { error: "request with an id and a person as its target is required" });
        }
        const requestId = request.id;
        const said = a2aSaid.get(requestId);
        if (said) return json(res, 202, { accepted: true, duplicate: true, requestId, sessionId: said.sessionId });
        const text = a2aText(body.message?.parts);
        if (!text) return json(res, 400, { error: "a message to a person needs text" });
        if (text.length > MAX_SAY_CHARS) return json(res, 413, { error: `at most ${MAX_SAY_CHARS} characters` });
        const purpose = a2aPurposeOf(request, body.thread);
        const threadId = typeof request.threadId === "string" ? request.threadId : body.thread?.id;
        // `sessionId` is the chat the hub already knows this thread was said in; the routine takes it
        // when it can still be used and steps down when it cannot.
        const { sessionId, via } = await chooseSession({
          surface: "chat",
          peer: person.id,
          purpose,
          topics: request.topics,
          text,
          boundId: typeof body.sessionId === "string" ? body.sessionId : undefined,
        });
        const item = rememberSay(sessionId, text);
        rememberChatSession(sessionId, { peer: person.id, purpose, threadId, title: chatTitleOf(purpose, text) });
        // The chat moves to the top of the list like any conversation that just had a line in it.
        ring.push(sessionId, { type: "session", seq: 0, time: Date.now(), data: { id: sessionId } });
        a2aSaid.set(requestId, { sessionId });
        for (const listener of sayListeners) {
          try {
            listener(sessionId, item, { notify: true });
          } catch {
            /* a dead subscriber must not stop the line from being said */
          }
        }
        return json(res, 202, { accepted: true, requestId, sessionId, via });
      }
      // Agent → hub: the local CLI/tool calls these; the plugin supplies the runtime token so the agent
      // never handles another agent's identity or a bridge credential.
      if (url.pathname === "/a2a/send" && req.method === "POST") {
        const body = (await readBody(req, 512 * 1024)) ?? {};
        try {
          if (Array.isArray(body.files) && body.files.length) body.files = await a2aUploadFiles(body.files);
          if (Array.isArray(body.artifacts) && body.artifacts.length) {
            body.artifacts = await a2aUploadArtifacts(body.artifacts);
          }
        } catch (error) {
          return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
        }
        const result = await a2aHubCall("POST", "/api/a2a/runtime/messages", body);
        return json(res, result.status, result.body);
      }
      if ((url.pathname === "/a2a/agents" || url.pathname === "/a2a/directory") && req.method === "GET") {
        const result = await a2aHubCall("GET", `/api/a2a/runtime/directory${url.search}`);
        return json(res, result.status, result.body);
      }
      if (url.pathname === "/a2a/threads" && req.method === "GET") {
        const result = await a2aHubCall("GET", `/api/a2a/runtime/threads${url.search}`);
        return json(res, result.status, result.body);
      }
      // Agent → hub admin: an agent admin's tools call this, the plugin supplies its runtime token,
      // and the hub alone decides whether the agent holds the tenant admin role (403 for every other agent). Only the
      // administration API is forwarded — never another route, never another host.
      if (url.pathname === "/a2a/admin" && req.method === "POST") {
        const body = (await readBody(req, 512 * 1024)) ?? {};
        const method = String(body.method ?? "GET").toUpperCase();
        const path = String(body.path ?? "/api/admin");
        const adminPath = /^\/api\/admin(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(path) && !path.includes("..");
        if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method) || !adminPath) {
          return json(res, 400, { error: "admin forwards a method and a /api/admin/… path only" });
        }
        const result = await a2aHubCall(method, path, body.body);
        return json(res, result.status, result.body);
      }
      if (url.pathname === "/a2a/sessions" && req.method === "GET") {
        const rows = await rpcRows();
        const sessions = knownIds()
          // The pair sessions this agent holds with other agents, and its chats — the conversations
          // it can say a line in.
          .filter((id) => id.startsWith("a2a-") || acceptsTurnsOf(id))
          .map((id) => {
            const meta = a2aSessions.get(id) ?? {};
            const live = liveOf(id);
            const closed = closedSet().has(id);
            const status = typeof live?.status === "string" ? live.status : "idle";
            if (id.startsWith("a2a-")) {
              const peer = peerOf(id);
              return {
                id,
                kind: "pair",
                ...(peer ? { senderId: peer.id } : {}),
                purpose: typeof meta.purpose === "string" ? meta.purpose : "",
                ...(meta.threadId ? { threadId: meta.threadId } : {}),
                closed,
                status,
                ...(meta.lastUsedAt ? { lastUsedAt: meta.lastUsedAt } : {}),
              };
            }
            const row = sessionOf(id, rows?.get(id));
            const personId = typeof meta.peer === "string" && meta.peer ? meta.peer : undefined;
            return {
              id,
              kind: "chat",
              ...(personId ? { personId } : {}),
              purpose: typeof meta.purpose === "string" ? meta.purpose : "",
              ...(row.title ? { title: row.title } : {}),
              ...(meta.threadId ? { threadId: meta.threadId } : {}),
              closed,
              status,
              ...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
              ...(meta.lastUsedAt ? { lastUsedAt: meta.lastUsedAt } : {}),
            };
          })
          .sort((a, b) =>
            String(b.lastUsedAt ?? b.updatedAt ?? "").localeCompare(String(a.lastUsedAt ?? a.updatedAt ?? "")),
          );
        return json(res, 200, { sessions });
      }
      const a2aRequestGet = url.pathname.match(/^\/a2a\/requests\/([^/]+)$/);
      if (a2aRequestGet && req.method === "GET") {
        const requestId = decodeURIComponent(a2aRequestGet[1]);
        const result = await a2aHubCall("GET", `/api/a2a/runtime/requests/${encodeURIComponent(requestId)}`);
        // Files in the answer are fetched into this agent's workspace, so the client can name a path.
        if (result.ok) {
          try {
            await a2aPlaceAnswerFiles(result.body);
          } catch (error) {
            log.warn?.(`aviary: a2a answer files for ${requestId}: ${String(error?.message ?? error)}`);
          }
        }
        return json(res, result.status, result.body);
      }
      const a2aReply = url.pathname.match(/^\/a2a\/requests\/([^/]+)\/reply$/);
      if (a2aReply && req.method === "POST") {
        const requestId = decodeURIComponent(a2aReply[1]);
        const body = (await readBody(req, 512 * 1024)) ?? {};
        let files;
        let artifacts;
        try {
          if (Array.isArray(body.files) && body.files.length) files = await a2aUploadFiles(body.files);
          if (Array.isArray(body.artifacts) && body.artifacts.length) artifacts = await a2aUploadArtifacts(body.artifacts);
        } catch (error) {
          return json(res, Number(error?.status) || 400, { error: String(error?.message ?? error) });
        }
        const record = a2aRequests.get(requestId);
        if (record) {
          record.explicit = true;
          record.state = "completed";
          record.at = now();
          saveA2aState();
        }
        const payload = {
          state: "completed",
          provenance: "explicit",
          ...(Array.isArray(body.parts) ? { parts: body.parts } : {}),
          ...(body.result !== undefined
            ? { result: body.result }
            : body.parts === undefined
              ? {
                  result: {
                    ...(body.text !== undefined ? { text: String(body.text) } : {}),
                    ...(body.data !== undefined ? { data: body.data } : {}),
                    ...(files?.length ? { files } : {}),
                    ...(artifacts?.length ? { artifacts } : {}),
                  },
                }
              : {}),
        };
        const result = await a2aReport(requestId, payload);
        return json(res, result.status, result.body);
      }
      const a2aProgress = url.pathname.match(/^\/a2a\/requests\/([^/]+)\/progress$/);
      if (a2aProgress && req.method === "POST") {
        const requestId = decodeURIComponent(a2aProgress[1]);
        const body = (await readBody(req, 128 * 1024)) ?? {};
        const record = a2aRequests.get(requestId);
        if (record && record.state !== "completed") {
          record.state = "progress";
          record.at = now();
          saveA2aState();
        }
        const result = await a2aReport(requestId, {
          state: "progress",
          progress: {
            ...(body.label !== undefined ? { label: String(body.label) } : {}),
            ...(body.text !== undefined ? { text: String(body.text) } : {}),
            ...(Number.isFinite(body.percent) ? { percent: body.percent } : {}),
            ...(Number.isFinite(body.etaSeconds) ? { etaSeconds: body.etaSeconds } : {}),
          },
        });
        return json(res, result.status, result.body);
      }
      const a2aCancel = url.pathname.match(/^\/a2a\/requests\/([^/]+)\/cancel$/);
      if (a2aCancel && req.method === "POST") {
        const requestId = decodeURIComponent(a2aCancel[1]);
        const body = (await readBody(req, 64 * 1024)) ?? {};
        const reason = typeof body.reason === "string" ? { reason: body.reason } : {};
        // A request this agent received, it gives up; one it sent, it withdraws through the hub.
        // The hub owns the state either way, and refuses once the request has ended.
        if (a2aRequests.has(requestId)) {
          const record = a2aRequests.get(requestId);
          record.state = "cancelled";
          record.at = now();
          saveA2aState();
          const result = await a2aReport(requestId, { state: "cancelled", ...reason });
          return json(res, result.status, result.body);
        }
        const result = await a2aHubCall("POST", `/api/a2a/runtime/requests/${encodeURIComponent(requestId)}/cancel`, reason);
        return json(res, result.status, result.body);
      }

      if (url.pathname === "/theme") return json(res, 200, appearance().theme);
      // The agent's own voice for replies read aloud and voice calls, read fresh like tags.
      if (url.pathname === "/voice" && req.method === "GET") return json(res, 200, { voice: agentVoice() });
      // The agent's tags: its own file, read fresh so an agent's own write is seen at once; a human's
      // save arrives here through the bridge (the plugin is the only writer on this side).
      if (url.pathname === "/tags") {
        if (req.method === "GET") return json(res, 200, { tags: readTags() });
        if (req.method === "PUT") {
          const body = (await readBody(req)) ?? {};
          const checked = validateTags(body.tags ?? body);
          if (!checked.tags) return json(res, 400, { error: checked.error });
          try {
            writeTags(checked.tags);
          } catch (error) {
            return json(res, 500, { error: `could not store tags: ${error?.message ?? error}` });
          }
          return json(res, 200, { tags: checked.tags });
        }
        return json(res, 405, { error: "use GET or PUT" });
      }
      // Recurring and one-shot work the harness holds for this agent's sessions (a cron, a daily
      // brief, a reminder). Read-only here: the harness owns the schedule service and its writers.
      if (url.pathname === "/schedules" && req.method === "GET") {
        const schedules = await schedulesForAgent();
        if (schedules === undefined) return json(res, 404, { error: "this harness has no schedule service" });
        return json(res, 200, { schedules });
      }
      if (url.pathname === "/avatar") {
        const { name } = appearance();
        if (!name) return json(res, 404, { error: "no avatar for this agent" });
        try {
          const bytes = readFileSync(join(profileDir, name));
          const type = IMAGE_TYPES[name.split(".").pop()?.toLowerCase() ?? ""];
          res.writeHead(200, { "content-type": type, "cache-control": "no-store", "content-length": bytes.length });
          return res.end(bytes);
        } catch {
          return json(res, 404, { error: "no avatar for this agent" });
        }
      }

      // GET lists; POST creates. The method guard matters: without it a POST fell into the list.
      // The bridge asks for this list on demand, so the answer carries the task progress the status
      // word needs — one read, not a second round trip per session. A session with no tasks pays one
      // cached lookup. Aerie's list has always done this; this makes the two plugins agree.
      if (url.pathname === "/sessions" && req.method === "GET") {
        const rows = await rpcRows();
        const sessionTags = readSessionTagMap();
        return json(
          res,
          200,
          knownIds()
            .map((id) => {
              const row = sessionOf(id, rows?.get(id));
              const parent = row.lineage?.parentId;
              const tags = sessionTags.get(id) ?? (typeof parent === "string" ? sessionTags.get(parent) : undefined);
              return {
                ...row,
                ...(tags ? { tags } : {}),
                progress: progressFor(id),
              };
            })
            .sort(order),
        );
      }

      // The artifacts of one session, without projecting its transcript: the bridge builds the
      // panel's artifact bundle from this, not by re-reading the whole log.
      const artifactSingle = url.pathname.match(/^\/sessions\/([^/]+)\/artifacts\/([^/]+)$/);
      if (artifactSingle && req.method === "GET") {
        const id = decodeURIComponent(artifactSingle[1]);
        if (!ownsSession(id)) return json(res, 404, { error: "no such session in this agent's store" });
        const artifact = artifactOne(id, decodeURIComponent(artifactSingle[2]));
        return artifact ? json(res, 200, { artifact }) : json(res, 404, { error: "no such artifact" });
      }
      const artifactsOne = url.pathname.match(/^\/sessions\/([^/]+)\/artifacts$/);
      if (artifactsOne && req.method === "GET") {
        const id = decodeURIComponent(artifactsOne[1]);
        if (!ownsSession(id)) return json(res, 404, { error: "no such session in this agent's store" });
        return json(res, 200, { artifacts: artifactsFor(id) });
      }

      const one = url.pathname.match(/^\/sessions\/([^/]+)$/);
      if (one) {
        const id = decodeURIComponent(one[1]);
        const withArtifacts = url.searchParams.get("artifacts") !== "0";
        // Cold after a restart: the persisted log is this store's own history, read here—not the
        // bridge, and not by building a second database of observations. A session that receives a
        // live event after a restart has a ring with only the new events, so both merge by seq.
        const read = await decoratedEvents(id);
        if (!read) return json(res, 404, { error: "no such session seen by this instance" });
        const { entry, events } = read;
        // absent means "the newest page": Number(null) is 0, which is a real seq and would page past the end
        const rawBefore = url.searchParams.get("before");
        const before = rawBefore === null || rawBefore === "" ? undefined : Number(rawBefore);
        const projected = projectEvents(events, id, before !== undefined && Number.isFinite(before) ? { before } : {});
        const rows = await rpcRows();
        // a place or a relation is named for what it is, not for the harness's first prompt title
        const title = titleOf(id, rows?.get(id), { projected: projected.title, ring: entry?.title });
        const sessionRow = sessionOf(id, rows?.get(id));
        const tagMap = readSessionTagMap();
        const parent = sessionRow.lineage?.parentId;
        const tags = tagMap.get(id) ?? (typeof parent === "string" ? tagMap.get(parent) : undefined);
        return json(res, 200, {
          ...sessionRow,
          ...(tags ? { tags } : {}),
          ...(title ? { title } : {}),
          // Spoken lines are the newest lines in the session, not a passenger on every page: attaching
          // them to a `before` page made that page non-empty, which stopped the bridge's log fallback
          // and hid all older history (2026-12-09).
          items: before === undefined ? attachSays(projected.items, id) : projected.items,
          ...(projected.lastError ? { lastError: projected.lastError } : {}),
          progress: progressFor(id),
          artifacts: artifactsFor(id, { html: withArtifacts }),
          hasMore: projected.hasMore,
          ...(projected.cursor ? { cursor: projected.cursor } : {}),
        });
      }

      if (url.pathname === "/closed" && req.method === "GET") {
        return json(res, 200, { ids: [...closedSet()] });
      }

      const visibility = url.pathname.match(/^\/sessions\/([^/]+)\/(close|unclose)$/);
      if (visibility && req.method === "POST") {
        const id = decodeURIComponent(visibility[1]);
        if (!safeSessionId(id)) return json(res, 400, { error: "bad session id" });
        const closed = visibility[2] === "close";
        if (closed && liveOf(id)?.status === "running") {
          return json(res, 409, { error: "finish or stop the turn before closing this session" });
        }
        if (closed) closedSet().add(id);
        else closedSet().delete(id);
        persistClosed();
        for (const listener of closedListeners) listener(id, closed);
        return json(res, 200, { ok: true, sessionId: id, closed });
      }

      if (url.pathname === "/sessions" && req.method === "POST") {
        const body = (await readBody(req)) ?? {};
        // The profile's own workspace, not the host's default: without it the session is created in the
        // installation's store, where this instance's client can neither list nor send to it (measured
        // 2026-12-04: every session landed under the installation-level home store).
        const { sessionId } = await createSession({
          sessionId: `aviary-${randomUUID()}`,
          cwd: body.cwd ?? workspaceCwd ?? profileDir,
          ...(body.agentPreset ? { agentPreset: body.agentPreset } : {}),
        });
        ring.push(sessionId, { type: "session", seq: 0, time: Date.now(), data: { id: sessionId } });
        return json(res, 201, sessionOf(sessionId));
      }

      const media = url.pathname.match(/^\/sessions\/([^/]+)\/media$/);
      if (media && req.method === "POST") {
        const id = decodeURIComponent(media[1]);
        if (!safeSessionId(id)) return json(res, 400, { error: "bad session id" });
        if (!ownsSession(id)) return json(res, 404, { error: "no such session in this agent's store" });
        if (!acceptsTurnsOf(id)) return json(res, 409, { error: "this session belongs to another surface; it is read-only in Aviary" });
        const body = await readBody(req);
        const source = typeof body.path === "string" ? body.path : "";
        if (!source) return json(res, 400, { error: "path is required" });
        let root;
        try {
          root = realpathSync(workspaceCwd ?? profileDir ?? ".");
        } catch {
          return json(res, 500, { error: "the agent's workspace is not on disk" });
        }
        const candidate = isAbsolute(source) ? source : join(root, source);
        let real;
        try {
          real = realpathSync(candidate);
        } catch {
          return json(res, 404, { error: `no such file: ${source} (looked for ${candidate} inside the workspace ${root})` });
        }
        if (real !== root && !real.startsWith(root + sep)) {
          return json(res, 403, { error: "path is outside the agent's workspace" });
        }
        let info;
        try {
          info = statSync(real);
        } catch {
          return json(res, 404, { error: `no such file: ${candidate}` });
        }
        if (!info.isFile()) return json(res, 400, { error: "not a regular file" });
        if (info.size === 0) return json(res, 400, { error: "the file is empty" });
        if (info.size > MAX_MEDIA_BYTES) return json(res, 413, { error: "media is too large; 8 MiB" });

        const mime = safeMime(
          typeof body.mime === "string" && body.mime
            ? body.mime
            : ATTACHMENT_TYPES[extname(real).slice(1).toLowerCase()],
        );
        const kind = mediaKind(mime);
        const name = safeFileName(basename(real));
        const record = {
          id: randomUUID(),
          at: Date.now(),
          name,
          mime,
          kind,
          title: cleanTitle(body.title ?? body.caption, name),
          alt: cleanTitle(body.caption ?? body.title, name),
          path: "",
        };
        const dir = join(inboxOf(id), "outbound");
        mkdirSync(dir, { recursive: true });
        const target = join(dir, `${record.id}-${name}`);
        try {
          copyFileSync(real, target);
        } catch {
          return json(res, 500, { error: "the file could not be copied into the inbox" });
        }
        record.path = target;

        // `chat` puts it in the thread on the next assistant message; `panel` writes a self-contained
        // artifact. `auto` sends media to the thread and readable text to the panel; other files to chat.
        const requested = body.placement === "chat" || body.placement === "panel" ? body.placement : "auto";
        const autoPanel = kind === "file" && (mime.startsWith("text/") || mime === "application/json");
        const placement = requested === "auto" ? (autoPanel ? "panel" : "chat") : requested;
        const open = body.open === "auto" ? "auto" : "manual";
        if (placement === "panel") {
          const panelable = kind !== "file" || mime.startsWith("text/") || mime === "application/json";
          if (!panelable) return json(res, 415, { error: "this file cannot render in the panel; use placement chat" });
          const artifact = writePanelArtifact(record, open, id);
          if (!artifact) return json(res, 413, { error: "too large for the panel (256 KiB); use placement chat" });
          // The timeline gets a link even when the document lives in the panel: its open control
          // targets the artifact tab, and `open: auto` surfaces that tab immediately.
          const link = { ...record, id: `${record.id}-link`, kind: "file", partType: "link", artifact };
          rememberMedia(id, link);
          return json(res, 201, { placed: "panel", artifact, link: "queued", open, name: record.name, mime, kind });
        }
        rememberMedia(id, record);
        return json(res, 202, { placed: "chat", queued: true, id: record.id, name: record.name, mime, kind });
      }

      const progressGet = url.pathname.match(/^\/sessions\/([^/]+)\/progress$/);
      if (progressGet && req.method === "GET") {
        const id = decodeURIComponent(progressGet[1]);
        if (!safeSessionId(id)) return json(res, 400, { error: "bad session id" });
        return json(res, 200, { tasks: progressFor(id) });
      }
      const progress = url.pathname.match(/^\/sessions\/([^/]+)\/progress$/);
      if (progress && req.method === "POST") {
        const id = decodeURIComponent(progress[1]);
        if (!safeSessionId(id)) return json(res, 400, { error: "bad session id" });
        // Progress is display-only, so it may be declared for a session this instance has not seen yet
        // (cold after a restart); the sidecar is keyed by the safe id and read when the session opens.
        const body = (await readBody(req)) ?? {};
        const taskId = typeof body.id === "string" ? body.id.trim() : "";
        if (!PROGRESS_ID.test(taskId)) return json(res, 400, { error: "a task id is required (letters, digits, . _ : -)" });
        const tasks = progressFor(id);
        const at = tasks.findIndex((task) => task.id === taskId);
        const previous = at >= 0 ? tasks[at] : undefined;
        const label = typeof body.label === "string" ? body.label.trim().slice(0, 120) : previous?.label ?? "";
        if (!label) return json(res, 400, { error: "a label is required" });
        const state = body.state === "done" || body.state === "failed" ? body.state : "active";
        const percent =
          typeof body.percent === "number" && Number.isFinite(body.percent)
            ? Math.min(100, Math.max(0, Math.round(body.percent)))
            : previous?.percent;
        const etaSeconds =
          typeof body.etaSeconds === "number" && Number.isFinite(body.etaSeconds)
            ? Math.min(86_400, Math.max(0, Math.round(body.etaSeconds)))
            : previous?.etaSeconds;
        if (at < 0 && tasks.length >= MAX_PROGRESS_TASKS) return json(res, 409, { error: "too many progress tasks in this session" });
        const task = {
          id: taskId,
          label,
          ...(percent !== undefined ? { percent } : {}),
          ...(etaSeconds !== undefined ? { etaSeconds } : {}),
          state,
          at: previous?.at ?? now(),
          updatedAt: now(),
        };
        if (at >= 0) tasks[at] = task;
        else tasks.push(task);
        persistProgress(id);
        notifyProgress(id, { task });
        return json(res, 200, { ok: true, task });
      }
      const progressOne = url.pathname.match(/^\/sessions\/([^/]+)\/progress\/([^/]+)$/);
      if (progressOne && req.method === "DELETE") {
        const id = decodeURIComponent(progressOne[1]);
        const taskId = decodeURIComponent(progressOne[2]);
        if (!safeSessionId(id) || !PROGRESS_ID.test(taskId)) return json(res, 400, { error: "bad session or task id" });
        const tasks = progressFor(id);
        const at = tasks.findIndex((task) => task.id === taskId);
        if (at < 0) return json(res, 404, { error: "no such task" });
        tasks.splice(at, 1);
        persistProgress(id);
        notifyProgress(id, { taskId, removed: true });
        return json(res, 200, { ok: true, removed: true, taskId });
      }

      const say = url.pathname.match(/^\/sessions\/([^/]+)\/say$/);
      if (say && req.method === "POST") {
        const id = decodeURIComponent(say[1]);
        if (!safeSessionId(id)) return json(res, 400, { error: "bad session id" });
        if (!ownsSession(id)) return json(res, 404, { error: "no such session in this agent's store" });
        const body = (await readBody(req)) ?? {};
        const text = typeof body.text === "string" ? body.text.trim() : "";
        if (!text) return json(res, 400, { error: "text is required" });
        if (text.length > MAX_SAY_CHARS) return json(res, 413, { error: `at most ${MAX_SAY_CHARS} characters` });
        const item = rememberSay(id, text);
        for (const listener of sayListeners) {
          try {
            listener(id, item);
          } catch {
            /* a dead subscriber must not stop the agent from speaking */
          }
        }
        return json(res, 202, { accepted: true, item });
      }

      const attachment = url.pathname.match(/^\/attachments\/([^/]+)\/([^/]+)$/);
      if (attachment && (req.method === "GET" || req.method === "HEAD")) {
        const sessionId = decodeURIComponent(attachment[1]);
        const attachmentId = decodeURIComponent(attachment[2]);
        const key = `${sessionId}/${attachmentId}`;
        let part = attachmentBodies.get(key);
        if (!part) {
          // A live delta can render its picture or audio before any transcript read indexed it, and a
          // restarted plugin has an empty index for a cached transcript. Resolve the part from the
          // ring or the persisted log on demand: an attachment request must not race the detail read.
          if (/^\d+-\d+$/.test(attachmentId) && safeSessionId(sessionId)) {
            await decoratedEvents(sessionId);
            part = attachmentBodies.get(key);
          }
        }
        if (!part) return json(res, 404, { error: "no such attachment" });
        const served = attachmentBody(part);
        if (!served) return json(res, 404, { error: "attachment has no bytes this plugin can read" });
        return sendAttachment(req, res, served);
      }

      const send = url.pathname.match(/^\/sessions\/([^/]+)\/messages$/);
      if (send && req.method === "POST") {
        const id = decodeURIComponent(send[1]);
        if (!safeSessionId(id)) return json(res, 400, { error: "bad session id" });
        // Never load or run another agent's session: the harness's session service is not scoped to
        // this profile, so an id outside this agent's store must be refused, not resumed.
        if (!ownsSession(id)) return json(res, 404, { error: "no such session in this agent's store" });
        if (!acceptsTurnsOf(id)) return json(res, 409, { error: "this session belongs to another surface; it is read-only in Aviary" });
        // This is the one route that carries bytes; the 64 KiB default would refuse a real note or file.
        const body = await readBody(req, MAX_MESSAGE_BODY);
        // DSH's model providers cannot represent an audio part; accepting one would leave it in the
        // session history and make every later turn fail with UNSUPPORTED_CONTENT (measured 2026-12-07).
        if (body.audio !== undefined) {
          return json(res, 415, { error: "this harness cannot represent audio; send the transcript" });
        }
        const text = typeof body.text === "string" ? body.text.trim() : "";
        const files = Array.isArray(body.files) ? body.files : [];
        if (files.length > MAX_FILES) return json(res, 413, { error: `at most ${MAX_FILES} files per message` });
        const inline = [];
        const remote = [];
        let totalBytes = 0;
        for (const [index, file] of files.entries()) {
          if (!file || typeof file !== "object") return json(res, 400, { error: "a file needs a name, a type and data" });
          const name = safeFileName(file.name);
          const mime = safeMime(file.mime);
          if (typeof file.data === "string" && file.data) {
            const encoded = file.data.includes(",") ? file.data.split(",")[1] : file.data;
            const bytes = Buffer.from(encoded, "base64");
            if (bytes.length === 0) return json(res, 400, { error: `file ${index + 1} is empty` });
            totalBytes += bytes.length;
            if (totalBytes > MAX_FILE_BYTES) return json(res, 413, { error: "files are too large; 8 MiB in total" });
            inline.push({ name, mime, bytes });
          } else if (typeof file.url === "string" && /^https?:\/\//i.test(file.url)) {
            // The bridge issues a short-lived signed URL; the plugin fetches the bytes itself so they
            // never travel through the bridge process. The declared size (when the bridge knows it)
            // is checked before a download starts so an oversized upload is refused without fetching.
            const declared = Number.isFinite(Number(file.size)) && Number(file.size) > 0 ? Number(file.size) : undefined;
            if (declared !== undefined) {
              if (declared > MAX_FILE_BYTES || totalBytes + declared > MAX_FILE_BYTES) {
                return json(res, 413, { error: "files are too large; 8 MiB in total" });
              }
              totalBytes += declared;
            }
            remote.push({ name, mime, url: file.url });
          } else {
            return json(res, 400, { error: "a file needs data" });
          }
        }
        if (!text && inline.length + remote.length === 0) return json(res, 400, { error: "text or a file is required" });
        const mode = body.mode === "steer" ? "steer" : "turn";
        const voice = body.voice === true;
        let agent = liveOf(id);
        if (!agent) agent = await loadColdAgent(id);
        // `409` now means the harness could not load it either — a genuine miss, not a cold session
        if (!agent) return json(res, 409, { error: "this harness could not load that session" });
        const running = agent.status === "running";
        if (mode === "steer" && !running) return json(res, 409, { error: "no turn is running to steer" });
        // The browser's zone rides on the source with an rpcId, which is the shape the host's
        // time-context reads; only a canonical zone is put there (an invalid one would throw).
        const zone = canonicalTimeZone(body.clientTimeZone);
        const sender = normaliseSender(body.sender);
        if (remote.length > 0) {
          // Acknowledge now and fetch the signed URLs in the background; a slow link must not make
          // the sender's already-accepted message look refused.
          void deliverUploadMessage({ sessionId: id, text, zone, sender, inline, remote, voice }).catch((error) =>
            log.warn?.(`aviary: could not deliver files for ${id}: ${String(error?.message ?? error)}`),
          );
          return json(res, 202, { accepted: true, mode: running ? "steer" : "turn", pendingFiles: remote.length });
        }
        // The files land in the agent's own workspace; the model gets a pointer, never a part it cannot
        // represent. The window gets the bytes back through the projection (withUploads).
        const records = writeUploads(id, inline);
        const pointer = records.length ? `Attached:\n${records.map((file) => `- ${file.name}: ${file.path}`).join("\n")}` : "";
        const content = [text, pointer].filter(Boolean).join("\n\n");
        const source = {
          kind: "user",
          ...(zone ? { rpcId: randomUUID(), clientTimeZone: zone } : {}),
          ...(sender ? { sender } : {}),
        };
        const message = createUserMessage({ content: [{ type: "text", text: content }], source });
        if (records.length) rememberUploads(id, message.id, records);
        if (voice) injectVoiceContext(agent);
        // A spoken turn is a fresh request: stop the running turn and queue this one as a new turn
        // rather than steering into the old one.
        if (running && voice && mode === "turn") {
          if (typeof agent.cancel === "function") agent.cancel({ kind: "user" }, { keepInbox: true });
          else if (typeof agent.interrupt === "function") agent.interrupt();
          else if (typeof agent.stop === "function") agent.stop();
          if (typeof agent.followup === "function") agent.followup(message);
          else agent.steer?.(message);
          return json(res, 200, { accepted: true, mode: "turn", interrupted: true });
        }
        if (running) agent.steer?.(message);
        else agent.followup?.(message);
        return json(res, 200, { accepted: true, mode: running ? "steer" : "turn" });
      }

      const interrupt = url.pathname.match(/^\/sessions\/([^/]+)\/interrupt$/);
      if (interrupt && req.method === "POST") {
        const id = decodeURIComponent(interrupt[1]);
        if (!acceptsTurnsOf(id)) return json(res, 409, { error: "this session belongs to another surface; it is read-only in Aviary" });
        const agent = liveOf(id);
        if (!agent) return json(res, 409, { error: "session is not live in this instance" });
        // The DSH host's own stop is `cancel`: its Feishu surface aborts the active turn with
        // `agent.cancel({ kind: "user" }, { keepInbox: true })`, which leaves a queued steer in place.
        // Older/other hosts may name it `interrupt` or `stop`; neither is a 501, never a lie.
        if (typeof agent.cancel === "function") agent.cancel({ kind: "user" }, { keepInbox: true });
        else if (typeof agent.interrupt === "function") agent.interrupt();
        else if (typeof agent.stop === "function") agent.stop();
        else return json(res, 501, { error: "this harness has no stop path for a running turn" });
        return json(res, 202, { ok: true });
      }

      if (url.pathname === "/events") {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-store",
          connection: "keep-alive",
        });
        // Node holds headers until the first body write. An idle stream would otherwise look like a
        // hung request to a proxy or an impatient browser (2026-12-09).
        res.flushHeaders();
        const off = subscribeEvents((event, data) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        });
        const beat = setInterval(() => res.write(": beat\n\n"), 15000);
        req.on("close", () => {
          off();
          clearInterval(beat);
        });
        return;
      }

      if (url.pathname === "/debug") {
        // the discovery seam: what the host actually offers, so the mapping can be verified rather than
        // assumed (this is how the service surface was measured on the pilot instance)
        const service = agents();
        const sample = ring.ids()[0];
        const agent = sample ? liveOf(sample) : undefined;
        const store = service?.store;
        let storeList;
        for (const key of ["list", "all", "sessions", "entries", "query"]) {
          if (typeof store?.[key] !== "function") continue;
          try {
            const out = await store[key]();
            storeList = { key, kind: Array.isArray(out) ? `array(${out.length})` : typeof out, sample: JSON.stringify(out?.[0] ?? out).slice(0, 400) };
            break;
          } catch (error) {
            storeList = { key, error: String(error?.message ?? error).slice(0, 120) };
          }
        }
        const proto = (obj) => {
          const out = [];
          let p = obj;
          while (p && p !== Object.prototype && out.length < 60) {
            for (const k of Object.getOwnPropertyNames(p)) if (k !== "constructor" && !out.includes(k)) out.push(k);
            p = Object.getPrototypeOf(p);
          }
          return out;
        };
        return json(res, 200, {
          agentsKeys: service ? Object.keys(service) : [],
          storeKeys: store ? proto(store) : [],
          storeList,
          agentKeys: agent ? Object.keys(agent) : [],
          agentStatus: agent?.status,
          // the discovery seam for a host method we do not know yet: own keys and the prototype chain,
          // one level into the objects a turn actually lives on
          agent: agent
            ? {
                proto: proto(agent),
                session: agent.session ? { keys: Object.keys(agent.session), proto: proto(agent.session) } : undefined,
                inbox: agent.inbox ? { keys: Object.keys(agent.inbox), proto: proto(agent.inbox) } : undefined,
                scope: agent.scope ? { keys: Object.keys(agent.scope), proto: proto(agent.scope) } : undefined,
                loopCtx: agent.loopCtx ? { keys: Object.keys(agent.loopCtx), proto: proto(agent.loopCtx) } : undefined,
                activityDone: typeof agent.activityDone,
              }
            : undefined,
          sessionController: (() => {
            const controller = ctx.get?.("sessionController");
            return controller ? { keys: Object.keys(controller), proto: proto(controller) } : undefined;
          })(),
          agentsServiceProto: service ? proto(service) : undefined,
          sessions: ring.ids().length,
          services: (() => {
            const names = ["agents", "sessions", "session", "sessionStore", "sessionList", "catalog", "history", "projections", "approval", "userQuestions", "profileContext", "logger", "loader", "timer"];
            const found = {};
            for (const name of names) {
              try {
                const svc = ctx.get?.(name);
                if (svc !== undefined) found[name] = proto(svc).slice(0, 12);
              } catch {
                /* a service that throws on get is not available */
              }
            }
            return found;
          })(),
          sessionStore: (() => {
            try {
              const sessions = ctx.get("sessions");
              const st = sessions?.store;
              const keys = st && typeof st.keys === "function" ? [...st.keys()] : [];
              const proj = sessions?.projections;
              return {
                storeKind: st === undefined ? "none" : Array.isArray(st) ? "array" : typeof st,
                size: typeof st?.size === "number" ? st.size : st?.size,
                keys: keys.slice(0, 3),
                projections: proj === undefined ? "none" : proto(proj).slice(0, 10),
                projectKind: typeof proj,
              };
            } catch (error) {
              return { error: String(error?.message ?? error).slice(0, 160) };
            }
          })(),
          storeSize: typeof store?.size === "number" ? store.size : store?.size,
          storeSample: (() => {
            try {
              const keys = typeof store?.keys === "function" ? [...store.keys()] : [];
              const first = keys[0];
              const record = first ? store.get(first) : undefined;
              return {
                keys: keys.slice(0, 3),
                recordKeys: record ? Object.keys(record) : [],
                recordProto: record ? proto(record) : [],
                sample: JSON.stringify(record).slice(0, 600),
              };
            } catch (error) {
              return { error: String(error?.message ?? error).slice(0, 160) };
            }
          })(),
        });
      }

      return json(res, 404, { error: "no such endpoint" });
    } catch (error) {
      log.warn?.(`aviary: request failed: ${error?.message ?? String(error)}`);
      return json(res, Number(error?.status) || 500, { error: String(error?.message ?? error) });
    }
  };

  // The loopback door is always available for the agent-facing A2A adapter CLI on this host. With an
  // explicit debug_port it serves the whole contract; otherwise it is an ephemeral A2A-only door, so
  // channel-only production does not expose the harness sessions on loopback.
  const server = debugPort
    ? createServer(handle)
    : createServer((req, res) => {
        let path = "";
        try {
          path = new URL(req.url, `http://${req.headers.host ?? host}`).pathname;
        } catch {
          /* a malformed request is not an adapter route */
        }
        // Adapter routes plus the identity/liveness probes a watchdog may ask of the discovery URL.
        if (!path.startsWith("/a2a/") && path !== "/health" && path !== "/describe") {
          return json(res, 404, { error: "no such endpoint" });
        }
        return handle(req, res);
      });

  // One event subscription for both doors: the loopback SSE route and the outbound channel. The
  // bridge's adapter re-emits these frames as SSE, so a browser stream looks exactly as it did.
  const subscribeEvents = (write) => {
    const off = ring.subscribe((sessionId, event) => {
      write(event?.type ?? "item", { sessionId, event });
      if (!sessionId || !event?.type) return;
      try {
        // Canonical deltas: the client can apply the projected item and the moved session row
        // without a second round trip. The raw host event still goes out for older clients.
        const projected = projectEvents(withUploads([event], uploadsFor(sessionId)), sessionId);
        if (projected.items?.length || projected.title) {
          write("aviary/item", {
            sessionId,
            ...(projected.items?.length ? { items: projected.items } : {}),
            ...(projected.title ? { title: projected.title } : {}),
          });
        }
        const entry = ring.read(sessionId);
        if (entry) {
          const row = sessionOf(sessionId, rpcCache.rows?.get(sessionId));
          const parent = row.lineage?.parentId;
          const tagMap = readSessionTagMap();
          const tags = tagMap.get(sessionId) ?? (typeof parent === "string" ? tagMap.get(parent) : undefined);
          write("aviary/row", {
            sessionId,
            session: { ...row, ...(tags ? { tags } : {}), progress: progressFor(sessionId) },
          });
        }
      } catch {
        /* the raw event is already out; a projection hiccup must not close the stream */
      }
    });
    const offSay = subscribeSays((sessionId, item, options) =>
      write("aviary/say", { sessionId, item, ...(options?.notify ? { notify: true } : {}) }),
    );
    const offClosed = subscribeClosed((sessionId, closed) => write("aviary/closed", { sessionId, closed }));
    const offProgress = subscribeProgress((sessionId, payload) => write("aviary/progress", { sessionId, ...payload }));
    return () => {
      off();
      offSay();
      offClosed();
      offProgress();
    };
  };

  /**
   * The runtime channel. The plugin is the initiator: one outbound WSS carrying the same requests the
   * loopback server answers, plus the events the bridge fans out. A configured bridge is the only
   * transport the bridge uses; the loopback port stays for local debugging.
   */
  const bridge = bridgeBase;
  const token = runtimeToken;
  const startChannel = () => {
    if (!bridge || !token) return () => {};
    const url = `${bridge.replace(/^http/, "ws")}/api/runtimes/channel`;
    let socket;
    let unsubscribe = () => {};
    let retry = 1000;
    let stopped = false;
    const send = (value) => {
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      // A bridge that stops reading must not let the agent's memory grow without bound; a new
      // connection is cheaper than an unbounded queue and the read path re-syncs on reconnect.
      // Keep enough room for an attachment reply (8 MiB raw is ~11 MiB base64 on the wire, with
      // two already allowed in flight) so a normal large file does not terminate its own channel.
      if (socket.bufferedAmount > 64 * 1024 * 1024) {
        socket.terminate();
        return;
      }
      socket.send(JSON.stringify(value));
    };
    const localCall = (message) =>
      new Promise((resolve, reject) => {
        if (String(message.path ?? "").split("?")[0] === "/events") {
          return reject(new Error("events are pushed over the channel, not called"));
        }
        const req = Readable.from(message.body ? [Buffer.from(message.body, "base64")] : []);
        req.method = message.method ?? "GET";
        req.url = message.path ?? "/";
        req.headers = { host: `${host}:${debugPort ?? 0}`, ...(message.headers ?? {}) };
        const res = new Collector();
        res.on("finish", () => resolve({ status: res.status, headers: res.headers, body: Buffer.concat(res.chunks).toString("base64") }));
        res.on("error", reject);
        handle(req, res).catch(reject);
      });
    const connect = () => {
      if (stopped) return;
      let watchdog;
      let lastSeen = Date.now();
      const touch = () => {
        lastSeen = Date.now();
      };
      // A bridge restart can leave the TCP/TLS socket half-open: no `error`, no `close`, so the old
      // client waited forever and the bridge showed the runtime as unreachable. Bound the handshake
      // and abort a connection that has not produced a message or heartbeat for a minute.
      socket = new WebSocket(url, {
        headers: { authorization: `Bearer ${token}` },
        handshakeTimeout: 15_000,
      });
      socket.on("open", () => {
        retry = 1000;
        touch();
        send({
          type: "hello",
          contract: 1,
          ...(config.agent || enrolledConfig.agentId
            ? { agent: String(config.agent ?? enrolledConfig.agentId) }
            : {}),
          ...(config.runtime || enrolledConfig.runtimeId
            ? { runtime: String(config.runtime ?? enrolledConfig.runtimeId) }
            : {}),
        });
        unsubscribe = subscribeEvents((event, data) => send({ type: "event", event, data }));
        log.info?.(`aviary: runtime channel connected to ${bridge}`);
        watchdog = setInterval(() => {
          if (Date.now() - lastSeen < 60_000) return;
          try {
            socket.terminate();
          } catch {
            /* already gone */
          }
        }, 15_000);
        watchdog.unref?.();
      });
      socket.on("message", async (raw) => {
        touch();
        let message;
        try {
          message = JSON.parse(String(raw));
        } catch {
          return;
        }
        if (message?.type !== "call") return;
        try {
          send({ type: "reply", id: message.id, ...(await localCall(message)) });
        } catch (error) {
          send({ type: "error", id: message.id, error: String(error?.message ?? error) });
        }
      });
      socket.on("ping", touch);
      socket.on("pong", touch);
      socket.on("unexpected-response", (_request, response) => {
        // A 5xx/401 during a bridge restart is a handshake failure, not a live channel; drain the
        // response so the socket can close and the normal retry path can run.
        try {
          response.resume();
        } catch {
          /* already consumed */
        }
        try {
          socket.terminate();
        } catch {
          /* already gone */
        }
      });
      socket.on("close", () => {
        if (watchdog) {
          clearInterval(watchdog);
          watchdog = undefined;
        }
        unsubscribe();
        unsubscribe = () => {};
        if (stopped) return;
        setTimeout(connect, retry + Math.floor(Math.random() * 250));
        retry = Math.min(retry * 2, 30_000);
      });
      socket.on("error", (error) => {
        log.warn?.(`aviary: runtime channel error: ${error?.message ?? error}`);
        try {
          socket.terminate();
        } catch {
          /* already gone */
        }
      });
    };
    connect();
    return () => {
      stopped = true;
      unsubscribe();
      try {
        socket?.close();
      } catch {
        /* already gone */
      }
    };
  };

  ctx.effect(() => startChannel());

  ctx.effect(() => {
    startedAt = Date.now();
    server.listen(debugPort ?? 0, host, () => {
      const actualPort = server.address()?.port ?? debugPort;
      log.info?.(
        debugPort
          ? `aviary: harness API on http://${host}:${debugPort} (contract 1)`
          : `aviary: message adapter door on http://${host}:${actualPort}`,
      );
      // The local adapter door is how the agent's client finds this plugin without knowing a port or
      // holding a bridge token. Same-host only; the files are 0600 in the agent's workspace. The door
      // is written under both names until every client reads `.aviary.json`.
      try {
        const dir = workspaceCwd ?? profileDir;
        if (dir && actualPort) {
          mkdirSync(dir, { recursive: true });
          for (const name of [".aviary.json", ".aviary-a2a.json"]) {
            writeFileSync(join(dir, name), JSON.stringify({ agent: agentId, url: `http://${host}:${actualPort}` }), { mode: 0o600 });
          }
        }
      } catch {
        /* discovery is a convenience; the bridge is the authority */
      }
    });
    server.on("error", (error) => log.warn?.(`aviary: server error: ${error?.message ?? String(error)}`));
    return () => {
      server.close();
    };
  });

  /** Is a session cwd inside this profile's workspace? Symlinks are resolved when both exist. */
  const insideWorkspace = (candidate) => {
    const base = workspaceCwd ?? profileDir;
    if (!base) return false;
    try {
      const root = realpathSync(base);
      const target = realpathSync(candidate);
      return target === root || target.startsWith(root + sep);
    } catch {
      const root = resolve(base);
      const target = resolve(candidate);
      return target === root || target.startsWith(root + sep);
    }
  };

  ctx.effect(() => {
    const off = ctx.on("session/event", (session, event) => {
      try {
        const sessionId = session?.sessionId ?? session?.id ?? event?.sessionId;
        if (!sessionId) return;
        const candidate = session?.cwd ?? session?.workspaceCwd ?? session?.agent?.cwd;
        // a known session of this profile is accepted even if its cwd is a symlink or another path;
        // an unknown one is accepted only when its cwd proves it lives in this workspace
        if (typeof candidate === "string" && candidate) {
          if (!insideWorkspace(candidate) && !ownsSession(sessionId)) return;
        } else if (!ownsSession(sessionId)) return;
        const pushed = attachMedia(sessionId, event);
        ring.push(sessionId, pushed);
        indexAttachmentParts(sessionId, [pushed]);
        try {
          a2aOnSessionEvent(sessionId, event);
        } catch (error) {
          log.warn?.(`aviary: a2a event hook failed: ${error?.message ?? String(error)}`);
        }
      } catch (error) {
        log.warn?.(`aviary: event not recorded: ${error?.message ?? String(error)}`);
      }
    });
    return () => off?.();
  });

  log.info?.(`aviary: row active ${debugPort ? `(debug port ${debugPort})` : "(channel only)"}`);
}
