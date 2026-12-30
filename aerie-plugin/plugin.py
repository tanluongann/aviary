"""aviary — the Aviary harness API for aerie (contract 1, see aviary's docs/HARNESS-API.md).

Why this exists: the window used to read this harness from outside — `ssh <agent> sudo sqlite3` over the
LAN, mapping a private schema it did not own. Aerie has its own model (sessions, session_items,
session_tasks, tasks, requests), so the mapping belongs here, next to the data, and the window becomes a
client.

Two rules, both measured rather than assumed:

* **Reads use aerie's own access layer** (`aerie.db.Database(..., readonly=True)` on the same file the
  supervisor writes), never a second schema of my own. A read-only handle on a WAL database is safe from a
  second process and cannot take a write lock.
* **Writes go through the supervisor** (`aerie.mgmt.client.MgmtClient` on the management socket): a
  message is `chat.send`, a stop is `tasks.cancel`, a decision is `requests.answer`. The plugin never
  writes the database directly, because events, leases and the outbox belong to the process that owns
  them.

Capabilities advertised are exactly what is implemented. No `steering` (aerie records steers only from
its own runtime, at a turn boundary), no `create`, no `stream`, no `voice` (the message write takes
text). Inbound media is read-only: the event's blob reference is served after its digest and size check.
"""

from __future__ import annotations

import base64
import hashlib
import html
import json
import logging
import mimetypes
import os
import queue
import re
import shutil
import stat
import threading
import time
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any
from urllib.parse import parse_qs, quote, unquote, urlparse
import urllib.error
import urllib.request
from zoneinfo import ZoneInfo

from aerie.db import Database
from aerie.mgmt.client import MgmtClient
from aerie.store.blobs import BlobStore

log = logging.getLogger("aerie.plugin.aviary")

CONTRACT = 1
MAX_ITEMS = 160
MAX_TEXT = 4000
BODY_LIMIT = 64 * 1024
MAX_ATTACHMENT = 16 * 1024 * 1024
BLOB_REF = re.compile(r"sha256:[0-9a-f]{64}")
PROGRESS_ID = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")
SESSION_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")
MAX_PROGRESS_TASKS = 8
MAX_MEDIA_BYTES = 8 * 1024 * 1024
MAX_ARTIFACT_BYTES = 256 * 1024
MAX_SAY_CHARS = 4000
MAX_FILES = 8
MAX_FILE_BYTES = 8 * 1024 * 1024
# Signed object URLs are fetched off the send request: an agent host on a slow link can take a
# minute or more for a phone photo, and holding the HTTP response open that long made the bridge's
# 50 s timeout (and the window's 55 s one) mark an accepted message "not delivered".
FILE_FETCH_TIMEOUT_S = 120.0
FILE_FETCH_ATTEMPTS = 2
UPLOADS_FILE = "uploads.jsonl"

# The agent's own appearance: a small file in its home, and the portrait beside it. The plugin reads it
# (the harness owns the agent's machine); Aviary only ever asks the plugin. The file is the agent's to
# write — a missing or broken one is "no appearance", never an error.
THEME_FILE = os.path.expanduser("~/.aviary/theme.json")
# The agent's voice for read-aloud and calls (docs/AGENT-VOICE.md): `{voiceId, modelId?}`, its own
# file beside the theme; read fresh per request, missing or broken means "no voice of its own".
VOICE_FILE = os.path.expanduser("~/.aviary/voice.json")
# Tags are the agent's own too, in a file named for it beside the theme; read per request so the
# agent's own write is seen without a restart, and written atomically when a human saves in Aviary.
TAG_PATTERN = re.compile(r"^[^\W_][\w.-]{0,23}$")
MAX_TAGS = 12
IMAGE_TYPES = {"gif": "image/gif", "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg", "webp": "image/webp"}
MAX_AVATAR = 4 * 1024 * 1024

# session_items.kind → who spoke. Anything unknown renders as the agent rather than disappearing, and
# `background status` is dropped: it is a progress note, not a turn in the conversation.
ROLE_OF_KIND = {
    "message": "user",
    "reply": "assistant",
    "outbound message": "assistant",
    "voice transcript": "user",
    "voice response": "assistant",
    "vision response": "assistant",
}
SKIP_KINDS = {"background status"}


def _clamp(text: str, limit: int = MAX_TEXT) -> str:
    text = text or ""
    return text if len(text) <= limit else f"{text[:limit]}\n… ({len(text) - limit} more characters)"


def _iso(value: Any) -> str:
    """Aerie stores ISO strings; a missing time is 'now' only where the caller says so."""
    return str(value) if value else ""


def _session_title(scope: str, label: str | None = None) -> str:
    """`workflow:dreaming` reads as a place; a ULID reads as a row id, so it is shortened."""
    if scope.startswith("child:"):
        # a child session exists to do one task: the task's own words name it better than a ULID
        return _first_line(label) if label else f"child session · {scope[6:][:8]}"
    if scope == "workflow:dreaming":
        return "dreaming"
    if scope.startswith("workflow:"):
        return f"workflow · {scope[9:]}"
    return f"session · {scope}"


def _schedule_cadence(cron: str, zone_name: str = "") -> str:
    """A daily cron reads as "daily 04:00 · Asia/Shanghai"; anything else keeps its cron expression."""
    raw = str(cron or "").strip()
    suffix = f" · {zone_name}" if zone_name else ""
    match = re.fullmatch(r"(\d{1,2})\s+(\d{1,2})\s+\*\s+\*\s+\*", raw)
    if match:
        minute, hour = int(match.group(1)), int(match.group(2))
        if 0 <= minute <= 59 and 0 <= hour <= 23:
            return f"daily {hour:02d}:{minute:02d}{suffix}"
    return f"cron {raw}{suffix}" if raw else ""


def _schedule_title(kind: str, target: str = "") -> str:
    """The words a person knows a scheduled job by; the kind stays the machine fact."""
    if kind == "dreaming.daily":
        return "dreaming"
    if kind == "a2a.digest":
        return f"digest to {target}" if target else "digest"
    return kind or "schedule"


def _first_line(text: str, limit: int = 120) -> str:
    line = (text or "").strip().split("\n")[0]
    return line if len(line) <= limit else f"{line[: limit - 1]}…"


def _payload(value: Any) -> Any:
    """An event payload, or None. A broken payload is no attachment, never an exception."""
    if not isinstance(value, str) or not value:
        return None
    try:
        return json.loads(value)
    except (TypeError, ValueError):
        return None


def _attachment_of(session_id: str, event_id: str, payload: Any) -> dict[str, Any] | None:
    """The media an event carries, as a pointer the window can ask this plugin for.

    Aerie stores media in its content-addressed blob store and records the reference on the event that
    brought it in; the transcript row is only the text. The blob itself is served by `GET /attachments`.
    """
    if not event_id or not isinstance(payload, dict):
        return None
    attachment = payload.get("attachment")
    if not isinstance(attachment, dict):
        return None
    ref = attachment.get("blob_ref")
    if not isinstance(ref, str) or not BLOB_REF.fullmatch(ref):
        return None
    mime = str(attachment.get("mime") or attachment.get("mime_type") or "").lower()
    label = mime or "application/octet-stream"
    if mime.startswith("image/"):
        kind = "image"
    elif mime.startswith("audio/"):
        kind = "audio"
    elif mime.startswith("video/"):
        kind = "video"
    else:
        kind = "file"
    out: dict[str, Any] = {
        "id": event_id,
        "kind": kind,
        "url": f"/attachments/{quote(session_id, safe='')}/{quote(event_id, safe='')}",
        "mime": label,
    }
    title = attachment.get("name") or attachment.get("filename") or attachment.get("title")
    if isinstance(title, str) and title.strip():
        out["title"] = title.strip()[:200]
    duration = attachment.get("duration_ms", attachment.get("durationMs"))
    if isinstance(duration, (int, float)) and duration >= 0:
        out["durationMs"] = int(duration)
    return out


def _stored_attachments(session_id: str, value: Any) -> list[dict[str, Any]]:
    """Chat media aerie attached to this item (ADR-0050), as window pointers."""
    if not isinstance(value, str) or not value:
        return []
    try:
        stored = json.loads(value)
    except (TypeError, ValueError):
        return []
    if not isinstance(stored, list):
        return []
    out: list[dict[str, Any]] = []
    for entry in stored:
        if not isinstance(entry, dict):
            continue
        media_id = entry.get("media_id")
        ref = entry.get("blob_ref")
        if not isinstance(media_id, str) or not media_id:
            continue
        if not isinstance(ref, str) or not BLOB_REF.fullmatch(ref):
            continue
        kind = str(entry.get("kind") or "file")
        pointer: dict[str, Any] = {
            "id": media_id,
            "kind": kind if kind in ("image", "audio", "video", "file") else "file",
            "url": f"/attachments/{quote(session_id, safe='')}/{quote(media_id, safe='')}",
            "mime": str(entry.get("mime") or "application/octet-stream").lower(),
        }
        title = entry.get("title") or entry.get("name")
        if isinstance(title, str) and title.strip():
            pointer["title"] = title.strip()[:200]
        out.append(pointer)
    return out


def _served_by(payload: Any) -> dict[str, str] | None:
    """The model aerie recorded on a reply event, as the window's ModelRef."""
    if not isinstance(payload, dict):
        return None
    model = payload.get("model")
    if not isinstance(model, str) or "/" not in model:
        return None
    provider, name = model.split("/", 1)
    return {"provider": provider, "model": name} if provider and name else None


def _clean_title(value: Any, fallback: str) -> str:
    text = re.sub(r"[\x00-\x1f\x7f]", " ", str(value or "")).strip()[:200]
    return text or fallback


def _panel_document(title: str, mime: str, kind: str, name: str, data: bytes) -> str:
    """A self-contained panel page for one file; HTML is the document, everything else is wrapped."""
    if mime in ("text/html", "application/xhtml+xml") or name.lower().endswith((".html", ".htm")):
        return data.decode("utf-8", "replace")
    label = html.escape(title)
    if kind == "image":
        body = f'<img src="data:{mime};base64,{base64.b64encode(data).decode()}" alt="{html.escape(name)}">'
    elif kind == "audio":
        body = f'<audio controls preload="metadata" src="data:{mime};base64,{base64.b64encode(data).decode()}"></audio>'
    elif kind == "video":
        body = f'<video controls preload="metadata" src="data:{mime};base64,{base64.b64encode(data).decode()}"></video>'
    else:
        body = f"<pre>{html.escape(data.decode('utf-8', 'replace'))}</pre>"
    return (
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">"
        f"<title>{label}</title><style>:root{{color-scheme:light dark}}"
        "html,body{height:100%;margin:0}body{display:flex;flex-direction:column;align-items:center;"
        "justify-content:center;gap:16px;padding:24px;box-sizing:border-box;background:#f7f7f8;"
        "color:#1b1b1b;font:14px/1.5 system-ui,sans-serif}"
        "@media(prefers-color-scheme:dark){body{background:#161616;color:#eee}h1{color:#eee}p{color:#aaa}}"
        "h1{font-size:16px;margin:0;text-align:center}p{margin:0;color:#666;text-align:center}"
        "img,video{max-width:100%;max-height:80vh;border-radius:8px}"
        "audio{width:min(100%,32rem)}pre{max-width:100%;max-height:80vh;overflow:auto;white-space:pre-wrap;"
        "background:rgba(127,127,127,.12);padding:16px;border-radius:8px}</style></head>"
        f"<body><h1>{label}</h1>{body}</body></html>"
    )


def _inline_md(text: str) -> str:
    """The inline part of the report subset: bold, italics, code, escaped first."""
    out = html.escape(text, quote=False)
    out = re.sub(r"\*\*(.+?)\*\*", r"<strong>\1</strong>", out)
    out = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"<em>\1</em>", out)
    out = re.sub(r"`([^`]+)`", r"<code>\1</code>", out)
    return out


def _dream_body(text: str) -> str:
    """The report is Markdown: headings, bullets, paragraphs, bold, italics and inline code.

    A document is read, so it gets paragraphs rather than a `<pre>`; the subset is deliberately small —
    the transcript's full renderer stays in the window, this only lays out the agent's own report.
    """
    blocks: list[str] = []
    para: list[str] = []
    bullets: list[list[str]] = []

    def flush_para() -> None:
        if para:
            blocks.append(f"<p>{_inline_md(' '.join(para))}</p>")
            para.clear()

    def flush_bullets() -> None:
        if bullets:
            items = "".join(f"<li>{_inline_md(' '.join(item))}</li>" for item in bullets)
            blocks.append(f"<ul>{items}</ul>")
            bullets.clear()

    for raw in text.splitlines():
        line = raw.strip()
        if not line:
            flush_para()
            flush_bullets()
            continue
        heading = re.match(r"^(#{1,4})\s+(.*)$", line)
        if heading:
            flush_para()
            flush_bullets()
            level = min(3, len(heading.group(1)))
            blocks.append(f"<h{level + 1}>{_inline_md(heading.group(2))}</h{level + 1}>")
            continue
        bullet = re.match(r"^(?:-|\*)\s+(.*)$", line)
        if bullet:
            flush_para()
            bullets.append([bullet.group(1)])
            continue
        if bullets:
            bullets[-1].append(line)
        else:
            para.append(line)
    flush_para()
    flush_bullets()
    return "".join(blocks)


def _dream_document(title: str, text: str) -> str:
    """The latest dream report as a page a person reads: paper, not a log file."""
    label = html.escape(title)
    return (
        "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\">"
        f"<title>{label}</title><style>"
        ":root{color-scheme:light dark}html,body{margin:0}"
        "body{background:var(--aviary-surface-0,#f8f8f8);color:var(--aviary-text,#1b1b1b);"
        "font:14px/1.65 var(--aviary-font-sans,system-ui,sans-serif);padding:40px 24px}"
        "main{max-width:46rem;margin:0 auto}"
        "header{margin:0 0 28px;padding-bottom:16px;border-bottom:1px solid var(--aviary-line,#ddd)}"
        ".eyebrow{margin:0 0 6px;color:var(--aviary-text-faint,#777);font-size:12px}"
        "h1{margin:0;font-size:20px;line-height:1.25;letter-spacing:-.01em}"
        "h2,h3,h4{margin:24px 0 8px;font-size:15px;line-height:1.35}"
        "p{margin:0 0 12px}ul{margin:0 0 12px;padding-left:20px}li{margin:0 0 6px}"
        "code{font-family:var(--aviary-font-mono,monospace);font-size:.92em;"
        "background:color-mix(in oklab,var(--aviary-text,#1b1b1b) 6%,transparent);padding:1px 4px;border-radius:4px}"
        "</style></head><body><main><header><p class=\"eyebrow\">nightly memory review</p>"
        f"<h1>{label}</h1></header>{_dream_body(text)}</main></body></html>"
    )


def _parse_range(header: str | None, size: int) -> tuple[int, int] | None:
    """A byte range a media element asked for; None means the whole body or an unsatisfiable range."""
    if not header:
        return None
    match = re.fullmatch(r"bytes=(\d*)-(\d*)", header.strip())
    if not match:
        return None
    start_raw, end_raw = match.groups()
    if not start_raw and not end_raw:
        return None
    if not start_raw:
        start = max(0, size - int(end_raw))
        end = size - 1
    else:
        start = int(start_raw)
        end = int(end_raw) if end_raw else size - 1
    if start < 0 or end < start or start >= size:
        return None
    return start, min(end, size - 1)


def _clean_tag(value: Any) -> str:
    return value.strip().lstrip("#").strip() if isinstance(value, str) else ""


def _tag_problem(value: Any) -> str | None:
    tag = _clean_tag(value)
    if not tag:
        return "a tag cannot be empty"
    if len(tag) > 24:
        return "a tag is at most 24 characters"
    if not TAG_PATTERN.match(tag):
        return "a tag uses letters, numbers and . _ - only"
    return None


def _safe_file_name(value: Any, fallback: str = "file") -> str:
    """A browser filename is a suggestion: keep a safe base name, never a path."""
    name = os.path.basename(str(value or "").replace("\\", "/"))
    name = re.sub(r"[\x00-\x1f\x7f]", " ", name).strip().strip(".")
    name = re.sub(r"[^A-Za-z0-9._ -]+", "_", name)[:120].strip()
    return name if name and name not in (".", "..") else fallback


def _clean_mime(value: Any, name: str) -> str:
    mime = str(value or mimetypes.guess_type(name)[0] or "application/octet-stream").lower()
    return mime if re.fullmatch(r"[a-z0-9.+-]+/[a-z0-9.+-]+", mime) else "application/octet-stream"


def _validate_tags(value: Any) -> tuple[list[str] | None, str | None]:
    if not isinstance(value, list):
        return None, "tags must be a list"
    out: list[str] = []
    seen: set[str] = set()
    for item in value:
        problem = _tag_problem(item)
        if problem:
            return None, problem
        tag = _clean_tag(item)
        key = tag.lower()
        if key in seen:
            continue
        seen.add(key)
        out.append(tag)
    if len(out) > MAX_TAGS:
        return None, f"{MAX_TAGS} tags at most"
    return out, None


def _sender_of(source: Any, owner: Any) -> dict[str, Any] | None:
    """Who wrote a user-role item, from aerie's event source/owner (never inventing a name)."""
    if not isinstance(source, str) or not source:
        return None
    who = str(owner).strip() if isinstance(owner, str) and owner.strip() else ""
    if source == "aviary":
        return {"kind": "human", "id": who or "owner", "name": who or "owner"}
    if source == "cli":
        return {
            "kind": "human",
            "id": f"cli:{who or 'unknown'}",
            "name": f"{who} · via CLI" if who else "via CLI",
        }
    if source == "feishu":
        return {
            "kind": "human",
            "id": f"feishu:{who or 'unknown'}",
            "name": f"{who} · via Feishu" if who else "via Feishu",
        }
    return None


def page_items(
    items: list[dict[str, Any]],
    before: str | None = None,
    limit: int = 20,
) -> tuple[list[dict[str, Any]], bool, str | None]:
    """Newest page of at most `limit` user/assistant rows plus their tool rows.

    `before` is the id of the oldest item the caller already holds; the page ends before it. The
    returned cursor is the oldest kept item's id, so the next request pages further back.
    """
    if before:
        at = next((index for index, item in enumerate(items) if item.get("id") == before), None)
        if at is None:
            return [], False, None
        scoped = items[:at]
    else:
        scoped = items
    if not scoped:
        return [], False, None
    seen = 0
    start = len(scoped)
    for index in range(len(scoped) - 1, -1, -1):
        role = scoped[index].get("role")
        if role in ("user", "assistant"):
            seen += 1
            if seen > limit:
                next_index = index + 1
                while next_index < len(scoped) and scoped[next_index].get("role") not in ("user", "assistant"):
                    next_index += 1
                start = next_index
                break
        start = index
    page = scoped[start:]
    return page, start > 0, str(page[0].get("id")) if page and page[0].get("id") is not None else None


class AviaryPlugin:
    """One instance per agent, on its own loopback port. `start()`/`stop()` are the whole lifecycle."""

    def __init__(self, ctx, config: dict[str, Any] | None = None) -> None:
        self.ctx = ctx
        self.config = dict(config or {})
        self.agent_id: str = ctx.agent_id
        self.owner: str = getattr(ctx.config, "owner", "owner")
        self.host = str(self.config.get("host", "127.0.0.1"))
        self.port = int(self.config["port"]) if self.config.get("port") not in (None, "") else None
        # The runtime channel: with a bridge URL and token the plugin dials out to the bridge and
        # answers the same contract on that one authenticated socket. The loopback server stays for
        # local debugging and for a host that has not migrated yet.
        self.bridge = str(self.config.get("bridge") or "").rstrip("/")
        self.token = str(self.config.get("token") or "")
        self.runtime = str(self.config.get("runtime") or f"aerie-{self.agent_id}")
        self.db_path = str(ctx.config.db.path)
        self.socket_path = str(ctx.config.mgmt_socket)
        # read-only access to the same content-addressed store the harness writes: attachment bytes are
        # never copied into Aviary, and the plugin is the only thing that opens them
        self._blobs = BlobStore(ctx.config.blobs_dir)
        self._db: Database | None = None
        self._server: ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._mgmt_timeout = float(self.config.get("mgmt_timeout", 8.0))
        # Display-only task progress. Aeria has no first-class progress event, so the plugin keeps the
        # tasks it is told about; one JSON sidecar per agent survives a plugin restart.
        self._progress_lock = threading.Lock()
        self._progress: dict[str, list[dict[str, Any]]] = {}
        self._progress_loaded = False
        self._progress_file = str(
            self.config.get("progress_file")
            or os.path.join(os.path.dirname(THEME_FILE), f"progress-{self.agent_id}.json")
        )
        # Aviary-only overlays: say lines, closed chats and panel artifacts. They are display state,
        # never aerie history; sidecars make them survive a plugin restart. Chat media is not an
        # overlay: aerie writes it onto the reply item (ADR-0050).
        self._state_dir = str(self.config.get("state_dir") or os.path.dirname(THEME_FILE))
        self._state_lock = threading.RLock()
        self._state_loaded = False
        # Uploaded files arriving by signed URL are fetched in the background; the session reads as
        # running while the bytes are on their way (sessionId -> {count, at}).
        self._pending_uploads: dict[str, dict[str, Any]] = {}
        self._says: dict[str, list[dict[str, Any]]] = {}
        self._closed: set[str] = set()
        self._outbound: dict[str, list[dict[str, Any]]] = {}
        self._artifacts: dict[str, list[dict[str, Any]]] = {}
        self._media_dir = os.path.join(self._state_dir, f"media-{self.agent_id}")
        self._tags_path = os.path.join(self._state_dir, f"aviary-tags-{self.agent_id}.json")
        # SSE subscribers: one bounded queue per open /events connection.
        self._event_lock = threading.Lock()
        self._event_listeners: set[queue.Queue] = set()
        # The channel: one outbound socket, one sender thread, one event pump per connection.
        self._channel_lock = threading.Lock()
        self._channel_thread: threading.Thread | None = None
        self._channel_stop = threading.Event()
        self._channel_out: queue.Queue[dict[str, Any] | None] = queue.Queue()
        self._channel_ws: Any = None
        # The Aviary communication adapter: open request ids and their harness mapping (docs/AVIARY-MESSAGES.md).
        self._a2a_requests: dict[str, dict[str, Any]] = {}
        self._a2a_loaded = False

    # ---- lifecycle -----------------------------------------------------
    def start(self) -> None:
        self._db = Database(self.db_path, readonly=True)
        # A loopback door always exists for the local agent-facing A2A adapter CLI. With an explicit
        # port it serves the whole contract (debug); without one it binds an ephemeral port and only
        # answers /a2a/* so production does not expose harness sessions on loopback.
        self._adapter_only_door = self.port is None
        handler = _make_handler(self)
        self._server = ThreadingHTTPServer((self.host, self.port or 0), handler)
        self._server.daemon_threads = True
        self._thread = threading.Thread(
            target=self._server.serve_forever, name="aviary-http", daemon=True
        )
        self._thread.start()
        bound = self._server.server_address[1]
        if self.port is not None:
            log.info(
                "aviary: harness API on http://%s:%s (contract %s, agent %s)",
                self.host, self.port, CONTRACT, self.agent_id,
            )
        else:
            log.info("aviary: A2A adapter door on http://%s:%s", self.host, bound)
        # The local adapter door is how the agent's CLI finds this plugin without a bridge token.
        try:
            root = self._workspace_root()
            if root:
                target = os.path.join(root, ".aviary-a2a.json")
                with open(target, "w", encoding="utf-8") as handle:
                    json.dump({"agent": self.agent_id, "url": f"http://{self.host}:{bound}"}, handle)
                os.chmod(target, 0o600)
        except OSError:
            pass
        if self.bridge and self.token:
            self._channel_thread = threading.Thread(
                target=self._channel_loop, name="aviary-channel", daemon=True
            )
            self._channel_thread.start()
            log.info("aviary: runtime channel -> %s", self.bridge)
        elif self.bridge or self.token:
            log.warning("aviary: bridge and token must be set together; staying on the loopback API")

    def stop(self) -> None:
        self._channel_stop.set()
        self._channel_out.put(None)
        with self._channel_lock:
            websocket = self._channel_ws
            self._channel_ws = None
        if websocket is not None:
            try:
                websocket.close()
            except Exception:  # noqa: BLE001 — a closed socket is already stopped
                pass
        if self._channel_thread is not None:
            self._channel_thread.join(timeout=3)
            self._channel_thread = None
        if self._server is not None:
            self._server.shutdown()
            self._server.server_close()
            self._server = None
        if self._db is not None:
            self._db.close()
            self._db = None
        log.info("aviary: stopped")

    # ---- the one contract -------------------------------------------------
    # Both doors — the loopback HTTP server and the outbound channel — call this. One routing table,
    # so the channel cannot drift from the contract the plugin already serves.

    @staticmethod
    def _json(status: int, payload: dict[str, Any]) -> tuple[int, dict[str, str], bytes]:
        body = json.dumps(payload).encode("utf-8")
        return status, {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"}, body

    @classmethod
    def _result(cls, result: tuple[int, dict[str, Any]]) -> tuple[int, dict[str, str], bytes]:
        status, payload = result
        return cls._json(status, payload)

    # ---- the agent's tags: its own file, read per request ----
    def tags(self) -> list[str]:
        """What the agent's file says, validated; a missing or broken file is no tags."""
        try:
            with open(self._tags_path, encoding="utf-8") as handle:
                value = json.load(handle)
        except (OSError, ValueError):
            return []
        items = value.get("tags") if isinstance(value, dict) else value
        if not isinstance(items, list):
            return []
        out: list[str] = []
        seen: set[str] = set()
        for item in items:
            tag = _clean_tag(item)
            if _tag_problem(tag):
                continue
            key = tag.lower()
            if key in seen:
                continue
            seen.add(key)
            out.append(tag)
            if len(out) >= MAX_TAGS:
                break
        return out

    def set_tags(self, tags: list[str]) -> None:
        """Replace the agent's tags in its own file, atomically."""
        os.makedirs(self._state_dir, exist_ok=True)
        temporary = f"{self._tags_path}.{os.getpid()}.tmp"
        with open(temporary, "w", encoding="utf-8") as handle:
            json.dump({"tags": tags}, handle, separators=(",", ":"))
        os.replace(temporary, self._tags_path)

    # ---- the agent's per-session tags: its own file, read per request ----
    def _session_tag_map(self) -> dict[str, list[str]]:
        """Map session id -> tags from aviary-session-tags-<agent>.json; missing/broken means none."""
        path = os.path.join(self._state_dir, f"aviary-session-tags-{self.agent_id}.json")
        try:
            with open(path, encoding="utf-8") as handle:
                value = json.load(handle)
        except (OSError, ValueError):
            return {}
        if not isinstance(value, dict):
            return {}
        source = value.get("sessions") if isinstance(value.get("sessions"), dict) else value
        out: dict[str, list[str]] = {}
        for session_id, items in source.items():
            if not isinstance(session_id, str) or not SESSION_ID.fullmatch(session_id):
                continue
            if isinstance(items, dict):
                items = items.get("tags")
            if not isinstance(items, list):
                continue
            tags: list[str] = []
            seen: set[str] = set()
            for item in items:
                tag = _clean_tag(item)
                if _tag_problem(tag):
                    continue
                key = tag.lower()
                if key in seen:
                    continue
                seen.add(key)
                tags.append(tag)
                if len(tags) >= MAX_TAGS:
                    break
            if tags:
                out[session_id] = tags
        return out

    @staticmethod
    def _attachment_response(
        data: bytes, mime: str, name: str, range_header: str | None,
    ) -> tuple[int, dict[str, str], bytes]:
        size = len(data)
        span = _parse_range(range_header, size)
        media = mime.startswith(("image/", "audio/", "video/")) or mime in ("application/pdf", "application/x-pdf")
        headers = {
            "content-type": mime,
            "cache-control": "no-store",
            "x-content-type-options": "nosniff",
            "content-security-policy": "sandbox",
            "accept-ranges": "bytes",
            "content-disposition": f'{"inline" if media else "attachment"}; filename="{name}"',
        }
        if range_header and span is None:
            headers["content-range"] = f"bytes */{size}"
            return 416, headers, b""
        if span is not None:
            start, end = span
            body = data[start : end + 1]
            headers["content-range"] = f"bytes {start}-{end}/{size}"
            status = 206
        else:
            body = data
            status = 200
        headers["content-length"] = str(len(body))
        return status, headers, body

    def dispatch(
        self,
        method: str,
        path: str,
        headers: Any = None,
        body: dict[str, Any] | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        try:
            return self._dispatch(method, path, headers, body)
        except Exception as exc:  # noqa: BLE001 — a broken client must not stop the agent
            log.warning("aviary: %s %s failed: %s", method, path, exc)
            return self._json(500, {"error": str(exc)})

    def _dispatch(
        self,
        method: str,
        path: str,
        headers: Any = None,
        body: dict[str, Any] | None = None,
    ) -> tuple[int, dict[str, str], bytes]:
        parsed = urlparse(path)
        route = parsed.path.rstrip("/") or "/"
        query = parse_qs(parsed.query)
        parts = [unquote(piece) for piece in route.split("/") if piece]
        lowered: dict[str, str] = {}
        if headers is not None:
            try:
                lowered = {str(key).lower(): str(value) for key, value in headers.items()}
            except AttributeError:
                lowered = {}
        payload = body if isinstance(body, dict) else {}

        if method == "GET":
            if route in ("/describe", "/health"):
                return self._json(200, self.describe())
            if route == "/closed":
                return self._json(200, {"ids": self.closed_ids()})
            if route == "/sessions":
                return self._json(200, self.list_sessions())
            if route == "/theme":
                return self._json(200, self.theme())
            if route == "/voice":
                return self._json(200, {"voice": self.voice()})
            if route == "/tags":
                return self._json(200, {"tags": self.tags()})
            if route == "/schedules":
                return self._json(200, {"schedules": self.schedules()})
            if route == "/a2a/threads":
                query_string = f"?{parsed.query}" if parsed.query else ""
                status, body = self._a2a_hub("GET", f"/api/a2a/runtime/threads{query_string}")
                return self._json(status, body)
            if route in ("/a2a/agents", "/a2a/directory"):
                query_string = f"?{parsed.query}" if parsed.query else ""
                status, body = self._a2a_hub("GET", f"/api/a2a/runtime/directory{query_string}")
                return self._json(status, body)
            if len(parts) == 3 and parts[0] == "a2a" and parts[1] == "requests":
                status, body = self._a2a_hub(
                    "GET", f"/api/a2a/runtime/requests/{quote(parts[2], safe='')}"
                )
                return self._json(status, body)
            if route == "/avatar":
                avatar = self.avatar()
                if avatar is None:
                    return self._json(404, {"error": "no avatar for this agent"})
                data, mime = avatar
                return (
                    200,
                    {"content-type": mime, "cache-control": "no-store", "content-length": str(len(data))},
                    data,
                )
            if len(parts) == 3 and parts[0] == "attachments":
                served = self.attachment(parts[1], parts[2])
                if served is None:
                    return self._json(404, {"error": "no such attachment"})
                return self._attachment_response(*served, lowered.get("range"))
            if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "progress":
                return self._json(200, {"tasks": self.progress_for(parts[1])})
            if len(parts) == 4 and parts[0] == "sessions" and parts[2] == "artifacts":
                if not self.owns_session(parts[1]):
                    return self._json(404, {"error": "no such session in this agent's store"})
                artifact = self.artifact_for(parts[1], parts[3])
                if artifact is None:
                    return self._json(404, {"error": "no such artifact"})
                return self._json(200, {"artifact": artifact})
            if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "artifacts":
                if not self.owns_session(parts[1]):
                    return self._json(404, {"error": "no such session in this agent's store"})
                return self._json(200, {"artifacts": self.artifacts_for(parts[1])})
            if len(parts) == 2 and parts[0] == "sessions":
                with_artifacts = query.get("artifacts", ["1"])[0] != "0"
                before = query.get("before", [None])[0]
                session = self.read_session(parts[1], artifacts_html=with_artifacts, before=before)
                if session is None:
                    return self._json(404, {"error": "no such session"})
                return self._json(200, session)

        if method == "POST":
            if route == "/a2a/requests":
                return self._result(self._a2a_deliver(payload))
            if route == "/a2a/to-person":
                return self._result(self._a2a_to_person(payload))
            if route == "/a2a/send":
                send_body = dict(payload)
                if isinstance(send_body.get("files"), list) and send_body["files"]:
                    problem, uploaded = self._a2a_upload_files(send_body["files"])
                    if problem is not None:
                        return self._json(problem, {"error": uploaded})
                    send_body["files"] = uploaded
                if isinstance(send_body.get("artifacts"), list) and send_body["artifacts"]:
                    problem, uploaded = self._a2a_upload_artifacts(send_body["artifacts"])
                    if problem is not None:
                        return self._json(problem, {"error": uploaded})
                    send_body["artifacts"] = uploaded
                return self._result(self._a2a_hub("POST", "/api/a2a/runtime/messages", send_body))
            if len(parts) == 4 and parts[0] == "a2a" and parts[1] == "requests" and parts[3] in ("reply", "progress", "cancel"):
                request_id = parts[2]
                action = parts[3]
                record = self._a2a_state().get(request_id)
                if action == "reply":
                    uploaded_files: list[dict[str, Any]] = []
                    if isinstance(payload.get("files"), list) and payload["files"]:
                        problem, uploaded = self._a2a_upload_files(payload["files"])
                        if problem is not None:
                            return self._json(problem, {"error": uploaded})
                        uploaded_files = uploaded
                    uploaded_artifacts: list[dict[str, Any]] = []
                    if isinstance(payload.get("artifacts"), list) and payload["artifacts"]:
                        problem, uploaded = self._a2a_upload_artifacts(payload["artifacts"])
                        if problem is not None:
                            return self._json(problem, {"error": uploaded})
                        uploaded_artifacts = uploaded
                    out: dict[str, Any] = {"state": "completed", "provenance": "explicit"}
                    if isinstance(payload.get("parts"), list):
                        out["parts"] = payload["parts"]
                    elif payload.get("result") is not None:
                        out["result"] = payload["result"]
                    else:
                        result: dict[str, Any] = {}
                        if payload.get("text") is not None:
                            result["text"] = str(payload["text"])
                        if payload.get("data") is not None:
                            result["data"] = payload["data"]
                        if uploaded_files:
                            result["files"] = uploaded_files
                        if uploaded_artifacts:
                            result["artifacts"] = uploaded_artifacts
                        out["result"] = result
                    if record is not None:
                        record["explicit"] = True
                        record["state"] = "completed"
                        record["at"] = datetime.now(timezone.utc).isoformat()
                        self._a2a_save()
                    return self._json(*self._a2a_report(request_id, out))
                if action == "progress":
                    progress = {
                        key: payload[key]
                        for key in ("label", "text", "percent", "etaSeconds")
                        if payload.get(key) is not None
                    }
                    if record is not None and record.get("state") != "completed":
                        record["state"] = "progress"
                        record["at"] = datetime.now(timezone.utc).isoformat()
                        self._a2a_save()
                    return self._json(*self._a2a_report(request_id, {"state": "progress", "progress": progress}))
                if record is not None:
                    record["state"] = "cancelled"
                    record["at"] = datetime.now(timezone.utc).isoformat()
                    self._a2a_save()
                cancel: dict[str, Any] = {"state": "cancelled"}
                if isinstance(payload.get("reason"), str):
                    cancel["reason"] = payload["reason"]
                return self._json(*self._a2a_report(request_id, cancel))
            if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "messages":
                mode = "steer" if payload.get("mode") == "steer" else "turn"
                return self._result(self.send_message(parts[1], str(payload.get("text") or ""), mode, payload))
            if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "say":
                return self._result(self.remember_say(parts[1], str(payload.get("text") or "")))
            if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "media":
                return self._result(self.accept_media(parts[1], payload))
            if len(parts) == 3 and parts[0] == "sessions" and parts[2] in ("close", "unclose"):
                return self._result(self.set_closed(parts[1], parts[2] == "close"))
            if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "interrupt":
                return self._result(self.interrupt(parts[1]))
            if len(parts) == 3 and parts[0] == "sessions" and parts[2] == "progress":
                return self._result(self.set_progress(parts[1], payload))
            if len(parts) == 2 and parts[0] == "approvals":
                return self._result(self.decide(parts[1], str(payload.get("verdict") or "")))

        if method == "PUT":
            if route == "/tags":
                tags, problem = _validate_tags(payload.get("tags"))
                if problem is not None:
                    return self._json(400, {"error": problem})
                try:
                    self.set_tags(tags or [])
                except OSError as error:
                    return self._json(500, {"error": f"could not store tags: {error}"})
                return self._json(200, {"tags": tags or []})

        if method == "DELETE":
            if len(parts) == 4 and parts[0] == "sessions" and parts[2] == "progress":
                return self._result(self.remove_progress(parts[1], parts[3]))

        return self._json(404, {"error": "no such endpoint"})

    # ---- the outbound channel --------------------------------------------
    def _channel_loop(self) -> None:
        try:
            from websockets.exceptions import ConnectionClosed
            from websockets.sync.client import connect
        except ImportError:
            log.warning("aviary: the websockets package is not available; staying on the loopback API")
            return
        url = self.bridge.replace("https://", "wss://").replace("http://", "ws://") + "/api/runtimes/channel"
        backoff = 1.0
        while not self._channel_stop.is_set():
            try:
                with connect(
                    url,
                    additional_headers={"Authorization": f"Bearer {self.token}"},
                    open_timeout=10,
                    close_timeout=2,
                ) as websocket:
                    with self._channel_lock:
                        self._channel_ws = websocket
                    backoff = 1.0
                    websocket.send(json.dumps({
                        "type": "hello",
                        "contract": CONTRACT,
                        "agent": self.agent_id,
                        "runtime": self.runtime,
                    }))
                    done = threading.Event()
                    # a stale sentinel from the previous connection would stop the new sender
                    while True:
                        try:
                            self._channel_out.get_nowait()
                        except queue.Empty:
                            break
                    sender = threading.Thread(
                        target=self._channel_send_loop,
                        args=(websocket,),
                        name="aviary-channel-send",
                        daemon=True,
                    )
                    sender.start()
                    pump = threading.Thread(
                        target=self._channel_event_loop,
                        args=(done,),
                        name="aviary-channel-events",
                        daemon=True,
                    )
                    pump.start()
                    last_ping = time.monotonic()
                    try:
                        while not self._channel_stop.is_set():
                            try:
                                raw = websocket.recv(timeout=1)
                            except TimeoutError:
                                # A bridge restart can leave the TCP socket half-open: `recv` times
                                # out forever and the runtime never reappears (measured 2026-12-14:
                                # an ESTAB socket to the bridge with no channel entry for minutes).
                                # Ask for a pong every 15 s; no answer in 5 s means this connection
                                # is dead, so close it and let the loop dial again.
                                if time.monotonic() - last_ping >= 15:
                                    if not websocket.ping().wait(5):
                                        raise ConnectionError("the runtime channel stopped answering")
                                    last_ping = time.monotonic()
                                continue
                            last_ping = time.monotonic()
                            try:
                                message = json.loads(raw)
                            except (TypeError, ValueError):
                                continue
                            if message.get("type") != "call":
                                continue
                            try:
                                encoded = base64.b64decode(message.get("body") or "")
                                body = json.loads(encoded.decode("utf-8") or "{}") if encoded else {}
                                status, headers, reply = self.dispatch(
                                    str(message.get("method") or "GET"),
                                    str(message.get("path") or "/"),
                                    message.get("headers") or {},
                                    body if isinstance(body, dict) else {},
                                )
                                self._channel_out.put({
                                    "type": "reply",
                                    "id": message.get("id"),
                                    "status": status,
                                    "headers": headers,
                                    "body": base64.b64encode(reply).decode("ascii"),
                                })
                            except Exception as exc:  # noqa: BLE001 — one bad call is not a dead agent
                                self._channel_out.put({
                                    "type": "error",
                                    "id": message.get("id"),
                                    "error": str(exc),
                                })
                    finally:
                        done.set()
                        self._channel_out.put(None)
                        with self._channel_lock:
                            self._channel_ws = None
            except ConnectionClosed as exc:
                # a bridge restart, a lease expiry or a deliberate stop: reconnect is the normal state
                log.info("aviary: runtime channel closed: %s", exc)
            except Exception as exc:  # noqa: BLE001 — reconnect is the normal state after a restart
                log.warning("aviary: runtime channel failed: %s", exc)
            if self._channel_stop.wait(backoff):
                break
            backoff = min(backoff * 2, 30.0)

    def _channel_send_loop(self, websocket: Any) -> None:
        while True:
            item = self._channel_out.get()
            if item is None:
                return
            try:
                websocket.send(json.dumps(item))
            except Exception:  # noqa: BLE001 — the receive loop sees the close and reconnects
                return

    def _channel_event_loop(self, done: threading.Event) -> None:
        listener = self.subscribe()
        try:
            while not done.is_set() and not self._channel_stop.is_set():
                try:
                    event, data = listener.get(timeout=0.5)
                except queue.Empty:
                    continue
                try:
                    payload = json.loads(data)
                except (TypeError, ValueError):
                    continue
                self._channel_out.put({"type": "event", "event": event, "data": payload})
        finally:
            self.unsubscribe(listener)

    # ---- reads ---------------------------------------------------------
    def _rows(self, sql: str, params: tuple = ()) -> list[dict[str, Any]]:
        if self._db is None:
            return []
        return [dict(row) for row in self._db.query(sql, params)]

    # ---- Aviary-only overlays ------------------------------------------
    def _state_path(self, name: str) -> str:
        return os.path.join(self._state_dir, f"aviary-{name}-{self.agent_id}.json")

    def _load_state_locked(self) -> None:
        if self._state_loaded:
            return
        self._state_loaded = True

        def read(name: str, default: Any) -> Any:
            try:
                with open(self._state_path(name), encoding="utf-8") as handle:
                    value = json.load(handle)
                return value if isinstance(value, type(default)) else default
            except (OSError, ValueError):
                return default

        self._says = read("says", {})
        self._outbound = read("outbound", {})
        self._artifacts = read("artifacts", {})
        closed = read("closed", {})
        ids = closed.get("ids") if isinstance(closed, dict) else []
        self._closed = {item for item in (ids or []) if isinstance(item, str) and SESSION_ID.fullmatch(item)}

    def _save_state_locked(self, name: str) -> None:
        value = {"ids": sorted(self._closed)} if name == "closed" else getattr(self, f"_{name}")
        try:
            os.makedirs(self._state_dir, exist_ok=True)
            target = self._state_path(name)
            temporary = f"{target}.tmp"
            with open(temporary, "w", encoding="utf-8") as handle:
                json.dump(value, handle, separators=(",", ":"))
            os.replace(temporary, target)
        except OSError as exc:  # noqa: BLE001 — display state must not stop a turn
            log.warning("aviary: could not persist %s: %s", name, exc)

    def _emit(self, event: str, payload: dict[str, Any]) -> None:
        data = json.dumps(payload, separators=(",", ":"))
        with self._event_lock:
            listeners = list(self._event_listeners)
        for listener in listeners:
            try:
                listener.put_nowait((event, data))
            except queue.Full:
                pass

    def subscribe(self) -> queue.Queue:
        listener: queue.Queue = queue.Queue(maxsize=128)
        with self._event_lock:
            self._event_listeners.add(listener)
        return listener

    def unsubscribe(self, listener: queue.Queue) -> None:
        with self._event_lock:
            self._event_listeners.discard(listener)

    def says_for(self, session_id: str) -> list[dict[str, Any]]:
        if not SESSION_ID.fullmatch(session_id):
            return []
        with self._state_lock:
            self._load_state_locked()
            return [dict(item) for item in self._says.get(session_id, [])]

    def remember_say(self, session_id: str, text: str, *, hub: bool = False) -> tuple[int, dict[str, Any]]:
        """One display-only line of this agent. A line said mid-turn needs a turn; a line the hub
        delivered for a person does not, and it asks the person's window for a push."""
        if not SESSION_ID.fullmatch(session_id):
            return 400, {"error": "bad session id"}
        rows = self._rows("SELECT 1 FROM sessions WHERE session_id = ? AND agent_id = ?", (session_id, self.agent_id))
        if not rows:
            return 404, {"error": "no such session"}
        text = text.strip()
        if not text:
            return 400, {"error": "text is required"}
        if len(text) > MAX_SAY_CHARS:
            return 413, {"error": f"at most {MAX_SAY_CHARS} characters"}
        if not hub and not any(task.get("status") == "running" for task in self._session_tasks(session_id)):
            return 409, {"error": "no turn is running in this session"}
        item = {"id": f"say-{uuid.uuid4().hex}", "role": "assistant", "text": text, "at": datetime.now(timezone.utc).isoformat()}
        with self._state_lock:
            self._load_state_locked()
            self._says.setdefault(session_id, []).append(item)
            self._save_state_locked("says")
        self._emit("aviary/say", {"sessionId": session_id, "item": item, **({"notify": True} if hub else {})})
        return 200, {"ok": True, "item": item}

    def closed_ids(self) -> list[str]:
        with self._state_lock:
            self._load_state_locked()
            return sorted(self._closed)

    def is_closed(self, session_id: str) -> bool:
        with self._state_lock:
            self._load_state_locked()
            return session_id in self._closed

    def set_closed(self, session_id: str, closed: bool) -> tuple[int, dict[str, Any]]:
        if not SESSION_ID.fullmatch(session_id):
            return 400, {"error": "bad session id"}
        if not self._rows("SELECT 1 FROM sessions WHERE session_id = ? AND agent_id = ?", (session_id, self.agent_id)):
            return 404, {"error": "no such session"}
        if closed and any(task.get("status") == "running" for task in self._session_tasks(session_id)):
            return 409, {"error": "finish or stop the turn before closing this session"}
        with self._state_lock:
            self._load_state_locked()
            if closed:
                self._closed.add(session_id)
            else:
                self._closed.discard(session_id)
            self._save_state_locked("closed")
        self._emit("aviary/closed", {"sessionId": session_id, "closed": closed})
        return 200, {"ok": True, "sessionId": session_id, "closed": closed}

    def outbound_for(self, session_id: str) -> list[dict[str, Any]]:
        if not SESSION_ID.fullmatch(session_id):
            return []
        with self._state_lock:
            self._load_state_locked()
            return [dict(record) for record in self._outbound.get(session_id, [])]

    def dream_artifact(self, session_id: str) -> dict[str, Any] | None:
        """The latest finished dream pass, published as a document on the dreaming session.

        Dreaming is its own lane, not the main conversation: the report is a reply in
        `workflow:dreaming`, and the same lane carries it as a document (2026-12-11 feedback: *"dreaming
        could be a separate session/task"*). The artifact id is stable, so each night updates the same
        document instead of growing the list; the lane's transcript keeps every pass.
        """
        runs = self._rows(
            "SELECT r.scheduled_for AS scheduled_for, st.session_id AS lane "
            "FROM dreaming_runs r JOIN tasks t ON t.task_id = r.task_id "
            "JOIN session_tasks st ON st.task_id = r.task_id "
            "WHERE r.agent_id = ? AND t.status = 'done' ORDER BY r.scheduled_for DESC LIMIT 1",
            (self.agent_id,),
        )
        if not runs:
            return None
        lane = str(runs[0].get("lane") or "")
        if session_id != lane:
            return None
        reply = (
            self._rows(
                "SELECT text FROM session_items WHERE session_id = ? AND kind IN ('reply','outbound message') "
                "AND text <> '' ORDER BY created_at DESC LIMIT 1",
                (lane,),
            )
            if SESSION_ID.fullmatch(lane)
            else []
        )
        text = str(reply[0].get("text") or "") if reply else ""
        if not text.strip():
            return None
        when = str(runs[0].get("scheduled_for") or "")
        # The host may be UTC while the schedule is the owner's timezone (aerie.yaml `timezone`), so
        # label the pass by the day it ran for the person, not by the server's clock.
        try:
            zone = ZoneInfo(str(getattr(self.ctx.config, "timezone", "") or ""))
        except Exception:  # noqa: BLE001 — an unknown zone falls back to the process's local time
            zone = None
        try:
            local = datetime.fromisoformat(when.replace("Z", "+00:00")).astimezone(zone)
            date = local.strftime("%Y-%m-%d")
        except ValueError:
            date = when[:10]
        title = f"Dream pass — {date}"
        return {
            "id": "dream-report",
            "kind": "html",
            "title": title,
            "html": _dream_document(title, text),
            "sessionId": session_id,
        }

    def owns_session(self, session_id: str) -> bool:
        """This agent's own session/task: artifact reads must not reach another agent's records."""
        if session_id.startswith("task-"):
            return bool(
                self._rows(
                    "SELECT 1 FROM tasks WHERE task_id = ? AND agent_id = ?",
                    (session_id[5:], self.agent_id),
                )
            )
        return bool(
            self._rows(
                "SELECT 1 FROM sessions WHERE session_id = ? AND agent_id = ?",
                (session_id, self.agent_id),
            )
        )

    def artifacts_for(self, session_id: str, html: bool = True) -> list[dict[str, Any]]:
        if not SESSION_ID.fullmatch(session_id):
            return []
        found: list[dict[str, Any]] = []
        with self._state_lock:
            self._load_state_locked()
            for artifact in self._artifacts.get(session_id, []):
                item = dict(artifact)
                if not html:
                    item.pop("html", None)
                found.append(item)
        # An agent may simply write an HTML file under its workspace's session folder; project it too.
        # A metadata-only read skips the body: a transcript read must not pay for every artifact's HTML.
        root = self._workspace_root()
        if root:
            folder = os.path.join(root, "artifacts", session_id)
            try:
                names = sorted(
                    name
                    for name in os.listdir(folder)
                    if not name.startswith(".") and name.lower().endswith(".html")
                )
            except OSError:
                names = []
            folder_real = os.path.realpath(folder)
            artifacts_root = os.path.realpath(os.path.join(root, "artifacts"))
            if not (folder_real == artifacts_root or folder_real.startswith(artifacts_root + os.sep)):
                names = []
            seen = {artifact.get("id") for artifact in found}
            for name in names[:8]:
                if name in seen:
                    continue
                path = os.path.join(folder, name)
                try:
                    # lstat: a symlink named *.html must not expose a file outside the artifact folder
                    info = os.lstat(path)
                    if not stat.S_ISREG(info.st_mode) or info.st_size <= 0 or info.st_size > MAX_ARTIFACT_BYTES:
                        continue
                    real = os.path.realpath(path)
                    if not real.startswith(folder_real + os.sep):
                        continue
                    if html:
                        with open(path, "rb") as handle:
                            data = handle.read(MAX_ARTIFACT_BYTES + 1)
                        if not data or len(data) > MAX_ARTIFACT_BYTES:
                            continue
                        body = data.decode("utf-8", "replace")
                    else:
                        body = None
                except OSError:
                    continue
                found.append({
                    "id": name,
                    "kind": "html",
                    "title": os.path.splitext(name)[0].replace("-", " "),
                    "revision": f"{info.st_mtime_ns}-{info.st_size}",
                    **({"html": body} if html else {}),
                    "sessionId": session_id,
                })
        report = self.dream_artifact(session_id)
        if report is not None and all(item.get("id") != report["id"] for item in found):
            if html:
                found.append(report)
            else:
                found.append({key: value for key, value in report.items() if key != "html"})
        return found

    def artifact_for(self, session_id: str, artifact_id: str) -> dict[str, Any] | None:
        """One artifact by id, without reading its siblings."""
        if not SESSION_ID.fullmatch(session_id):
            return None
        if not artifact_id or artifact_id.startswith("."):
            return None
        if "/" in artifact_id or "\\" in artifact_id:
            return None
        # panel artifacts carry their media id (not a .html filename); workspace files do
        with self._state_lock:
            self._load_state_locked()
            for artifact in self._artifacts.get(session_id, []):
                if artifact.get("id") == artifact_id:
                    return dict(artifact)
        root = self._workspace_root()
        if root and artifact_id.lower().endswith(".html"):
            folder = os.path.join(root, "artifacts", session_id)
            path = os.path.join(folder, artifact_id)
            try:
                folder_real = os.path.realpath(folder)
                artifacts_root = os.path.realpath(os.path.join(root, "artifacts"))
                if not (folder_real == artifacts_root or folder_real.startswith(artifacts_root + os.sep)):
                    raise OSError("outside the artifact root")
                info = os.lstat(path)
                if not stat.S_ISREG(info.st_mode) or info.st_size <= 0 or info.st_size > MAX_ARTIFACT_BYTES:
                    raise OSError("not an artifact")
                if not os.path.realpath(path).startswith(folder_real + os.sep):
                    raise OSError("outside the artifact folder")
                with open(path, "rb") as handle:
                    data = handle.read(MAX_ARTIFACT_BYTES + 1)
                if data and len(data) <= MAX_ARTIFACT_BYTES:
                    return {
                        "id": artifact_id,
                        "kind": "html",
                        "title": os.path.splitext(artifact_id)[0].replace("-", " "),
                        "revision": f"{info.st_mtime_ns}-{info.st_size}",
                        "html": data.decode("utf-8", "replace"),
                        "sessionId": session_id,
                    }
            except OSError:
                pass
        report = self.dream_artifact(session_id)
        if report is not None and report.get("id") == artifact_id:
            return report
        return None

    def _workspace_root(self) -> str | None:
        try:
            root = self.ctx.config.agent_workspace_dir(self.agent_id)
        except Exception:  # noqa: BLE001 — a missing workspace means no workspace artifacts
            return None
        try:
            return os.path.realpath(str(root))
        except OSError:
            return None

    def _inbox_dir(self, session_id: str) -> str | None:
        root = self._workspace_root()
        if not root or not SESSION_ID.fullmatch(session_id):
            return None
        return os.path.join(root, "inbox", session_id)

    def _uploads_for(self, session_id: str) -> dict[str, list[dict[str, Any]]]:
        """Uploaded files per user-message event id, from the session's inbox sidecar."""
        folder = self._inbox_dir(session_id)
        if not folder:
            return {}
        out: dict[str, list[dict[str, Any]]] = {}
        try:
            with open(os.path.join(folder, UPLOADS_FILE), encoding="utf-8") as handle:
                for line in handle:
                    if not line.strip():
                        continue
                    try:
                        row = json.loads(line)
                    except ValueError:
                        continue
                    if not isinstance(row, dict) or not isinstance(row.get("id"), str) or not isinstance(row.get("files"), list):
                        continue
                    files = [item for item in row["files"] if isinstance(item, dict) and isinstance(item.get("id"), str)]
                    if files:
                        out[row["id"]] = files
        except OSError:
            pass
        return out

    def _remember_uploads(self, session_id: str, message_id: str, files: list[dict[str, Any]]) -> None:
        folder = self._inbox_dir(session_id)
        if not folder:
            return
        try:
            os.makedirs(folder, exist_ok=True)
            with open(os.path.join(folder, UPLOADS_FILE), "a", encoding="utf-8") as handle:
                handle.write(json.dumps({"id": message_id, "at": datetime.now(timezone.utc).isoformat(), "files": files}, separators=(",", ":")) + "\n")
        except OSError:
            pass

    def _read_upload_files(self, raw: Any) -> tuple[int, str] | tuple[None, dict[str, list[dict[str, Any]]]]:
        """Validate upload descriptors without downloading URL files; returns inline + remote lists."""
        if not isinstance(raw, list):
            return 400, "files must be an array"
        if len(raw) > MAX_FILES:
            return 413, f"at most {MAX_FILES} files per message"
        inline: list[dict[str, Any]] = []
        remote: list[dict[str, Any]] = []
        total = 0
        for index, file in enumerate(raw):
            if not isinstance(file, dict):
                return 400, "a file needs a name, a type and data"
            name = _safe_file_name(file.get("name"), f"file-{index + 1}")
            mime = _clean_mime(file.get("mime"), name)
            kind = "image" if mime.startswith("image/") else "file"
            if isinstance(file.get("data"), str) and file["data"]:
                encoded = file["data"].split(",")[1] if "," in file["data"] else file["data"]
                try:
                    data = base64.b64decode(encoded, validate=True)
                except Exception:  # noqa: BLE001
                    return 400, f"file {index + 1} is not valid base64"
                if not data:
                    return 400, f"file {index + 1} is empty"
                total += len(data)
                if len(data) > MAX_FILE_BYTES or total > MAX_FILE_BYTES:
                    return 413, "files are too large; 8 MiB in total"
                inline.append({"name": name, "mime": mime, "kind": kind, "bytes": data, "size": len(data)})
            elif isinstance(file.get("url"), str) and re.match(r"^https?://", file["url"], re.I):
                declared = file.get("size")
                if isinstance(declared, (int, float)) and not isinstance(declared, bool) and declared > 0:
                    declared = int(declared)
                    if declared > MAX_FILE_BYTES or total + declared > MAX_FILE_BYTES:
                        return 413, "files are too large; 8 MiB in total"
                    total += declared
                remote.append({"name": name, "mime": mime, "kind": kind, "url": file["url"]})
            else:
                return 400, "a file needs data"
        return None, {"inline": inline, "remote": remote}

    def _download_upload_file(self, file: dict[str, Any], index: int) -> dict[str, Any]:
        last_error: Exception | None = None
        for attempt in range(FILE_FETCH_ATTEMPTS):
            try:
                with urllib.request.urlopen(file["url"], timeout=FILE_FETCH_TIMEOUT_S) as response:
                    data = response.read(MAX_FILE_BYTES + 1)
                if not data:
                    raise ValueError("file is empty")
                if len(data) > MAX_FILE_BYTES:
                    raise OverflowError("file is too large")
                return {**file, "bytes": data, "size": len(data)}
            except urllib.error.HTTPError as exc:
                last_error = exc
                if 400 <= exc.code < 500:
                    break
            except (ValueError, OverflowError) as exc:
                last_error = exc
                break
            except Exception as exc:  # noqa: BLE001
                last_error = exc
            if attempt + 1 < FILE_FETCH_ATTEMPTS:
                time.sleep(0.6)
        raise RuntimeError(f"could not download file {index + 1}: {last_error}")

    def _store_upload_files(
        self, session_id: str, prepared: list[dict[str, Any]],
    ) -> tuple[int, str] | tuple[None, list[dict[str, Any]]]:
        """Write prepared files into the agent's workspace inbox and return their records."""
        folder = self._inbox_dir(session_id)
        if not folder:
            return 500, "the agent's workspace is not on disk"
        records: list[dict[str, Any]] = []
        try:
            os.makedirs(folder, exist_ok=True)
            for index, item in enumerate(prepared):
                target = os.path.join(folder, f"{uuid.uuid4().hex}-{index}-{item['name']}")
                with open(target, "xb") as handle:
                    handle.write(item["bytes"])
                records.append({
                    "id": f"upload-{uuid.uuid4().hex}",
                    "name": item["name"],
                    "mime": item["mime"],
                    "kind": item["kind"],
                    "size": item["size"],
                    "path": target,
                })
        except OSError as exc:
            for record in records:
                try:
                    os.unlink(record["path"])
                except OSError:
                    pass
            return 500, f"could not store the file: {exc}"
        return None, records

    def _prepare_upload_files(self, session_id: str, raw: Any) -> tuple[int, str] | tuple[None, list[dict[str, Any]]]:
        """Validate, download and write browser files into the agent's workspace inbox (synchronous path)."""
        problem, parsed = self._read_upload_files(raw)
        if problem is not None:
            return int(problem), str(parsed)  # type: ignore[arg-type]
        assert isinstance(parsed, dict)
        prepared = list(parsed["inline"])
        total = sum(item["size"] for item in prepared)
        for index, item in enumerate(parsed["remote"]):
            try:
                downloaded = self._download_upload_file(item, index)
            except OverflowError:
                return 413, "files are too large; 8 MiB in total"
            except ValueError:
                return 400, f"file {index + 1} is empty"
            except Exception:  # noqa: BLE001
                return 400, f"could not download file {index + 1}"
            total += downloaded["size"]
            if downloaded["size"] > MAX_FILE_BYTES or total > MAX_FILE_BYTES:
                return 413, "files are too large; 8 MiB in total"
            prepared.append(downloaded)
        return self._store_upload_files(session_id, prepared)

    def _pending_upload_mark(self, session_id: str, delta: int) -> None:
        with self._state_lock:
            pending = getattr(self, "_pending_uploads", None)
            if pending is None:
                pending = {}
                self._pending_uploads = pending
            current = pending.get(session_id)
            count = (current["count"] if current else 0) + delta
            if count > 0:
                pending[session_id] = {
                    "count": count,
                    "at": (current or {}).get("at") or datetime.now(timezone.utc).isoformat(),
                }
            else:
                pending.pop(session_id, None)

    def _pending_upload_info(self, session_id: str) -> dict[str, Any] | None:
        with self._state_lock:
            pending = getattr(self, "_pending_uploads", None) or {}
            return dict(pending[session_id]) if session_id in pending else None

    def _deliver_upload_message(
        self,
        session_id: str,
        text: str,
        inline: list[dict[str, Any]],
        remote: list[dict[str, Any]],
    ) -> None:
        """Download signed-URL files off the request, then hand the message to the agent."""
        try:
            prepared = list(inline)
            total = sum(item["size"] for item in prepared)
            downloaded = [self._download_upload_file(item, index) for index, item in enumerate(remote)]
            for item in downloaded:
                total += item["size"]
                if item["size"] > MAX_FILE_BYTES or total > MAX_FILE_BYTES:
                    raise OverflowError("files are too large; 8 MiB in total")
            prepared.extend(downloaded)
            problem, stored = self._store_upload_files(session_id, prepared)
            if problem is not None:
                raise RuntimeError(str(stored))
            records = stored if isinstance(stored, list) else []
            pointer = ""
            if records:
                pointer = "Attached:\n" + "\n".join(f"- {record['name']}: {record['path']}" for record in records)
            content = "\n\n".join(part for part in (text.strip(), pointer) if part)
            try:
                result = self._mgmt("chat.send", {"agent_id": self.agent_id, "text": content, "source": "aviary"})
            except Exception:
                for record in records:
                    try:
                        os.unlink(record["path"])
                    except OSError:
                        pass
                raise
            event_id = (result or {}).get("event_id")
            if records and isinstance(event_id, str) and event_id:
                self._remember_uploads(session_id, event_id, records)
        except Exception as exc:  # noqa: BLE001
            log.warning("aviary: could not deliver files for %s: %s", session_id, exc)
        finally:
            self._pending_upload_mark(session_id, -1)

    def _upload_file(self, session_id: str, attachment_id: str) -> tuple[bytes, str, str] | None:
        """Serve a file the human uploaded with a message, after proving it stayed in its inbox."""
        folder = self._inbox_dir(session_id)
        if not folder:
            return None
        for files in self._uploads_for(session_id).values():
            for record in files:
                if record.get("id") != attachment_id:
                    continue
                path = record.get("path")
                if not isinstance(path, str):
                    return None
                real = os.path.realpath(path)
                if not real.startswith(os.path.realpath(folder) + os.sep):
                    return None
                try:
                    info = os.stat(real)
                    if not stat.S_ISREG(info.st_mode) or info.st_size <= 0 or info.st_size > MAX_FILE_BYTES:
                        return None
                    with open(real, "rb") as handle:
                        data = handle.read(MAX_FILE_BYTES + 1)
                except OSError:
                    return None
                if not data or len(data) > MAX_FILE_BYTES:
                    return None
                return data, _clean_mime(record.get("mime"), str(record.get("name") or "file")), _safe_file_name(record.get("name"), "file")
        return None

    def _load_progress_locked(self) -> None:
        if self._progress_loaded:
            return
        self._progress_loaded = True
        try:
            with open(self._progress_file, encoding="utf-8") as handle:
                stored = json.load(handle)
        except (OSError, ValueError):
            return
        if not isinstance(stored, dict):
            return
        for session_id, tasks in stored.items():
            if isinstance(session_id, str) and SESSION_ID.fullmatch(session_id) and isinstance(tasks, list):
                self._progress[session_id] = [task for task in tasks if isinstance(task, dict) and task.get("id")]

    def _persist_progress_locked(self) -> None:
        try:
            os.makedirs(os.path.dirname(self._progress_file), exist_ok=True)
            temporary = f"{self._progress_file}.tmp"
            with open(temporary, "w", encoding="utf-8") as handle:
                json.dump(self._progress, handle, separators=(",", ":"))
            os.replace(temporary, self._progress_file)
        except OSError as exc:  # noqa: BLE001 — progress is display-only; losing it must not stop a turn
            log.warning("aviary: could not persist progress: %s", exc)

    def progress_for(self, session_id: str) -> list[dict[str, Any]]:
        if not SESSION_ID.fullmatch(session_id):
            return []
        with self._progress_lock:
            self._load_progress_locked()
            return [dict(task) for task in self._progress.get(session_id, [])]

    def set_progress(self, session_id: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        if not SESSION_ID.fullmatch(session_id):
            return 400, {"error": "bad session id"}
        task_id = body.get("id") if isinstance(body.get("id"), str) else ""
        task_id = task_id.strip()
        if not PROGRESS_ID.fullmatch(task_id):
            return 400, {"error": "a task id is required (letters, digits, . _ : -)"}
        with self._progress_lock:
            self._load_progress_locked()
            tasks = list(self._progress.get(session_id, []))
            at = next((index for index, task in enumerate(tasks) if task.get("id") == task_id), -1)
            previous = tasks[at] if at >= 0 else None
            label = body.get("label") if isinstance(body.get("label"), str) else ""
            label = label.strip()[:120] or str((previous or {}).get("label") or "")
            if not label:
                return 400, {"error": "a label is required"}
            state = body.get("state") if body.get("state") in ("done", "failed") else "active"
            percent = previous.get("percent") if previous else None
            if isinstance(body.get("percent"), (int, float)) and not isinstance(body.get("percent"), bool):
                percent = min(100, max(0, round(body["percent"])))
            eta = previous.get("etaSeconds") if previous else None
            if isinstance(body.get("etaSeconds"), (int, float)) and not isinstance(body.get("etaSeconds"), bool):
                eta = min(86400, max(0, round(body["etaSeconds"])))
            if at < 0 and len(tasks) >= MAX_PROGRESS_TASKS:
                return 409, {"error": "too many progress tasks in this session"}
            now = datetime.now(timezone.utc).isoformat()
            task: dict[str, Any] = {
                "id": task_id,
                "label": label,
                **({"percent": percent} if percent is not None else {}),
                **({"etaSeconds": eta} if eta is not None else {}),
                "state": state,
                "at": (previous or {}).get("at") or now,
                "updatedAt": now,
            }
            if at >= 0:
                tasks[at] = task
            else:
                tasks.append(task)
            self._progress[session_id] = tasks
            self._persist_progress_locked()
        self._emit("aviary/progress", {"sessionId": session_id, "task": task})
        return 200, {"ok": True, "task": task}

    def remove_progress(self, session_id: str, task_id: str) -> tuple[int, dict[str, Any]]:
        if not SESSION_ID.fullmatch(session_id) or not PROGRESS_ID.fullmatch(task_id):
            return 400, {"error": "bad session or task id"}
        with self._progress_lock:
            self._load_progress_locked()
            tasks = list(self._progress.get(session_id, []))
            at = next((index for index, task in enumerate(tasks) if task.get("id") == task_id), -1)
            if at < 0:
                return 404, {"error": "no such task"}
            tasks.pop(at)
            self._progress[session_id] = tasks
            self._persist_progress_locked()
        self._emit("aviary/progress", {"sessionId": session_id, "taskId": task_id, "removed": True})
        return 200, {"ok": True, "removed": True, "taskId": task_id}

    def _model_ref(self) -> dict[str, str] | None:
        """The model this agent is configured to use, in the canonical provider/model shape.

        Aerie records the task's model policy on each task, not the model that served a turn; the
        agent card's pinned model is the honest session-level answer. A missing policy means no claim.
        """
        card = getattr(getattr(self, "ctx", None), "card", None)
        policy = card.get("model_policy") if isinstance(card, dict) else None
        raw = policy.get("pinned_model") if isinstance(policy, dict) else None
        if not isinstance(raw, str) or "/" not in raw:
            return None
        provider, model = (part.strip() for part in raw.split("/", 1))
        return {"provider": provider, "model": model} if provider and model else None

    def _media_file(self, record: dict[str, Any]) -> str | None:
        path = record.get("path")
        if not isinstance(path, str):
            return None
        root = os.path.realpath(self._media_dir)
        real = os.path.realpath(path)
        return real if real == root or real.startswith(root + os.sep) else None

    def accept_media(self, session_id: str, body: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        if not SESSION_ID.fullmatch(session_id):
            return 400, {"error": "bad session id"}
        if not self._rows("SELECT 1 FROM sessions WHERE session_id = ? AND agent_id = ?", (session_id, self.agent_id)):
            return 404, {"error": "no such session"}
        source = body.get("path") if isinstance(body.get("path"), str) else ""
        if not source:
            return 400, {"error": "path is required"}
        root = self._workspace_root()
        if not root:
            return 500, {"error": "the agent's workspace is not on disk"}
        real = os.path.realpath(source if os.path.isabs(source) else os.path.join(root, source))
        if real != root and not real.startswith(root + os.sep):
            return 403, {"error": "path is outside the agent's workspace"}
        try:
            if not os.path.isfile(real):
                return 400, {"error": "not a regular file"}
            size = os.path.getsize(real)
            if size <= 0:
                return 400, {"error": "the file is empty"}
            if size > MAX_MEDIA_BYTES:
                return 413, {"error": "media is too large; 8 MiB"}
            name = os.path.basename(real)
            mime = str(body.get("mime") or mimetypes.guess_type(name)[0] or "application/octet-stream").lower()
            if not re.fullmatch(r"[a-z0-9.+-]+/[a-z0-9.+-]+", mime):
                return 400, {"error": "bad mime type"}
            kind = "image" if mime.startswith("image/") else "audio" if mime.startswith("audio/") else "video" if mime.startswith("video/") else "file"
            requested = body.get("placement") if body.get("placement") in ("chat", "panel") else "auto"
            auto_panel = kind == "file" and (mime.startswith("text/") or mime == "application/json")
            placement = requested if requested != "auto" else ("panel" if auto_panel else "chat")
            if placement == "panel" and kind == "file" and not (mime.startswith("text/") or mime == "application/json"):
                return 415, {"error": "this file cannot render in the panel; use placement chat"}
            title = _clean_title(body.get("title") or body.get("caption"), name)
            if placement == "chat":
                # Aerie owns the queue and binds it to the real next reply (ADR-0050). The plugin
                # never guesses a target and keeps no copy: the session item carries the pointer.
                try:
                    queued = self._mgmt("sessions.media", {
                        "session_id": session_id, "path": real, "mime": mime, "title": title,
                    })
                except Exception as exc:  # noqa: BLE001 — a refused write is an answer, not a crash
                    return 502, {"error": f"aerie could not queue the media: {exc}"}
                media_id = str((queued or {}).get("media_id") or "")
                if not media_id:
                    return 502, {"error": "aerie did not return a media id"}
                return 202, {"placed": "chat", "queued": True, "id": media_id,
                             "name": name, "mime": mime, "kind": kind}
            media_id = uuid.uuid4().hex
            os.makedirs(self._media_dir, exist_ok=True)
            target = os.path.join(self._media_dir, f"{media_id}-{name}")
            shutil.copyfile(real, target)
            if os.path.getsize(target) > MAX_MEDIA_BYTES:
                os.unlink(target)
                return 413, {"error": "media is too large; 8 MiB"}
        except OSError as exc:
            return 500, {"error": f"could not read the file: {exc}"}
        record = {
            "id": media_id,
            "at": datetime.now(timezone.utc).isoformat(),
            "name": name,
            "mime": mime,
            "kind": kind,
            "title": title,
            "path": target,
            "size": size,
            "state": "panel",
        }
        if placement == "panel":
            try:
                with open(target, "rb") as handle:
                    data = handle.read(MAX_ARTIFACT_BYTES + 1)
            except OSError:
                return 500, {"error": "could not read the file"}
            if len(data) > MAX_ARTIFACT_BYTES:
                return 413, {"error": "too large for the panel (256 KiB); use placement chat"}
            document = _panel_document(title, mime, kind, name, data)
            if len(document.encode("utf-8")) > MAX_ARTIFACT_BYTES:
                return 413, {"error": "too large for the panel (256 KiB); use placement chat"}
            open_mode = "auto" if body.get("open") == "auto" else "manual"
            artifact = {
                "id": media_id,
                "kind": "html",
                "title": title,
                "html": document,
                **({"open": "auto"} if open_mode == "auto" else {}),
                "sessionId": session_id,
            }
            link = {
                "id": f"media-{media_id}",
                "role": "assistant",
                "text": "",
                "at": record["at"],
                "attachments": [{
                    "id": media_id,
                    "kind": "file",
                    "url": f"/attachments/{quote(session_id, safe='')}/{media_id}",
                    "mime": mime,
                    "title": title,
                    "artifact": media_id,
                }],
            }
            with self._state_lock:
                self._load_state_locked()
                self._artifacts.setdefault(session_id, []).append(artifact)
                self._outbound.setdefault(session_id, []).append({**record, "type": "panel-link", "item": link})
                self._save_state_locked("artifacts")
                self._save_state_locked("outbound")
            return 201, {"placed": "panel", "artifact": artifact, "link": "queued", "open": open_mode, "name": name, "mime": mime, "kind": kind}

    def primary_session_id(self) -> str | None:
        rows = self._rows(
            "SELECT session_id FROM sessions WHERE agent_id = ? AND scope = 'conscious' "
            "ORDER BY created_at DESC LIMIT 1",
            (self.agent_id,),
        )
        return rows[0]["session_id"] if rows else None

    def schedules(self) -> list[dict[str, Any]]:
        """Recurring schedules this agent owns, with the next armed occurrence and last firing.

        Aerie's scheduler is one mechanism for every cron-like job: `schedules` holds the declared
        intent (kind, target, daily cron, enabled) and the timers derived from it carry the next due
        and last fired time. Reading both gives the window what the scheduler runs, never a guess.
        """
        rows = self._rows(
            "SELECT schedule_id, kind, target_id, cron, enabled FROM schedules "
            "WHERE agent_id = ? ORDER BY kind, target_id, schedule_id",
            (self.agent_id,),
        )
        zone = str(getattr(self.ctx.config, "timezone", "") or "")
        timers = self._rows(
            "SELECT kind, payload, due_at, fired_at, status FROM timers "
            "WHERE target_agent = ? AND status IN ('pending','fired')",
            (self.agent_id,),
        )
        next_due: dict[tuple[str, str], str] = {}
        last_fired: dict[tuple[str, str], str] = {}
        for timer in timers:
            payload = _payload(timer.get("payload")) or {}
            kind = str(payload.get("kind") or "").strip()
            if not kind:
                raw = str(timer.get("kind") or "")
                kind = raw[len("schedule:"):] if raw.startswith("schedule:") else raw
            target = str(payload.get("target_id") or "")
            key = (kind, target)
            due = _iso(timer.get("due_at"))
            if timer.get("status") == "pending" and due and (key not in next_due or due < next_due[key]):
                next_due[key] = due
            fired = _iso(timer.get("fired_at")) or due
            if timer.get("status") == "fired" and fired and (key not in last_fired or fired > last_fired[key]):
                last_fired[key] = fired
        dreaming = self._rows(
            "SELECT session_id FROM sessions WHERE agent_id = ? AND scope = 'workflow:dreaming' "
            "ORDER BY created_at DESC LIMIT 1",
            (self.agent_id,),
        )
        dreaming_session = str(dreaming[0].get("session_id") or "") if dreaming else ""
        # The agent's one conversation with its person; agent-level schedules surface there in the
        # window so "active but not armed" is visible where the conversation lives.
        conscious = self.primary_session_id()
        out: list[dict[str, Any]] = []
        for row in rows:
            kind = str(row.get("kind") or "")
            target = str(row.get("target_id") or "")
            key = (kind, target)
            item: dict[str, Any] = {
                "id": str(row.get("schedule_id") or ""),
                "title": _schedule_title(kind, target),
                "kind": kind,
                "enabled": bool(row.get("enabled")),
            }
            cadence = _schedule_cadence(str(row.get("cron") or ""), zone)
            if cadence:
                item["cadence"] = cadence
            if key in next_due:
                item["nextAt"] = next_due[key]
            if key in last_fired:
                item["lastAt"] = last_fired[key]
            if kind == "dreaming.daily" and dreaming_session:
                item["sessionId"] = dreaming_session
            elif conscious:
                item["sessionId"] = conscious
            if target:
                item["target"] = target
            if item["id"]:
                out.append(item)
        out.sort(key=lambda item: (item.get("nextAt") or "9999", item["title"], item["id"]))
        return out

    @staticmethod
    def _image_name(value: Any) -> str | None:
        """A bare image file name (no path), with an image extension; anything else is not an avatar."""
        if not isinstance(value, str) or not value or value != os.path.basename(value) or len(value) > 64:
            return None
        if not value[0].isalnum():
            return None
        if any(not (ch.isalnum() or ch in "._-") for ch in value):
            return None
        return value if value.rsplit(".", 1)[-1].lower() in IMAGE_TYPES else None

    def _appearance(self) -> tuple[dict[str, Any], str | None]:
        """(theme for the client, source image name) read from the agent's own file."""
        try:
            with open(THEME_FILE, encoding="utf-8") as handle:
                value = json.load(handle)
        except (OSError, ValueError):
            return {}, None
        if not isinstance(value, dict):
            return {}, None
        theme: dict[str, Any] = {}
        hue = value.get("hue")
        if isinstance(hue, int) and not isinstance(hue, bool) and 0 <= hue < 360:
            theme["hue"] = hue
        avatar_in = value.get("avatar")
        if isinstance(avatar_in, str):
            avatar_in = {"image": avatar_in}
        name = None
        if isinstance(avatar_in, dict):
            avatar: dict[str, Any] = {}
            avatar_hue = avatar_in.get("hue")
            if isinstance(avatar_hue, int) and not isinstance(avatar_hue, bool) and 0 <= avatar_hue < 360:
                avatar["hue"] = avatar_hue
            initials = avatar_in.get("initials")
            if isinstance(initials, str) and 1 <= len(initials) <= 3 and initials.isalpha():
                avatar["initials"] = initials.upper()
            candidate = self._image_name(avatar_in.get("image"))
            if candidate:
                try:
                    stamp = os.stat(os.path.join(os.path.dirname(THEME_FILE), candidate))
                except OSError:
                    stamp = None
                if stamp is not None and 0 < stamp.st_size <= MAX_AVATAR:
                    avatar["image"] = "/avatar"
                    avatar["version"] = f"{stamp.st_size}-{int(stamp.st_mtime)}"
                    name = candidate
            if avatar:
                theme["avatar"] = avatar
        return theme, name

    def theme(self) -> dict[str, Any]:
        """What the agent's file declares, ready for the client; {} when it declares nothing."""
        return self._appearance()[0]

    def voice(self) -> dict[str, Any]:
        """The agent's voice file, validated; only a safe voice id (and optional model) leaves."""
        try:
            with open(VOICE_FILE, encoding="utf-8") as handle:
                value = json.load(handle)
        except (OSError, ValueError):
            return {}
        if not isinstance(value, dict):
            return {}
        voice_raw = value.get("voiceId") if isinstance(value.get("voiceId"), str) else value.get("voice")
        model_raw = value.get("modelId") if isinstance(value.get("modelId"), str) else value.get("model")
        out: dict[str, Any] = {}
        if isinstance(voice_raw, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,80}", voice_raw.strip()):
            out["voiceId"] = voice_raw.strip()
        if isinstance(model_raw, str) and re.fullmatch(r"[A-Za-z0-9._-]{1,60}", model_raw.strip()):
            out["modelId"] = model_raw.strip()
        return out if out.get("voiceId") else {}

    def avatar(self) -> tuple[bytes, str] | None:
        """The portrait bytes and their type, or nothing — read from beside the theme file."""
        _, name = self._appearance()
        if not name:
            return None
        try:
            with open(os.path.join(os.path.dirname(THEME_FILE), name), "rb") as handle:
                data = handle.read(MAX_AVATAR + 1)
        except OSError:
            return None
        if not data or len(data) > MAX_AVATAR:
            return None
        return data, IMAGE_TYPES[name.rsplit(".", 1)[-1].lower()]

    # ---- Aviary communication adapter (docs/AVIARY-MESSAGES.md) ----
    def _a2a_state_path(self) -> str:
        return os.path.join(self._state_dir, f"aviary-a2a-{self.agent_id}.json")

    def _a2a_said(self) -> dict[str, str]:
        """Request ids of lines already said to a person, by the session each was said in."""
        said = getattr(self, "_a2a_said_ids", None)
        if said is None:
            said = {}
            self._a2a_said_ids = said
        return said

    def _a2a_state(self) -> dict[str, dict[str, Any]]:
        state = getattr(self, "_a2a_requests", None)
        if state is None:
            state = {}
            self._a2a_requests = state
        if not getattr(self, "_a2a_loaded", False):
            self._a2a_loaded = True
            try:
                with open(self._a2a_state_path(), encoding="utf-8") as handle:
                    value = json.load(handle)
                rows = value.get("requests") if isinstance(value, dict) else {}
                if isinstance(rows, dict):
                    for key, item in rows.items():
                        if isinstance(key, str) and isinstance(item, dict) and isinstance(item.get("sessionId"), str):
                            state[key] = item
            except (OSError, ValueError):
                pass
        return state

    def _a2a_save(self) -> None:
        state = self._a2a_state()
        try:
            os.makedirs(self._state_dir, exist_ok=True)
            rows = {
                key: value
                for key, value in state.items()
                if value.get("state") not in ("completed", "failed", "cancelled")
            }
            target = self._a2a_state_path()
            temporary = f"{target}.tmp"
            with open(temporary, "w", encoding="utf-8") as handle:
                json.dump({"requests": rows}, handle, separators=(",", ":"))
            os.replace(temporary, target)
        except OSError as exc:
            log.warning("aviary: could not persist a2a state: %s", exc)

    def _a2a_hub(self, method: str, path: str, body: dict[str, Any] | None = None) -> tuple[int, dict[str, Any]]:
        if not self.bridge or not self.token:
            return 501, {"error": "Aviary bridge is not configured for this plugin"}
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"authorization": f"Bearer {self.token}"}
        if data is not None:
            headers["content-type"] = "application/json"
        request = urllib.request.Request(f"{self.bridge}{path}", data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(request, timeout=20) as response:
                raw = response.read().decode("utf-8") or "{}"
                try:
                    parsed = json.loads(raw)
                except ValueError:
                    parsed = {"raw": raw[:500]}
                return response.status, parsed if isinstance(parsed, dict) else {"data": parsed}
        except urllib.error.HTTPError as exc:
            try:
                raw = exc.read().decode("utf-8") or "{}"
                parsed = json.loads(raw)
            except Exception:  # noqa: BLE001
                parsed = {"error": str(exc)}
            return exc.code, parsed if isinstance(parsed, dict) else {"error": str(parsed)}
        except Exception as exc:  # noqa: BLE001
            return 502, {"error": str(exc)}

    def _a2a_report(self, request_id: str, payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        status, body = self._a2a_hub(
            "POST", f"/api/a2a/runtime/requests/{quote(request_id, safe='')}/state", payload
        )
        if not (200 <= status < 300):
            log.warning("aviary: a2a state report failed for %s: %s", request_id, body.get("error", status))
        return status, body

    def _a2a_upload_bytes(self, name: str, mime: str, data: bytes) -> tuple[int | None, Any]:
        """Upload one file's bytes to the hub object store; returns (problem_status, ref)."""
        sha256 = hashlib.sha256(data).hexdigest()
        status, ticket = self._a2a_hub(
            "POST",
            "/api/a2a/runtime/uploads",
            {"name": name, "mime": mime, "size": len(data), "sha256": sha256},
        )
        if not (200 <= status < 300):
            return status, ticket.get("error") or "upload ticket failed"
        upload = ticket.get("upload") if isinstance(ticket.get("upload"), dict) else {}
        url = str(upload.get("url") or "")
        if not url:
            return 502, "upload ticket has no URL"
        if not re.match(r"^https?://", url, re.I):
            url = f"{self.bridge}{url}"
        headers = dict(upload.get("headers") or {})
        headers["content-type"] = mime
        request = urllib.request.Request(url, data=data, headers=headers, method=str(upload.get("method") or "PUT"))
        try:
            with urllib.request.urlopen(request, timeout=30):
                pass
        except Exception as exc:  # noqa: BLE001
            return 502, f"upload failed: {exc}"
        done_status, done = self._a2a_hub(
            "POST", f"/api/a2a/runtime/uploads/{quote(str(ticket.get('id') or ''), safe='')}/complete", {}
        )
        if not (200 <= done_status < 300):
            return done_status, done.get("error") or "upload completion failed"
        return None, {
            "objectId": done.get("objectId") or done.get("id"),
            "name": done.get("name") or name,
            "mime": done.get("mime") or mime,
            "size": done.get("size") or len(data),
            "sha256": done.get("sha256") or sha256,
        }

    def _a2a_upload_files(self, files: list[Any]) -> tuple[int | None, Any]:
        """Upload workspace files to the hub object store; returns (problem_status, refs|message)."""
        root = self._workspace_root()
        if not root:
            return 500, "the agent's workspace is not on disk"
        out: list[dict[str, Any]] = []
        total = 0
        for raw in files:
            if not isinstance(raw, dict):
                return 400, "each file must be an object"
            if isinstance(raw.get("objectId"), str) and raw["objectId"]:
                out.append(raw)
                continue
            source = raw.get("path") if isinstance(raw.get("path"), str) else raw.get("file")
            if not isinstance(source, str) or not source:
                return 400, "a file needs a path"
            candidate = source if os.path.isabs(source) else os.path.join(root, source)
            real = os.path.realpath(candidate)
            try:
                inside = os.path.commonpath([root, real]) == root
            except ValueError:
                inside = False
            if not inside:
                return 403, "path is outside the agent's workspace"
            try:
                info = os.stat(real)
            except OSError:
                return 404, f"no such file: {source} (looked for {real} inside the workspace {root})"
            if not stat.S_ISREG(info.st_mode) or info.st_size <= 0:
                return 400, "not a regular non-empty file"
            if info.st_size > MAX_FILE_BYTES:
                return 413, "file is too large; 8 MiB"
            total += info.st_size
            if total > MAX_FILE_BYTES:
                return 413, "files are too large; 8 MiB in total"
            name = _safe_file_name(raw.get("name"), os.path.basename(real) or "file")
            mime = _clean_mime(raw.get("mime"), name)
            try:
                with open(real, "rb") as handle:
                    data = handle.read(MAX_FILE_BYTES + 1)
            except OSError as exc:
                return 500, f"could not read {name}: {exc}"
            problem, stored = self._a2a_upload_bytes(name, mime, data)
            if problem is not None:
                return problem, stored
            out.append(stored)
        return None, out

    def _a2a_upload_artifacts(self, artifacts: list[Any]) -> tuple[int | None, Any]:
        """Upload workspace HTML artifacts as artifact refs: a byte snapshot plus its identity."""
        root = self._workspace_root()
        if not root:
            return 500, "the agent's workspace is not on disk"
        artifacts_root = os.path.join(root, "artifacts")
        out: list[dict[str, Any]] = []
        total = 0
        for raw in artifacts:
            if not isinstance(raw, dict):
                return 400, "each artifact must be an object"
            if isinstance(raw.get("objectId"), str) and raw["objectId"]:
                out.append({"type": "artifact", **raw})
                continue
            source = raw.get("path") if isinstance(raw.get("path"), str) else raw.get("file")
            if not isinstance(source, str) or not source:
                return 400, "an artifact needs a path"
            candidate = source if os.path.isabs(source) else os.path.join(root, source)
            real = os.path.realpath(candidate)
            try:
                inside = os.path.commonpath([root, real]) == root
            except ValueError:
                inside = False
            if not inside:
                return 403, "path is outside the agent's workspace"
            try:
                info = os.stat(real)
            except OSError:
                return 404, f"no such artifact: {source} (looked for {real} inside the workspace {root})"
            if not stat.S_ISREG(info.st_mode) or info.st_size <= 0:
                return 400, "not a regular non-empty file"
            if info.st_size > MAX_ARTIFACT_BYTES:
                return 413, "artifact is too large; 256 KiB"
            total += info.st_size
            if total > MAX_ARTIFACT_BYTES:
                return 413, "artifacts are too large; 256 KiB in total"
            file_name = os.path.basename(real)
            if not re.search(r"\.html?$", file_name, re.I):
                return 400, "an artifact must be an HTML file (.html)"
            name = _safe_file_name(raw.get("name"), file_name)
            try:
                with open(real, "rb") as handle:
                    data = handle.read(MAX_ARTIFACT_BYTES + 1)
            except OSError as exc:
                return 500, f"could not read {name}: {exc}"
            problem, stored = self._a2a_upload_bytes(name, "text/html", data)
            if problem is not None:
                return problem, stored
            inside_artifacts = real.startswith(artifacts_root + os.sep)
            relative = real[len(artifacts_root) + 1:].split(os.sep) if inside_artifacts else []
            artifact_id = (
                str(raw.get("artifactId") or "").strip()
                or (relative[1] if len(relative) == 2 else file_name)
            )
            session_id = (
                str(raw.get("sessionId") or "").strip()
                or (relative[0] if len(relative) == 2 else "")
            )
            title = (
                str(raw.get("title") or "").strip()
                or re.sub(r"[-_]+", " ", re.sub(r"\.html?$", "", file_name, flags=re.I)).strip()
                or "artifact"
            )
            out.append({
                "type": "artifact",
                **stored,
                "artifactId": artifact_id,
                **({"sessionId": session_id} if session_id else {}),
                "title": title,
            })
        return None, out

    def _a2a_download_parts(self, session_id: str, message: dict[str, Any]) -> str:
        parts = message.get("parts") if isinstance(message.get("parts"), list) else []
        downloads: list[dict[str, Any]] = []
        for part in parts:
            if not isinstance(part, dict) or part.get("type") not in ("file", "artifact"):
                continue
            url = part.get("url")
            name = str(part.get("name") or part.get("title") or part.get("objectId") or "attachment")
            mime = str(part.get("mime") or "application/octet-stream")
            if isinstance(url, str) and re.match(r"^https?://", url, re.I):
                downloads.append({"name": name, "mime": mime, "url": url})
            else:
                downloads.append({"name": name, "error": "attachment unavailable"})
        if not downloads:
            return ""
        real = [item for item in downloads if "url" in item]
        lines: list[str] = []
        for item in downloads:
            if "error" in item:
                lines.append(f"- {item['name']}: {item['error']}")
        if real:
            problem, prepared = self._prepare_upload_files(session_id, real)
            if problem is not None:
                lines.extend(f"- {item['name']}: could not attach" for item in real)
            else:
                for record in prepared:
                    lines.append(f"- {record['name']}: {record['path']}")
        return "Attached:\n" + "\n".join(lines) if lines else ""

    @staticmethod
    def _a2a_prompt(request: dict[str, Any], message: dict[str, Any]) -> str:
        parts = message.get("parts") if isinstance(message.get("parts"), list) else []
        rendered: list[str] = []
        for part in parts:
            if not isinstance(part, dict):
                continue
            if part.get("type") == "text":
                rendered.append(str(part.get("text") or ""))
            elif part.get("type") == "data":
                rendered.append("data: " + json.dumps(part.get("data")))
            elif part.get("type") == "file":
                rendered.append(
                    f"file: {part.get('name') or part.get('objectId')} "
                    f"({part.get('mime') or 'application/octet-stream'}, objectId {part.get('objectId')})"
                )
            elif part.get("type") == "artifact":
                rendered.append(
                    f"artifact: {part.get('title') or part.get('name') or part.get('objectId')} "
                    f"({part.get('mime') or 'text/html'}, objectId {part.get('objectId')})"
                )
        requester = request.get("requester") if isinstance(request.get("requester"), dict) else {}
        lines = [
            f"[Aviary request {request.get('id') or '?'}]",
            f"from: {requester.get('kind', 'agent')}:{requester.get('id', 'unknown')}",
            f"intent: {request.get('intent') or 'message'}",
        ]
        if isinstance(request.get("topics"), list) and request["topics"]:
            lines.append("topics: " + ", ".join(str(topic) for topic in request["topics"]))
        lines += [
            "",
            "\n\n".join(part for part in rendered if part),
            "",
            "---",
            "This is a request from another agent through Aviary. Reply in this turn or, when the work outlives the turn, record the final answer with the client:",
            f"  aviary reply {request.get('id') or '<request-id>'} --text \"<final answer>\"",
            f"Use  aviary progress {request.get('id') or '<request-id>'} --label \"<status>\"  for interim status. The client speaks as this agent; do not use --from. If you do not call reply, your last reply when the turn ends is reported as a turn-end completion.",
            "Discover who you can talk to and their interests with:  aviary agents",
        ]
        return "\n".join(lines)

    def _a2a_watch(self, request_id: str, session_id: str, baseline: int) -> None:
        deadline = time.time() + 24 * 3600
        while time.time() < deadline and not self._channel_stop.is_set():
            time.sleep(2.0)
            record = self._a2a_state().get(request_id)
            if not record or record.get("state") in ("completed", "failed", "cancelled"):
                return
            running = self._rows(
                "SELECT t.task_id FROM session_tasks st JOIN tasks t ON t.task_id = st.task_id "
                "WHERE st.session_id = ? AND t.status = 'running' LIMIT 1",
                (session_id,),
            )
            if running:
                continue
            rows = self._rows(
                "SELECT COUNT(*) AS n, (SELECT text FROM session_items WHERE session_id = ? "
                "AND kind IN ('reply','outbound message') AND text <> '' "
                "ORDER BY created_at DESC, rowid DESC LIMIT 1) AS last "
                "FROM session_items WHERE session_id = ? AND kind IN ('reply','outbound message') AND text <> ''",
                (session_id, session_id),
            )
            count = int(rows[0].get("n") or 0) if rows else 0
            if count <= baseline:
                continue
            record["state"] = "completed"
            record["at"] = datetime.now(timezone.utc).isoformat()
            self._a2a_save()
            text = str(rows[0].get("last") or "")
            self._a2a_report(
                request_id,
                {"state": "completed", "provenance": "turn_end", "result": {"text": text}},
            )
            return

    def _a2a_deliver(self, payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        request = payload.get("request")
        message = payload.get("message") if isinstance(payload.get("message"), dict) else {}
        if not isinstance(request, dict) or not isinstance(request.get("id"), str):
            return 400, {"error": "request with an id is required"}
        request_id = request["id"]
        requester = request.get("requester") if isinstance(request.get("requester"), dict) else {}
        sender_id = requester.get("id") if isinstance(requester.get("id"), str) else "unknown"
        state = self._a2a_state()
        if request_id in state:
            return 202, {"accepted": True, "duplicate": True, "requestId": request_id, "state": state[request_id].get("state")}
        primary = self.primary_session_id()
        if primary is None:
            return 409, {"error": "this agent has no conscious session to receive the request"}
        baseline_rows = self._rows(
            "SELECT COUNT(*) AS n FROM session_items WHERE session_id = ? "
            "AND kind IN ('reply','outbound message') AND text <> ''",
            (primary,),
        )
        baseline = int(baseline_rows[0].get("n") or 0) if baseline_rows else 0
        record = {
            "requestId": request_id,
            "sessionId": primary,
            "senderId": sender_id,
            "state": "delivered",
            "at": datetime.now(timezone.utc).isoformat(),
            "explicit": False,
        }
        state[request_id] = record
        attachments = self._a2a_download_parts(primary, message)
        prompt = "\n\n".join(part for part in (self._a2a_prompt(request, message), attachments) if part)
        status, body = self.send_message(primary, prompt, "turn", {})
        if status != 200:
            state.pop(request_id, None)
            self._a2a_save()
            return status, body
        self._a2a_save()
        threading.Thread(
            target=self._a2a_watch,
            args=(request_id, primary, baseline),
            name=f"aviary-a2a-{request_id[:12]}",
            daemon=True,
        ).start()
        return 202, {"accepted": True, "requestId": request_id, "state": "delivered"}

    def _a2a_to_person(self, payload: dict[str, Any]) -> tuple[int, dict[str, Any]]:
        """One line of this agent's, delivered by the hub for a person: said in the agent's one
        session, where the person reads it and answers in their next turn. Nothing stays open."""
        request = payload.get("request")
        message = payload.get("message") if isinstance(payload.get("message"), dict) else {}
        target = request.get("target") if isinstance(request, dict) else None
        if not isinstance(request, dict) or not isinstance(request.get("id"), str) or not isinstance(target, dict):
            return 400, {"error": "request with an id and a person as its target is required"}
        request_id = request["id"]
        said = self._a2a_said().get(request_id)
        if said is not None:
            return 202, {"accepted": True, "duplicate": True, "requestId": request_id, "sessionId": said}
        parts = message.get("parts") if isinstance(message.get("parts"), list) else []
        text = "\n".join(str(part.get("text") or "") for part in parts if isinstance(part, dict) and part.get("type") == "text").strip()
        if not text:
            return 400, {"error": "a message to a person needs text"}
        # This harness has one session to say it in; the hub will not offer a person an agent that has none.
        primary = self.primary_session_id()
        if primary is None:
            return 409, {"error": "this agent has no session to say it in"}
        status, body = self.remember_say(primary, text, hub=True)
        if status != 200:
            return status, body
        # The hub delivers at least once: request ids already said are kept for this process.
        self._a2a_said()[request_id] = primary
        return 202, {"accepted": True, "requestId": request_id, "sessionId": primary}

    def describe(self) -> dict[str, Any]:
        return {
            "contract": CONTRACT,
            "agent": self.agent_id,
            "runtime": {
                # derived from this instance's config, never from the host we happen to run on
                "id": f"aerie-{self.agent_id}",
                "kind": "aerie",
                "instance": self.agent_id,
                "host": "localhost",
                "endpoint": "channel" if self.bridge else (f"{self.host}:{self.port}" if self.port is not None else "none"),
            },
            "primarySessionId": self.primary_session_id(),
            "capabilities": ["sessions", "transcript", "approvals", "steering", "interrupt", "attachments", "files", "artifacts", "media", "progress", "stream", "theme", "tags", "schedules", "a2a"],
            # This harness writes text and reads inbound media/files; it does not accept an audio part,
            # so a window must not offer one.
            "accepts": {"text": True, "images": False, "files": True, "audio": False},
            "routes": {
                "describe": "GET /describe",
                "sessions": "GET /sessions",
                "session": "GET /sessions/<id>",
                "message": "POST /sessions/<id>/messages",
                "interrupt": "POST /sessions/<id>/interrupt",
                "approvals": "POST /approvals/<id>",
                "attachments": "GET /attachments/<session>/<id>",
                "media": "POST /sessions/<id>/media",
                "say": "POST /sessions/<id>/say",
                "close": "POST /sessions/<id>/close",
                "unclose": "POST /sessions/<id>/unclose",
                "closed": "GET /closed",
                "events": "GET /events",
                "progress": "GET|POST /sessions/<id>/progress",
                "progressRemove": "DELETE /sessions/<id>/progress/<task>",
                "theme": "GET /theme",
                "voice": "GET /voice",
                "avatar": "GET /avatar",
                "tags": "GET|PUT /tags",
                "schedules": "GET /schedules",
                "a2aRequests": "POST /a2a/requests",
                "a2aToPerson": "POST /a2a/to-person",
                "a2aSend": "POST /a2a/send",
                "a2aThreads": "GET /a2a/threads",
                "a2aAgents": "GET /a2a/agents",
                "a2aRequest": "GET /a2a/requests/<id>",
                "a2aReply": "POST /a2a/requests/<id>/reply",
                "a2aProgress": "POST /a2a/requests/<id>/progress",
                "a2aCancel": "POST /a2a/requests/<id>/cancel",
            },
            "a2a": {"contract": 1, "accepts": ["text", "data", "file", "artifact"], "completion": ["explicit", "turn_end"]},
            "service": {"managementSocket": self.socket_path, "owner": self.owner},
        }

    def _session_tasks(self, session_id: str) -> list[dict[str, Any]]:
        return self._rows(
            "SELECT t.*, st.mode FROM session_tasks st JOIN tasks t ON t.task_id = st.task_id "
            "WHERE st.session_id = ? ORDER BY t.updated_at DESC",
            (session_id,),
        )

    def _status_of(self, tasks: list[dict[str, Any]]) -> str:
        """A session's state is about *now*: a failed task from last week does not make it failed.

        Measured 2026-12-04: the conscious session carries 196 tasks, one of them failed in November,
        so "any failed task" painted the agent's main thread red for ever.
        """
        statuses = {task.get("status") for task in tasks}
        if "running" in statuses:
            return "running"
        if statuses & {"waiting", "needs_input"}:
            return "waiting"
        if "pending" in statuses:
            return "queued"
        return "idle"

    def _waiting_of(self, task: dict[str, Any]) -> dict[str, Any] | None:
        raw = task.get("waiting_on")
        if not raw:
            return None
        try:
            parsed = json.loads(raw) if isinstance(raw, str) else raw
        except (TypeError, ValueError):
            return {"label": str(raw)}
        if not isinstance(parsed, dict):
            return {"label": str(parsed)}
        label = parsed.get("label") or parsed.get("reason") or parsed.get("kind") or "waiting"
        result: dict[str, Any] = {"label": str(label)}
        if parsed.get("until"):
            result["until"] = str(parsed["until"])
        return result

    def _session_row(
        self,
        row: dict[str, Any],
        tasks: list[dict[str, Any]],
        as_of: str,
        labels: dict[str, str] | None = None,
    ) -> dict[str, Any]:
        scope = row.get("scope") or "session"
        primary = scope == "conscious"
        child = scope.startswith("child:")
        last = self._rows(
            "SELECT max(created_at) AS last FROM session_items WHERE session_id = ?", (row["session_id"],)
        )
        updated = (last[0]["last"] if last else None) or row.get("created_at")
        pending = self._pending_upload_info(row["session_id"])
        if pending and str(pending.get("at") or "") > _iso(updated):
            updated = pending.get("at")
        result = {
            "id": row["session_id"],
            "title": "the thread" if primary else _session_title(scope, (labels or {}).get(scope[6:])),
            "primary": primary,
            "acceptsTurns": primary,
            "origin": "session",
            # the nightly dream lane is a place (read-only); a child session is internal work inside
            # its parent user session, not a peer conversation — `other`, behind the window's system view
            **({"surface": "dreaming"} if scope == "workflow:dreaming" else {}),
            **({"surface": "other"} if child else {}),
            **({"lineage": {"parentId": row["parent_id"]}} if child and row.get("parent_id") else {}),
            "status": "running" if pending else self._status_of(tasks),
            "items": [],
            "artifacts": [],
            "approvals": [],
            "createdAt": _iso(row.get("created_at")),
            "updatedAt": _iso(updated),
            "asOf": as_of,
        }
        model = self._model_ref()
        if model:
            result["model"] = model
        result["progress"] = self.progress_for(row["session_id"])
        if self.is_closed(row["session_id"]):
            result["closed"] = True
        return result

    def _task_row(self, task: dict[str, Any], session_id: str, as_of: str) -> dict[str, Any]:
        row: dict[str, Any] = {
            "id": f"task-{task['task_id']}",
            "title": _first_line(task.get("objective") or "task"),
            "primary": False,
            "acceptsTurns": False,
            "origin": "task",
            "status": task.get("status"),
            "items": [],
            "artifacts": [],
            "approvals": [],
            "createdAt": _iso(task.get("created_at")),
            "updatedAt": _iso(task.get("updated_at") or task.get("created_at")),
            "asOf": as_of,
            "lineage": {"parentId": session_id},
        }
        model = self._model_ref()
        if model:
            row["model"] = model
        error = task.get("error")
        if error:
            row["lastError"] = {
                "message": _clamp(str(error)),
                "at": _iso(task.get("updated_at") or task.get("created_at")),
                "code": task.get("status"),
            }
        waiting = self._waiting_of(task)
        if waiting:
            row["waitingOn"] = waiting
        return row

    def _approvals(self, session_id: str, tasks: list[dict[str, Any]], as_of: str) -> list[dict[str, Any]]:
        task_ids = [task["task_id"] for task in tasks]
        if not task_ids:
            return []
        marks = ",".join("?" for _ in task_ids)
        rows = self._rows(
            "SELECT request_id, kind, prompt_summary, risk_note, options, deadline, requester_task_id "
            f"FROM requests WHERE requester_task_id IN ({marks}) AND status IN ('pending','delivered') "
            "ORDER BY created_at",
            tuple(task_ids),
        )
        out = []
        for row in rows:
            out.append(
                {
                    "id": row["request_id"],
                    "sessionId": session_id,
                    "title": _first_line(row.get("prompt_summary") or row.get("kind") or "request", 160),
                    "detail": self._request_detail(row),
                    "options": [option["id"] for option in self._options(row)],
                    **({"expiresAt": _iso(row["deadline"])} if row.get("deadline") else {}),
                }
            )
        return out

    @staticmethod
    def _options(row: dict[str, Any]) -> list[dict[str, str]]:
        try:
            raw = json.loads(row.get("options") or "[]")
        except (TypeError, ValueError):
            raw = []
        options: list[dict[str, str]] = []
        for item in raw if isinstance(raw, list) else []:
            if isinstance(item, dict) and item.get("id"):
                option = {"id": str(item["id"])}
                if item.get("label"):
                    option["label"] = str(item["label"])
                options.append(option)
            elif isinstance(item, str) and item:
                options.append({"id": item})
        # an approval with no options is still a decision: approve / deny is aerie's own default
        return options or [{"id": "approve", "label": "Approve"}, {"id": "deny", "label": "Deny"}]

    def _request_detail(self, row: dict[str, Any]) -> str:
        parts = [row.get("kind") or "request"]
        if row.get("risk_note"):
            parts.append(str(row["risk_note"]))
        labels = [option.get("label") for option in self._options(row) if option.get("label")]
        if labels:
            parts.append(" · ".join(labels))
        return " — ".join(parts)

    def list_sessions(self) -> list[dict[str, Any]]:
        from datetime import datetime, timezone

        as_of = datetime.now(timezone.utc).isoformat()
        # A child session is agent-to-agent work, and it is listable: the window shows it as one a2a
        # card, named by the task that spawned it (2026-12-11).
        labels = {
            str(task["task_id"]): str(task.get("objective") or "")
            for task in self._rows("SELECT task_id, objective FROM tasks WHERE agent_id = ?", (self.agent_id,))
        }
        rows = self._rows(
            "SELECT session_id, scope, created_at, parent_id FROM sessions "
            "WHERE agent_id = ? ORDER BY created_at",
            (self.agent_id,),
        )
        tag_map = self._session_tag_map()
        out: list[dict[str, Any]] = []
        for row in rows:
            tasks = self._session_tasks(row["session_id"])
            parent_id = row.get("parent_id")
            tags = tag_map.get(row["session_id"]) or (
                tag_map.get(parent_id) if isinstance(parent_id, str) else None
            )
            session_row = self._session_row(row, tasks, as_of, labels)
            if tags:
                session_row["tags"] = tags
            out.append(session_row)
            for task in tasks:
                task_row = self._task_row(task, row["session_id"], as_of)
                if tags:
                    task_row["tags"] = tags
                out.append(task_row)
        # the conscious session first: it is the one the agent thinks in
        out.sort(key=lambda session: (not session["primary"], session["createdAt"]))
        return out

    def _merge_overlays(self, session_id: str, items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        with self._state_lock:
            self._load_state_locked()
            says = [dict(item) for item in self._says.get(session_id, [])]
            records = [dict(record) for record in self._outbound.get(session_id, [])]
            by_id = {item.get("id"): item for item in items}
            for record in records:
                if record.get("type") == "panel-link":
                    link = record.get("item")
                    if isinstance(link, dict) and link.get("id") not in by_id:
                        items.append(dict(link))
                        by_id[link.get("id")] = items[-1]
            # Chat media is not an overlay: aerie binds it to the reply item's own `attachments`
            # (ADR-0050). Only panel links and mid-turn says remain plugin-owned.
        seen = {item.get("id") for item in items}
        for item in says:
            if item.get("id") not in seen:
                items.append(item)
                seen.add(item.get("id"))
        return sorted(items, key=lambda item: str(item.get("at") or ""))

    def read_session(
        self,
        session_id: str,
        artifacts_html: bool = True,
        before: str | None = None,
    ) -> dict[str, Any] | None:
        as_of = datetime.now(timezone.utc).isoformat()
        if session_id.startswith("task-"):
            task = self._read_task(session_id[5:], as_of)
            if task is not None:
                task["progress"] = self.progress_for(session_id)
                task["artifacts"] = self.artifacts_for(session_id, html=artifacts_html)
            return task
        rows = self._rows(
            "SELECT session_id, scope, created_at, parent_id FROM sessions "
            "WHERE session_id = ? AND agent_id = ?",
            (session_id, self.agent_id),
        )
        if not rows:
            return None
        scope = str(rows[0].get("scope") or "")
        labels: dict[str, str] = {}
        if scope.startswith("child:"):
            task_id = scope[6:]
            found = self._rows("SELECT objective FROM tasks WHERE task_id = ?", (task_id,))
            if found and found[0].get("objective"):
                labels[task_id] = str(found[0]["objective"])
        tasks = self._session_tasks(session_id)
        session = self._session_row(rows[0], tasks, as_of, labels)
        parent_id = rows[0].get("parent_id")
        tag_map = self._session_tag_map()
        tags = tag_map.get(session_id) or (tag_map.get(parent_id) if isinstance(parent_id, str) else None)
        if tags:
            session["tags"] = tags
        all_items = self._merge_overlays(session_id, self._items(session_id))
        page, has_more, cursor = page_items(all_items, before)
        session["items"] = page
        session["hasMore"] = has_more
        if cursor:
            session["cursor"] = cursor
        session["approvals"] = self._approvals(session_id, tasks, as_of)
        session["progress"] = self.progress_for(session_id)
        session["artifacts"] = self.artifacts_for(session_id, html=artifacts_html)
        session["closed"] = self.is_closed(session_id)
        return session

    def _read_task(self, task_id: str, as_of: str) -> dict[str, Any] | None:
        rows = self._rows(
            "SELECT t.*, st.session_id FROM tasks t LEFT JOIN session_tasks st USING(task_id) "
            "WHERE t.task_id = ? AND t.agent_id = ?",
            (task_id, self.agent_id),
        )
        if not rows:
            return None
        task = rows[0]
        session = self._task_row(task, task.get("session_id") or "", as_of)
        tags = self._session_tag_map().get(str(task.get("session_id") or ""))
        if tags:
            session["tags"] = tags
        session["items"] = [
            {
                "id": f"objective-{task_id}",
                "role": "assistant",
                "text": _clamp(task.get("objective") or ""),
                "at": _iso(task.get("created_at")),
            }
        ]
        if task.get("result_ref"):
            session["items"].append(
                {
                    "id": f"result-{task_id}",
                    "role": "assistant",
                    "text": f"result: {task['result_ref']}",
                    "at": _iso(task.get("updated_at") or task.get("created_at")),
                }
            )
        # The error is a failed turn, not an assistant message: the window renders it from `lastError`
        # at the transcript tail, so it cannot be mistaken for the agent's reply.
        if task.get("session_id"):
            session["approvals"] = self._approvals(task["session_id"], [task], as_of)
        return session

    def _items(self, session_id: str) -> list[dict[str, Any]]:
        # The event is joined because that is where aerie records incoming media's blob reference;
        # outgoing chat media is already attached to the item by aerie (ADR-0050).
        rows = self._rows(
            "SELECT i.kind, i.text, i.created_at, i.event_id, i.attachments, e.payload, e.source, e.owner "
            "FROM session_items i LEFT JOIN events e ON e.event_id = i.event_id "
            "WHERE i.session_id = ? ORDER BY i.created_at ASC, i.rowid ASC",
            (session_id,),
        )
        uploads = self._uploads_for(session_id)
        items: list[dict[str, Any]] = []
        for index, row in enumerate(rows):
            kind = row.get("kind") or ""
            if kind in SKIP_KINDS:
                continue
            text = row.get("text") or ""
            event_id = str(row.get("event_id") or "")
            payload = _payload(row.get("payload"))
            inbound = _attachment_of(session_id, event_id, payload)
            attachments = ([inbound] if inbound is not None else []) + _stored_attachments(
                session_id, row.get("attachments"),
            )
            for record in uploads.get(event_id, []):
                name = str(record.get("name") or "file")
                mime = str(record.get("mime") or "application/octet-stream")
                attachments.append({
                    "id": str(record.get("id")),
                    "kind": "image" if mime.startswith("image/") else "file",
                    "url": f"/attachments/{quote(session_id, safe='')}/{quote(str(record.get('id')), safe='')}",
                    "mime": mime,
                    "title": name,
                    "alt": name,
                })
            # A voice note from Feishu has no caption: the media is the row, and hiding it would hide the
            # message. The transcript row that follows is separate and still says what was said.
            if not text.strip() and not attachments:
                continue
            item: dict[str, Any] = {
                "id": f"{session_id}-{index}",
                "role": ROLE_OF_KIND.get(kind, "assistant"),
                "text": _clamp(text),
                "at": _iso(row.get("created_at")),
            }
            served = _served_by(payload)
            if served is not None:
                item["servedBy"] = served
            if item["role"] == "user":
                sender = _sender_of(row.get("source"), row.get("owner"))
                if sender is not None:
                    item["sender"] = sender
            if attachments:
                item["attachments"] = attachments
            items.append(item)
        return items

    def attachment(self, session_id: str, event_id: str) -> tuple[bytes, str, str] | None:
        """One attachment's bytes: an outbound panel file, chat media aerie queued, or an inbound blob."""
        with self._state_lock:
            self._load_state_locked()
            record = next(
                (item for item in self._outbound.get(session_id, [])
                 if item.get("id") == event_id and item.get("path")),
                None,
            )
            record = dict(record) if record else None
        if record is not None:
            path = self._media_file(record)
            if not path:
                return None
            try:
                with open(path, "rb") as handle:
                    data = handle.read(MAX_MEDIA_BYTES + 1)
            except OSError:
                return None
            if not data or len(data) > MAX_MEDIA_BYTES:
                return None
            name = os.path.basename(str(record.get("name") or "media")).replace('"', "").replace("\\", "") or "media"
            return data, str(record.get("mime") or "application/octet-stream"), name[:120]
        uploaded = self._upload_file(session_id, event_id)
        if uploaded is not None:
            return uploaded
        rows = self._rows(
            "SELECT blob_ref, mime, name, size FROM session_media "
            "WHERE session_id = ? AND media_id = ? LIMIT 1",
            (session_id, event_id),
        )
        if rows and isinstance(rows[0].get("blob_ref"), str):
            row = rows[0]
            return self._checked_blob(
                row.get("blob_ref"), row.get("mime"), row.get("name"), row.get("size"),
            )
        rows = self._rows(
            "SELECT e.payload FROM session_items i JOIN events e USING(event_id) "
            "WHERE i.session_id = ? AND i.event_id = ? LIMIT 1",
            (session_id, event_id),
        )
        if not rows:
            return None
        payload = _payload(rows[0].get("payload"))
        attachment = payload.get("attachment") if isinstance(payload, dict) else None
        if not isinstance(attachment, dict):
            return None
        return self._checked_blob(
            attachment.get("blob_ref"), attachment.get("mime"),
            attachment.get("name") or attachment.get("filename") or "attachment",
            attachment.get("size"),
        )

    def _checked_blob(
        self, ref: Any, mime: Any, name: Any, size: Any,
    ) -> tuple[bytes, str, str] | None:
        """A blob from aerie's store after its digest and recorded size check."""
        if not isinstance(ref, str) or not BLOB_REF.fullmatch(ref):
            return None
        try:
            data = self._blobs.get_bytes(ref)
        except Exception:  # noqa: BLE001 — a missing blob is not an answer
            return None
        if len(data) > MAX_ATTACHMENT:
            return None
        if isinstance(size, int) and size >= 0 and len(data) != size:
            return None
        if hashlib.sha256(data).hexdigest() != ref[7:]:
            return None
        mime_type = str(mime or "application/octet-stream").lower()
        label = os.path.basename(str(name or "attachment")).replace('"', "").replace("\\", "") or "attachment"
        return data, mime_type, label[:120]

    # ---- writes (through the supervisor, never the database) ------------
    def _mgmt(self, command: str, args: dict[str, Any]) -> Any:
        return MgmtClient(self.socket_path, timeout=self._mgmt_timeout).call(command, args)

    def send_message(
        self, session_id: str, text: str, mode: str, payload: dict[str, Any] | None = None,
    ) -> tuple[int, dict[str, Any]]:
        if session_id.startswith("task-"):
            return 409, {"error": "a task row does not accept turns"}
        primary = self.primary_session_id()
        if primary is None or session_id != primary:
            # aerie routes a human message into the conscious session; anything else is the agent's own
            return 409, {"error": "only the conscious session accepts turns from the window"}
        # A chat.message.received event from source "aviary" joins the running foreground turn when
        # its scope matches; that is how aerie records steers (ADR-0035).
        running = bool(self._rows(
            "SELECT t.task_id FROM session_tasks st JOIN tasks t ON t.task_id = st.task_id "
            "JOIN session_task_scopes sc ON sc.task_id = t.task_id "
            "WHERE st.session_id = ? AND st.mode = 'foreground' AND t.status = 'running' "
            "AND sc.scope = 'source:aviary' LIMIT 1",
            (session_id,),
        ))
        if mode == "steer" and not running:
            return 409, {"error": "no turn is running to steer"}
        body = payload if isinstance(payload, dict) else {}
        raw_files = body.get("files")
        inline: list[dict[str, Any]] = []
        remote: list[dict[str, Any]] = []
        has_files = raw_files is not None
        if has_files:
            problem, parsed = self._read_upload_files(raw_files)
            if problem is not None:
                return int(problem), {"error": parsed}  # type: ignore[arg-type]
            assert isinstance(parsed, dict)
            inline = parsed["inline"]
            remote = parsed["remote"]
        if not text.strip() and not inline and not remote:
            return 400, {"error": "text is required"}
        if remote:
            # Acknowledge now and fetch the signed URLs in the background: a slow agent-host link
            # must not make the sender's already-accepted message look refused.
            self._pending_upload_mark(session_id, 1)
            try:
                threading.Thread(
                    target=self._deliver_upload_message,
                    args=(session_id, text, inline, remote),
                    name="aviary-upload",
                    daemon=True,
                ).start()
            except Exception:
                self._pending_upload_mark(session_id, -1)
                raise
            return 202, {
                "accepted": True,
                "mode": "steer" if running else "turn",
                "pendingFiles": len(remote),
            }
        records: list[dict[str, Any]] = []
        if has_files:
            problem, stored = self._store_upload_files(session_id, inline)
            if problem is not None:
                return int(problem), {"error": stored}  # type: ignore[arg-type]
            records = stored if isinstance(stored, list) else []
        pointer = ""
        if records:
            pointer = "Attached:\n" + "\n".join(f"- {record['name']}: {record['path']}" for record in records)
        content = "\n\n".join(part for part in (text.strip(), pointer) if part)
        try:
            result = self._mgmt("chat.send", {"agent_id": self.agent_id, "text": content, "source": "aviary"})
        except Exception as exc:  # noqa: BLE001 — a refused write is an answer, not a crash
            for record in records:
                try:
                    os.unlink(record["path"])
                except OSError:
                    pass
            return 502, {"error": str(exc)}
        event_id = (result or {}).get("event_id")
        if records and isinstance(event_id, str) and event_id:
            self._remember_uploads(session_id, event_id, records)
        return 200, {"accepted": True, "mode": "steer" if running else "turn", "eventId": event_id}

    def interrupt(self, session_id: str) -> tuple[int, dict[str, Any]]:
        if session_id.startswith("task-"):
            task_id = session_id[5:]
        else:
            running = [t for t in self._session_tasks(session_id) if t.get("status") == "running"]
            if not running:
                return 409, {"error": "no turn is running in this session"}
            task_id = running[0]["task_id"]
        try:
            self._mgmt("tasks.cancel", {"task_id": task_id, "reason": "stopped from Aviary"})
        except Exception as exc:  # noqa: BLE001
            return 502, {"error": str(exc)}
        return 202, {"ok": True, "taskId": task_id}

    def decide(self, request_id: str, verdict: str) -> tuple[int, dict[str, Any]]:
        rows = self._rows(
            "SELECT request_id, options, status FROM requests WHERE request_id = ?", (request_id,)
        )
        if not rows:
            return 404, {"error": "no such approval"}
        request = rows[0]
        if request.get("status") not in ("pending", "delivered"):
            return 409, {"error": f"approval is {request.get('status')}"}
        options = self._options(request)
        choice = None
        for option in options:
            if verdict == option["id"] or verdict.lower() == (option.get("label") or "").lower():
                choice = option["id"]
                break
        if choice is None:
            return 400, {"error": f"not an option of this approval: {verdict!r}"}
        try:
            self._mgmt(
                "requests.answer",
                {"request_id": request_id, "option_id": choice, "channel": "aviary", "by": self.owner},
            )
        except Exception as exc:  # noqa: BLE001
            return 502, {"error": str(exc)}
        return 200, {"ok": True, "optionId": choice}


def _make_handler(plugin: AviaryPlugin) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, fmt: str, *args: Any) -> None:  # quiet: the journal is not an access log
            log.debug("aviary: %s", fmt % args)

        # ---- plumbing ----
        def _write(self, status: int, headers: dict[str, str], body: bytes) -> None:
            self.send_response(status)
            for key, value in headers.items():
                self.send_header(key, value)
            if not any(key.lower() == "content-length" for key in headers):
                self.send_header("content-length", str(len(body)))
            self.end_headers()
            if body:
                self.wfile.write(body)

        def _body(self) -> dict[str, Any]:
            length = int(self.headers.get("content-length") or 0)
            if length <= 0:
                return {}
            if length > BODY_LIMIT:
                raise ValueError("body too large")
            raw = self.rfile.read(length)
            data = json.loads(raw.decode("utf-8") or "{}")
            return data if isinstance(data, dict) else {}

        def _door_allows(self, path: str) -> bool:
            if not getattr(plugin, "_adapter_only_door", False):
                return True
            # Adapter routes plus the identity/liveness probes a watchdog may ask of the discovery URL.
            return path.startswith("/a2a/") or path in ("/health", "/describe")

        def _dispatch(self, method: str, path: str, body: dict[str, Any] | None = None) -> None:
            if not self._door_allows(path):
                self._write(
                    404,
                    {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"},
                    b'{"error":"no such endpoint"}',
                )
                return
            status, headers, payload = plugin.dispatch(method, path, self.headers, body)
            self._write(status, headers, b"" if self.command == "HEAD" else payload)

        def do_GET(self) -> None:  # noqa: N802 — BaseHTTPRequestHandler's spelling
            try:
                path = urlparse(self.path).path.rstrip("/") or "/"
                if not self._door_allows(path):
                    self._write(
                        404,
                        {"content-type": "application/json; charset=utf-8", "cache-control": "no-store"},
                        b'{"error":"no such endpoint"}',
                    )
                    return
                if path == "/events":
                    self.send_response(200)
                    self.send_header("content-type", "text/event-stream")
                    self.send_header("cache-control", "no-store")
                    self.send_header("connection", "keep-alive")
                    self.end_headers()
                    listener = plugin.subscribe()
                    try:
                        self.wfile.write(b": connected\n\n")
                        self.wfile.flush()
                        while True:
                            try:
                                event, data = listener.get(timeout=15)
                            except queue.Empty:
                                self.wfile.write(b": beat\n\n")
                                self.wfile.flush()
                                continue
                            self.wfile.write(f"event: {event}\ndata: {data}\n\n".encode())
                            self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError, OSError):
                        pass
                    finally:
                        plugin.unsubscribe(listener)
                    return
                self._dispatch("GET", path)
            except Exception as exc:  # noqa: BLE001 — a broken client must not stop the agent
                log.warning("aviary: GET %s failed: %s", self.path, exc)
                self._write(
                    500,
                    {"content-type": "application/json; charset=utf-8"},
                    json.dumps({"error": str(exc)}).encode("utf-8"),
                )

        def do_POST(self) -> None:  # noqa: N802
            try:
                path = urlparse(self.path).path.rstrip("/")
                self._dispatch("POST", path, self._body())
            except Exception as exc:  # noqa: BLE001
                log.warning("aviary: POST %s failed: %s", self.path, exc)
                self._write(
                    500,
                    {"content-type": "application/json; charset=utf-8"},
                    json.dumps({"error": str(exc)}).encode("utf-8"),
                )

        def do_DELETE(self) -> None:  # noqa: N802
            try:
                path = urlparse(self.path).path.rstrip("/")
                self._dispatch("DELETE", path)
            except Exception as exc:  # noqa: BLE001
                log.warning("aviary: DELETE %s failed: %s", self.path, exc)
                self._write(
                    500,
                    {"content-type": "application/json; charset=utf-8"},
                    json.dumps({"error": str(exc)}).encode("utf-8"),
                )

    return Handler
