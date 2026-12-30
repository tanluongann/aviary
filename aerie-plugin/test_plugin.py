"""The aerie plugin's media mapping, without an aerie install.

The plugin runs inside aerie and imports its database and blob-store modules; those are replaced with
tiny fakes here so the projection, the integrity check and the range parser can be tested on their own.
Run from the repo root:  python3 -m unittest discover -s aerie-plugin -p 'test_*.py'
"""

from __future__ import annotations

import base64
import hashlib
import importlib.util
import json
import queue
import sys
import tempfile
import threading
import types
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

# --- the harness modules the plugin imports, stubbed before the module is loaded ---------------------
aerie = types.ModuleType("aerie")
db = types.ModuleType("aerie.db")
db.Database = object
mgmt = types.ModuleType("aerie.mgmt.client")
mgmt.MgmtClient = object
store = types.ModuleType("aerie.store")
blobs = types.ModuleType("aerie.store.blobs")
blobs.BlobStore = object
aerie.db = db
aerie.store = store
store.blobs = blobs
sys.modules.update(
    {
        "aerie": aerie,
        "aerie.db": db,
        "aerie.mgmt.client": mgmt,
        "aerie.store": store,
        "aerie.store.blobs": blobs,
    }
)

PLUGIN_PATH = Path(__file__).with_name("plugin.py")
spec = importlib.util.spec_from_file_location("aviary_aerie_plugin_test", PLUGIN_PATH)
plugin_module = importlib.util.module_from_spec(spec)
assert spec.loader is not None
spec.loader.exec_module(plugin_module)

AviaryPlugin = plugin_module.AviaryPlugin
_attachment_of = plugin_module._attachment_of
_parse_range = plugin_module._parse_range


class FakeDB:
    def __init__(self, rows):
        self.rows = rows

    def query(self, _sql, _params=()):
        return self.rows


class FakeBlobs:
    def __init__(self, by_ref):
        self.by_ref = by_ref

    def get_bytes(self, ref):
        return self.by_ref[ref]


def plugin_with(rows, blobs=None):
    instance = object.__new__(AviaryPlugin)
    instance.agent_id = "coral"
    instance.owner = "owner"
    instance.host = "127.0.0.1"
    instance.port = 9218
    instance.bridge = ""
    instance.token = ""
    instance.runtime = "aerie-coral"
    instance.db_path = ":memory:"
    instance.socket_path = "/tmp/aviary-test.sock"
    instance._mgmt_timeout = 8.0
    instance._channel_lock = threading.Lock()
    instance._channel_stop = threading.Event()
    instance._channel_out = queue.Queue()
    instance._channel_ws = None
    instance._db = FakeDB(rows)
    instance._blobs = FakeBlobs(blobs or {})
    instance._progress_lock = threading.Lock()
    instance._progress = {}
    instance._progress_loaded = True
    state = Path(tempfile.mkdtemp())
    instance._progress_file = str(state / "progress.json")
    instance._state_dir = str(state)
    instance._media_dir = str(state / "media")
    instance._tags_path = str(state / "aviary-tags-coral.json")
    instance._state_lock = threading.RLock()
    instance._state_loaded = True
    instance._says = {}
    instance._closed = set()
    instance._outbound = {}
    instance._artifacts = {}
    instance._event_lock = threading.Lock()
    instance._event_listeners = set()
    workspace = Path(tempfile.mkdtemp())
    instance.ctx = types.SimpleNamespace(
        card={"model_policy": {"pinned_model": "deepseek/deepseek-flash"}},
        config=types.SimpleNamespace(
            agent_workspace_dir=lambda _agent: workspace,
            timezone="Asia/Shanghai",
        ),
    )
    return instance


def media_event(event_id, mime, blob_ref, size, **extra):
    attachment = {"mime": mime, "blob_ref": blob_ref, "size": size, **extra}
    return {"kind": "message", "text": "", "created_at": "2026-12-07T10:00:00Z", "event_id": event_id, "payload": json.dumps({"attachment": attachment})}


class AttachmentProjection(unittest.TestCase):
    def test_maps_media_and_keeps_the_pointer(self):
        ref = "sha256:" + "a" * 64
        attachment = _attachment_of("s1", "e1", {"attachment": {"mime": "audio/ogg", "blob_ref": ref, "size": 4, "name": "note.ogg", "duration_ms": 9000}})
        self.assertEqual(attachment["kind"], "audio")
        self.assertEqual(attachment["url"], "/attachments/s1/e1")
        self.assertEqual(attachment["title"], "note.ogg")
        self.assertEqual(attachment["durationMs"], 9000)

    def test_knows_images_video_and_files(self):
        ref = "sha256:" + "b" * 64
        for mime, kind in (("image/png", "image"), ("video/mp4", "video"), ("application/pdf", "file")):
            row = _attachment_of("s1", "e1", {"attachment": {"mime": mime, "blob_ref": ref, "size": 1}})
            self.assertEqual(row["kind"], kind)

    def test_refuses_a_missing_or_malformed_reference(self):
        self.assertIsNone(_attachment_of("s1", "e1", {"attachment": {"mime": "audio/ogg"}}))
        self.assertIsNone(_attachment_of("s1", "e1", {"attachment": {"mime": "audio/ogg", "blob_ref": "sha256:short"}}))
        self.assertIsNone(_attachment_of("s1", "e1", {}))

    def test_a_media_only_row_is_a_row(self):
        row = media_event("e1", "audio/ogg", "sha256:" + "c" * 64, 2)
        items = plugin_with([row])._items("s1")
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]["role"], "user")
        self.assertEqual(items[0]["text"], "")
        self.assertEqual(items[0]["attachments"][0]["kind"], "audio")

    def test_an_empty_row_without_media_is_still_dropped(self):
        row = {**media_event("e1", "audio/ogg", "sha256:" + "d" * 64, 2), "kind": "background status"}
        self.assertEqual(plugin_with([row])._items("s1"), [])


class AttachmentBytes(unittest.TestCase):
    def test_serves_the_blob_after_the_integrity_check(self):
        data = b"OggS-voice"
        ref = "sha256:" + hashlib.sha256(data).hexdigest()
        row = media_event("e1", "audio/ogg", ref, len(data), name="note.ogg")
        served = plugin_with([row], {ref: data}).attachment("s1", "e1")
        self.assertEqual(served, (data, "audio/ogg", "note.ogg"))

    def test_a_tampered_blob_is_not_served(self):
        data = b"OggS-voice"
        ref = "sha256:" + hashlib.sha256(data).hexdigest()
        row = media_event("e1", "audio/ogg", ref, len(data))
        self.assertIsNone(plugin_with([row], {ref: b"tampered"}).attachment("s1", "e1"))

    def test_a_missing_blob_is_not_served(self):
        ref = "sha256:" + "e" * 64
        row = media_event("e1", "audio/ogg", ref, 4)
        self.assertIsNone(plugin_with([row], {}).attachment("s1", "e1"))


class ServedModel(unittest.TestCase):
    def test_a_reply_item_carries_the_served_model(self):
        row = {
            "kind": "reply", "text": "hi", "created_at": "2026-12-09T10:00:00Z",
            "event_id": "e1", "attachments": None,
            "payload": json.dumps({"model": "deepseek/deepseek-flash", "turn": 1}),
        }
        items = plugin_with([row])._items("s1")
        self.assertEqual(items[0]["servedBy"], {"provider": "deepseek", "model": "deepseek-flash"})

    def test_user_items_carry_a_sender_from_the_event_source(self):
        base = {
            "kind": "message", "text": "hello", "created_at": "2026-12-09T10:00:00Z",
            "event_id": "e1", "attachments": None, "payload": None,
        }
        cli = dict(base, source="cli", owner="avery")
        self.assertEqual(
            plugin_with([cli])._items("s1")[0]["sender"],
            {"kind": "human", "id": "cli:avery", "name": "avery · via CLI"},
        )
        aviary = dict(base, source="aviary", owner="avery")
        self.assertEqual(
            plugin_with([aviary])._items("s1")[0]["sender"],
            {"kind": "human", "id": "avery", "name": "avery"},
        )
        self.assertNotIn("sender", plugin_with([base])._items("s1")[0])

    def test_a_message_item_has_no_served_model(self):
        row = {
            "kind": "message", "text": "hello", "created_at": "2026-12-09T10:00:00Z",
            "event_id": "e1", "attachments": None,
            "payload": json.dumps({"text": "hello"}),
        }
        self.assertNotIn("servedBy", plugin_with([row])._items("s1")[0])


class Ranges(unittest.TestCase):
    def test_reads_an_open_ended_range(self):
        self.assertEqual(_parse_range("bytes=2-", 8), (2, 7))
        self.assertEqual(_parse_range("bytes=2-5", 8), (2, 5))
        self.assertEqual(_parse_range("bytes=-3", 8), (5, 7))
        self.assertEqual(_parse_range(None, 8), None)
        self.assertEqual(_parse_range("bytes=9-", 8), None)


class Model(unittest.TestCase):
    def test_reads_the_agent_card_as_provider_and_model(self):
        self.assertEqual(plugin_with([])._model_ref(), {"provider": "deepseek", "model": "deepseek-flash"})

    def test_an_agent_without_a_pinned_model_claims_nothing(self):
        plugin = plugin_with([])
        plugin.ctx.card = {}
        self.assertIsNone(plugin._model_ref())


class SayAndClose(unittest.TestCase):
    def test_a_say_line_is_display_only_and_kept_in_the_sidecar(self):
        plugin = plugin_with([{"session_id": "s1", "status": "running"}])
        status, body = plugin.remember_say("s1", "on it — checking now")
        self.assertEqual(status, 200)
        self.assertTrue(body["item"]["id"].startswith("say-"))
        self.assertEqual([item["text"] for item in plugin.says_for("s1")], ["on it — checking now"])

    def test_a_hub_delivered_line_to_a_person_needs_no_running_turn_and_asks_for_a_push(self):
        plugin = plugin_with([{"session_id": "s1", "status": "done"}])
        listener = plugin.subscribe()
        payload = {
            "request": {
                "id": "req_say_1",
                "requester": {"kind": "agent", "id": "coral"},
                "target": {"kind": "human", "id": "avery"},
            },
            "message": {"parts": [{"type": "text", "text": "The build is green."}]},
        }
        status, body = plugin._a2a_to_person(payload)
        self.assertEqual((status, body), (202, {"accepted": True, "requestId": "req_say_1", "sessionId": "s1"}))
        self.assertEqual([item["text"] for item in plugin.says_for("s1")], ["The build is green."])
        event, data = listener.get_nowait()
        self.assertEqual(event, "aviary/say")
        self.assertIs(json.loads(data)["notify"], True)
        # The hub delivers at least once: a repeated request id is not a second line.
        status, body = plugin._a2a_to_person(payload)
        self.assertTrue(body["duplicate"])
        self.assertEqual(len(plugin.says_for("s1")), 1)

    def test_a_line_to_a_person_is_text_with_a_person_named(self):
        plugin = plugin_with([{"session_id": "s1", "status": "done"}])
        request = {"id": "req_say_2", "requester": {"kind": "agent", "id": "coral"}, "target": {"kind": "human", "id": "avery"}}
        self.assertEqual(plugin._a2a_to_person({"request": request, "message": {"parts": []}})[0], 400)
        self.assertEqual(plugin._a2a_to_person({"request": {"id": "req_say_3"}, "message": {"parts": []}})[0], 400)
        self.assertEqual(plugin.says_for("s1"), [])

    def test_say_requires_a_running_turn(self):
        plugin = plugin_with([{"session_id": "s1", "status": "done"}])
        status, body = plugin.remember_say("s1", "hello")
        self.assertEqual(status, 409)
        self.assertIn("running", body["error"])

    def test_close_refuses_a_running_turn_and_toggles_visibility(self):
        running = plugin_with([{"session_id": "s1", "status": "running"}])
        self.assertEqual(running.set_closed("s1", True)[0], 409)

        done = plugin_with([{"session_id": "s1", "status": "done"}])
        self.assertEqual(done.set_closed("s1", True)[0], 200)
        self.assertEqual(done.closed_ids(), ["s1"])
        self.assertTrue(done.is_closed("s1"))
        self.assertEqual(done.set_closed("s1", False)[0], 200)
        self.assertFalse(done.is_closed("s1"))


class Media(unittest.TestCase):
    def test_chat_media_is_queued_in_aerie_not_copied(self):
        plugin = plugin_with([{"session_id": "s1"}])
        workspace = Path(plugin.ctx.config.agent_workspace_dir("coral"))
        picture = workspace / "picture.png"
        picture.write_bytes(b"\x89PNG\r\n\x1a\nhello")
        calls = []

        def mgmt(command, args):
            calls.append((command, args))
            return {"media_id": "m1", "queued": True, "kind": "image"}

        plugin._mgmt = mgmt
        status, body = plugin.accept_media("s1", {"path": "picture.png", "mime": "image/png", "placement": "chat"})
        self.assertEqual(status, 202)
        self.assertEqual(body["id"], "m1")
        self.assertEqual(calls[0][0], "sessions.media")
        self.assertEqual(calls[0][1]["session_id"], "s1")
        self.assertEqual(calls[0][1]["path"], str(picture.resolve()))
        self.assertEqual(calls[0][1]["mime"], "image/png")
        self.assertEqual(plugin.outbound_for("s1"), [])
        self.assertFalse(Path(plugin._media_dir).exists())

    def test_a_transcript_item_carries_aerie_chat_media(self):
        ref = "sha256:" + hashlib.sha256(b"picture").hexdigest()
        row = {
            "kind": "reply", "text": "here it is", "created_at": "2026-12-09T10:00:00Z",
            "event_id": "e1", "payload": None,
            "attachments": json.dumps([{
                "media_id": "m1", "blob_ref": ref, "kind": "image", "mime": "image/png",
                "name": "picture.png", "title": "A picture", "size": 7,
            }]),
        }
        items = plugin_with([row])._items("s1")
        self.assertEqual(len(items), 1)
        attachment = items[0]["attachments"][0]
        self.assertEqual(attachment["id"], "m1")
        self.assertEqual(attachment["kind"], "image")
        self.assertEqual(attachment["title"], "A picture")
        self.assertEqual(attachment["url"], "/attachments/s1/m1")
        # Media alone still makes the row: the agent can answer with a picture and no words.
        row["text"] = ""
        self.assertEqual(len(plugin_with([row])._items("s1")), 1)

    def test_chat_media_bytes_are_served_from_the_session_media_row(self):
        data = b"picture"
        ref = "sha256:" + hashlib.sha256(data).hexdigest()
        row = {"blob_ref": ref, "mime": "image/png", "name": "picture.png", "size": len(data)}
        served = plugin_with([row], {ref: data}).attachment("s1", "m1")
        self.assertEqual(served, (data, "image/png", "picture.png"))

    def test_a_panel_file_becomes_a_session_artifact(self):
        plugin = plugin_with([{"session_id": "s1"}])
        workspace = Path(plugin.ctx.config.agent_workspace_dir("coral"))
        (workspace / "note.html").write_text("<h1>Hello</h1>", encoding="utf-8")
        status, body = plugin.accept_media("s1", {"path": "note.html", "placement": "panel", "open": "auto"})
        self.assertEqual(status, 201)
        artifacts = plugin.artifacts_for("s1")
        self.assertEqual(artifacts[0]["html"], "<h1>Hello</h1>")
        self.assertEqual(artifacts[0]["open"], "auto")
        # metadata-only read skips the body; the artifacts route still carries it
        meta = plugin.artifacts_for("s1", html=False)
        self.assertNotIn("html", meta[0])
        self.assertEqual(meta[0]["open"], "auto")
        status, _headers, body = plugin.dispatch("GET", "/sessions/s1/artifacts")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["artifacts"][0]["html"], "<h1>Hello</h1>")
        single = plugin.artifact_for("s1", meta[0]["id"])
        self.assertEqual(single["html"], "<h1>Hello</h1>")
        status, _headers, body = plugin.dispatch("GET", f"/sessions/s1/artifacts/{meta[0]['id']}")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["artifact"]["html"], "<h1>Hello</h1>")

    def test_workspace_artifact_reads_reject_symlinks_dotfiles_and_carry_revision(self):
        plugin = plugin_with([{"session_id": "s1"}])
        workspace = Path(plugin.ctx.config.agent_workspace_dir("coral"))
        folder = workspace / "artifacts" / "s1"
        folder.mkdir(parents=True)
        (folder / "board.html").write_text("<h1>board</h1>", encoding="utf-8")
        (folder / ".hidden.html").write_text("<p>hidden</p>", encoding="utf-8")
        secret = Path(tempfile.mkdtemp()) / "secret.html"
        secret.write_text("<p>secret</p>", encoding="utf-8")
        (folder / "link.html").symlink_to(secret)
        listed = plugin.artifacts_for("s1")
        self.assertEqual([item["id"] for item in listed], ["board.html"])
        self.assertIn("revision", listed[0])
        single = plugin.artifact_for("s1", "board.html")
        self.assertEqual(single["revision"], listed[0]["revision"])
        self.assertIsNone(plugin.artifact_for("s1", "link.html"))
        self.assertIsNone(plugin.artifact_for("s1", ".hidden.html"))

    def test_a_path_outside_the_workspace_is_refused(self):
        plugin = plugin_with([{"session_id": "s1"}])
        outside = Path(tempfile.mkdtemp()) / "secret.txt"
        outside.write_text("no", encoding="utf-8")
        status, body = plugin.accept_media("s1", {"path": str(outside)})
        self.assertEqual(status, 403)
        self.assertIn("outside", body["error"])


class Progress(unittest.TestCase):
    def test_tracks_independent_tasks_per_session(self):
        plugin = plugin_with([])
        status, body = plugin.set_progress("s1", {"id": "render", "label": "Rendering", "percent": 35, "etaSeconds": 180})
        self.assertEqual(status, 200)
        self.assertEqual(body["task"]["percent"], 35)
        plugin.set_progress("s2", {"id": "render", "label": "Other session"})

        # a later update keeps the label and percent that were already known
        status, body = plugin.set_progress("s1", {"id": "render", "etaSeconds": 120})
        self.assertEqual(status, 200)
        self.assertEqual(body["task"]["label"], "Rendering")
        self.assertEqual(body["task"]["percent"], 35)
        self.assertEqual(body["task"]["etaSeconds"], 120)
        self.assertEqual([task["id"] for task in plugin.progress_for("s1")], ["render"])
        self.assertEqual([task["label"] for task in plugin.progress_for("s2")], ["Other session"])

        status, body = plugin.set_progress("s1", {"id": "render", "state": "done"})
        self.assertEqual(status, 200)
        self.assertEqual(body["task"]["state"], "done")
        status, body = plugin.remove_progress("s1", "render")
        self.assertEqual(status, 200)
        self.assertEqual(plugin.progress_for("s1"), [])

    def test_requires_a_label_for_a_new_task(self):
        status, body = plugin_with([]).set_progress("s1", {"id": "render", "percent": 10})
        self.assertEqual(status, 400)
        self.assertIn("label", body["error"])


class TaskFailures(unittest.TestCase):
    def test_a_failed_task_is_a_last_error_not_an_assistant_reply(self):
        task = {
            "task_id": "t1",
            "session_id": "",
            "status": "failed",
            "objective": "render the thing",
            "error": "provider refused",
            "created_at": 1,
            "updated_at": 2,
        }
        page = plugin_with([task])._read_task("t1", "2026-12-09T00:00:00Z")
        self.assertEqual(page["lastError"]["message"], "provider refused")
        self.assertEqual(page["lastError"]["code"], "failed")
        self.assertEqual([item["id"] for item in page["items"]], ["objective-t1"])


class DreamReport(unittest.TestCase):
    def test_renders_the_report_subset_as_a_document(self):
        body = plugin_module._dream_body(
            "Dream pass closed. Internal summary.\n\n"
            "**Filed** one page.\n\n"
            "- `kb.edit` takes whole units\n"
            "  and names the enclosing unit\n"
            "- a second item\n\n"
            "## The gap\n\n"
            "One *honest* gap.\n"
        )
        self.assertIn("<p>Dream pass closed. Internal summary.</p>", body)
        self.assertIn("<strong>Filed</strong>", body)
        self.assertIn("<code>kb.edit</code>", body)
        self.assertIn("<li>", body)
        self.assertIn("names the enclosing unit", body)
        self.assertIn("<h3>The gap</h3>", body)
        self.assertIn("<em>honest</em>", body)

    def test_escapes_markup_in_the_agent_text(self):
        page = plugin_module._dream_document("Dream pass — 2026-12-11", "**Filed** <script>x</script>")
        self.assertIn("<title>Dream pass — 2026-12-11</title>", page)
        self.assertNotIn("<script>", page)
        self.assertIn("&lt;script&gt;", page)
        self.assertIn("<strong>Filed</strong>", page)


class TranscriptPaging(unittest.TestCase):
    def test_pages_the_newest_twenty_messages_plus_their_tool_rows(self):
        items = []
        for index in range(25):
            items.append({
                "id": f"s1-{index * 2}",
                "role": "user" if index % 2 == 0 else "assistant",
                "text": str(index),
            })
            if index == 4:
                items.append({"id": "s1-tool", "role": "tool", "text": ""})
        page, more, cursor = plugin_module.page_items(items)
        self.assertEqual(len([row for row in page if row["role"] != "tool"]), 20)
        self.assertTrue(more)
        self.assertEqual(page[0]["role"], "assistant")
        self.assertEqual(cursor, page[0]["id"])
        older, more_older, oldest = plugin_module.page_items(items, before=cursor)
        self.assertEqual(len([row for row in older if row["role"] == "assistant"]), 2)
        self.assertEqual(len([row for row in older if row["role"] == "user"]), 3)
        self.assertFalse(more_older)
        self.assertEqual(oldest, "s1-0")
        self.assertEqual(plugin_module.page_items(items, before="missing"), ([], False, None))

    def test_a_short_session_is_one_page(self):
        items = [{"id": "a", "role": "user"}, {"id": "b", "role": "assistant"}]
        self.assertEqual(plugin_module.page_items(items), (items, False, "a"))


class SessionKinds(unittest.TestCase):
    def test_a_child_session_is_internal_work_with_its_parent_and_task_title(self):
        plugin = plugin_with([{"last": None}])
        row = {
            "session_id": "01CHILD",
            "scope": "child:01TASK",
            "created_at": "2026-12-01T00:00:00Z",
            "parent_id": "01ROOT",
        }
        out = plugin._session_row(
            row, [], "2026-12-11T00:00:00Z", {"01TASK": "Body-study vision QA\nand a second line"}
        )
        self.assertEqual(out["surface"], "other")
        self.assertEqual(out["lineage"], {"parentId": "01ROOT"})
        self.assertEqual(out["title"], "Body-study vision QA")
        self.assertFalse(out["acceptsTurns"])

    def test_a_child_without_a_task_falls_back_to_its_short_id(self):
        self.assertEqual(plugin_module._session_title("child:01TASK99"), "child session · 01TASK99")

    def test_the_dream_lane_is_its_own_surface(self):
        plugin = plugin_with([{"last": None}])
        room = plugin._session_row(
            {"session_id": "01DREAM", "scope": "workflow:dreaming", "created_at": "2026-12-01T00:00:00Z"},
            [],
            "2026-12-11T00:00:00Z",
        )
        self.assertEqual(room["surface"], "dreaming")
        self.assertEqual(room["title"], "dreaming")
        self.assertNotIn("lineage", room)


class SessionTags(unittest.TestCase):
    """The agent's per-session tags file, read fresh on list and detail."""

    class DB:
        def query(self, sql, _params=()):
            if "FROM sessions WHERE agent_id" in sql:
                return [{"session_id": "s1", "scope": "session", "created_at": "2026-12-01T00:00:00Z", "parent_id": None}]
            if "SELECT session_id, scope, created_at, parent_id FROM sessions" in sql:
                return [{"session_id": "s1", "scope": "session", "created_at": "2026-12-01T00:00:00Z", "parent_id": None}]
            if "max(created_at) AS last" in sql:
                return [{"last": None}]
            return []

    def test_reads_session_tags_and_drops_junk(self):
        plugin = plugin_with([])
        plugin._db = self.DB()
        path = Path(plugin._state_dir) / "aviary-session-tags-coral.json"
        path.write_text(json.dumps({"s1": ["NSFW", "#intimate", "two words"], "..": ["nsfw"], "s2": ["x"]}), encoding="utf-8")
        rows = plugin.list_sessions()
        self.assertEqual(rows[0]["tags"], ["NSFW", "intimate"])
        detail = plugin.read_session("s1")
        self.assertEqual(detail["tags"], ["NSFW", "intimate"])

        # envelope shape, read fresh without a restart; a normal session has no tags field
        path.write_text(json.dumps({"sessions": {"s1": ["intimate"]}}), encoding="utf-8")
        self.assertEqual(plugin.read_session("s1")["tags"], ["intimate"])
        path.unlink()
        self.assertNotIn("tags", plugin.read_session("s1"))


class Schedules(unittest.TestCase):
    """The agent's recurring schedules, with the timer each one is currently armed for."""

    class DB:
        def query(self, sql, _params=()):
            if "FROM schedules" in sql:
                return [
                    {
                        "schedule_id": "sched-dream",
                        "kind": "dreaming.daily",
                        "target_id": "",
                        "cron": "0 4 * * *",
                        "enabled": 1,
                    },
                    {
                        "schedule_id": "sched-digest",
                        "kind": "a2a.digest",
                        "target_id": "peer-a",
                        "cron": "30 8 * * *",
                        "enabled": 0,
                    },
                ]
            if "FROM timers" in sql:
                return [
                    {
                        "kind": "schedule:dreaming.daily",
                        "payload": json.dumps({
                            "agent_id": "coral",
                            "kind": "dreaming.daily",
                            "target_id": "",
                            "scheduled_for": "2026-12-28T20:00:00.000000Z",
                        }),
                        "due_at": "2026-12-28T20:00:00.000000Z",
                        "fired_at": None,
                        "status": "pending",
                    },
                    {
                        "kind": "schedule:dreaming.daily",
                        "payload": json.dumps({
                            "agent_id": "coral",
                            "kind": "dreaming.daily",
                            "target_id": "",
                            "scheduled_for": "2026-12-27T20:00:00.000000Z",
                        }),
                        "due_at": "2026-12-27T20:00:00.000000Z",
                        "fired_at": "2026-12-27T20:00:00.335973Z",
                        "status": "fired",
                    },
                ]
            if "scope = 'conscious'" in sql:
                return [{"session_id": "01CONS"}]
            if "scope = 'workflow:dreaming'" in sql:
                return [{"session_id": "01DREAM"}]
            return []

    def test_reads_schedules_with_next_and_last(self):
        instance = plugin_with([])
        instance._db = self.DB()
        status, _headers, body = instance.dispatch("GET", "/schedules")
        self.assertEqual(status, 200)
        rows = json.loads(body)["schedules"]
        self.assertEqual(
            rows,
            [
                {
                    "id": "sched-dream",
                    "title": "dreaming",
                    "kind": "dreaming.daily",
                    "enabled": True,
                    "cadence": "daily 04:00 · Asia/Shanghai",
                    "nextAt": "2026-12-28T20:00:00.000000Z",
                    "lastAt": "2026-12-27T20:00:00.335973Z",
                    "sessionId": "01DREAM",
                },
                {
                    "id": "sched-digest",
                    "title": "digest to peer-a",
                    "kind": "a2a.digest",
                    "enabled": False,
                    "cadence": "daily 08:30 · Asia/Shanghai",
                    # agent-level schedules surface in the agent's one conversation
                    "sessionId": "01CONS",
                    "target": "peer-a",
                },
            ],
        )

    def test_keeps_an_unknown_cron_expression_verbatim(self):
        instance = plugin_with([])
        instance._db = self.FakeCronDB()
        _status, _headers, body = instance.dispatch("GET", "/schedules")
        row = json.loads(body)["schedules"][0]
        self.assertEqual(row["cadence"], "cron */15 9-17 * * 1-5 · Asia/Shanghai")
        self.assertEqual(row["kind"], "backup.daily")

    class FakeCronDB:
        def query(self, sql, _params=()):
            if "FROM schedules" in sql:
                return [
                    {
                        "schedule_id": "sched-cron",
                        "kind": "backup.daily",
                        "target_id": "",
                        "cron": "*/15 9-17 * * 1-5",
                        "enabled": 1,
                    }
                ]
            return []


class SteeringAndFiles(unittest.TestCase):
    class DB:
        def __init__(self, running=False, items=None):
            self.running = running
            self.items = items or []

        def query(self, sql, _params=()):
            if "scope = 'conscious'" in sql:
                return [{"session_id": "s1"}]
            if "FROM session_tasks st JOIN tasks t" in sql:
                return [{"task_id": "t1"}] if self.running else []
            if "FROM session_items i LEFT JOIN events e" in sql:
                return self.items
            return []

    def test_steer_joins_a_running_aviary_turn_and_is_refused_when_idle(self):
        plugin = plugin_with([])
        plugin._db = self.DB(running=True)
        calls = []
        plugin._mgmt = lambda command, args: calls.append((command, args)) or {"event_id": "e1"}
        status, body = plugin.send_message("s1", "steer the turn", "steer")
        self.assertEqual(status, 200)
        self.assertEqual(body["mode"], "steer")
        self.assertEqual(calls[0][0], "chat.send")
        self.assertEqual(calls[0][1]["text"], "steer the turn")
        self.assertEqual(calls[0][1]["source"], "aviary")

        plugin._db = self.DB(running=False)
        status, body = plugin.send_message("s1", "too late", "steer")
        self.assertEqual(status, 409)
        self.assertIn("no turn", body["error"])
        self.assertEqual(len(calls), 1)

    def test_files_are_written_to_the_workspace_and_projected_on_the_user_message(self):
        plugin = plugin_with([])
        plugin._db = self.DB(items=[])
        sent = []
        plugin._mgmt = lambda command, args: sent.append((command, args)) or {"event_id": "evt-1"}
        data = base64.b64encode(b"hello file").decode()
        status, _headers, raw = plugin.dispatch(
            "POST", "/sessions/s1/messages",
            body={"text": "see attached", "files": [{"name": "note.txt", "mime": "text/plain", "data": data}]},
        )
        self.assertEqual(status, 200)
        body = json.loads(raw)
        self.assertEqual(body["mode"], "turn")
        self.assertIn("Attached:", sent[0][1]["text"])
        pointer = next(line for line in sent[0][1]["text"].splitlines() if line.startswith("- note.txt: "))
        self.assertTrue(Path(pointer.split(": ", 1)[1]).is_file())

        # the model got a pointer to a real file inside the workspace inbox
        folder = Path(plugin.ctx.config.agent_workspace_dir("coral")) / "inbox" / "s1"
        files = list(folder.iterdir())
        names = [item.name for item in files]
        self.assertTrue(any(name.endswith("-note.txt") for name in names))
        self.assertIn("uploads.jsonl", names)

        plugin._db = self.DB(items=[{
            "kind": "message", "text": "see attached", "created_at": "2026-12-16T00:00:00Z",
            "event_id": "evt-1", "attachments": None, "payload": None,
            "source": "aviary", "owner": "avery",
        }])
        items = plugin._items("s1")
        attachment = items[0]["attachments"][0]
        self.assertEqual(attachment["kind"], "file")
        self.assertEqual(attachment["title"], "note.txt")
        self.assertTrue(attachment["url"].startswith("/attachments/s1/upload-"))
        served = plugin.attachment("s1", attachment["id"])
        self.assertEqual(served, (b"hello file", "text/plain", "note.txt"))

    def test_upload_guards_cap_count_and_size_and_keep_bytes_inside_the_inbox(self):
        plugin = plugin_with([])
        plugin._db = self.DB()
        plugin._mgmt = lambda _command, _args: {"event_id": "e1"}
        too_many = [{"name": f"f{i}.txt", "data": base64.b64encode(b"x").decode()} for i in range(9)]
        status, _headers, raw = plugin.dispatch("POST", "/sessions/s1/messages", body={"text": "hi", "files": too_many})
        self.assertEqual(status, 413)
        self.assertIn("8", json.loads(raw)["error"])
        empty = [{"name": "empty.txt", "data": ""}]
        status, _headers, raw = plugin.dispatch("POST", "/sessions/s1/messages", body={"text": "hi", "files": empty})
        self.assertEqual(status, 400)

        # a tampered sidecar path outside the inbox is never served
        status, _headers, _raw = plugin.dispatch(
            "POST", "/sessions/s1/messages",
            body={"files": [{"name": "ok.txt", "mime": "text/plain", "data": base64.b64encode(b"ok").decode()}]},
        )
        self.assertEqual(status, 200)
        outside = Path(tempfile.mkdtemp()) / "secret.txt"
        outside.write_text("secret", encoding="utf-8")
        folder = Path(plugin.ctx.config.agent_workspace_dir("coral")) / "inbox" / "s1"
        sidecar = folder / "uploads.jsonl"
        row = json.loads(sidecar.read_text().splitlines()[-1])
        row["files"][0]["path"] = str(outside)
        sidecar.write_text(json.dumps(row) + "\n", encoding="utf-8")
        self.assertIsNone(plugin.attachment("s1", row["files"][0]["id"]))

    def test_url_files_are_fetched_after_the_send_is_acknowledged(self):
        import http.server
        import time

        gate = threading.Event()
        payload = b"photo-bytes" * 4096

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                gate.wait(5)
                self.send_response(200)
                self.send_header("content-type", "image/jpeg")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *_args):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        url = f"http://127.0.0.1:{server.server_address[1]}/photo.jpg"
        plugin = plugin_with([])
        plugin._db = self.DB(items=[])
        sent = []
        done = threading.Event()

        def mgmt(command, args):
            sent.append((command, args))
            done.set()
            return {"event_id": "evt-url"}

        plugin._mgmt = mgmt
        try:
            started = time.monotonic()
            status, _headers, raw = plugin.dispatch(
                "POST", "/sessions/s1/messages",
                body={"text": "look", "files": [{"name": "photo.jpg", "mime": "image/jpeg", "size": len(payload), "url": url}]},
            )
            self.assertEqual(status, 202)
            self.assertLess(time.monotonic() - started, 1.0)
            self.assertEqual(json.loads(raw)["pendingFiles"], 1)
            self.assertEqual(sent, [])
            self.assertIsNotNone(plugin._pending_upload_info("s1"))
            gate.set()
            self.assertTrue(done.wait(5))
        finally:
            gate.set()
            server.shutdown()
            server.server_close()
        self.assertIn("Attached:", sent[0][1]["text"])
        self.assertIsNone(plugin._pending_upload_info("s1"))
        record = plugin._uploads_for("s1")["evt-url"][0]
        self.assertEqual(Path(record["path"]).read_bytes(), payload)

    def test_describe_advertises_steering_and_files(self):
        payload = plugin_with([]).describe()
        self.assertIn("steering", payload["capabilities"])
        self.assertIn("files", payload["capabilities"])
        self.assertTrue(payload["accepts"]["files"])


class ContractDispatch(unittest.TestCase):
    """The loopback server and the outbound channel call the same dispatcher."""

    def test_describes_and_reports_a_miss(self):
        instance = plugin_with([])
        status, headers, body = instance.dispatch("GET", "/describe")
        self.assertEqual(status, 200)
        self.assertEqual(headers["content-type"], "application/json; charset=utf-8")
        payload = json.loads(body)
        self.assertEqual(payload["contract"], 1)
        self.assertEqual(payload["agent"], "coral")
        self.assertIn("tags", payload["capabilities"])
        self.assertEqual(payload["routes"]["tags"], "GET|PUT /tags")
        self.assertIn("schedules", payload["capabilities"])
        self.assertEqual(payload["routes"]["schedules"], "GET /schedules")
        self.assertEqual(payload["routes"]["voice"], "GET /voice")
        status, _headers, body = instance.dispatch("GET", "/sessions/nope")
        self.assertEqual(status, 404)
        self.assertEqual(json.loads(body)["error"], "no such session")
        status, _headers, body = instance.dispatch("GET", "/nope")
        self.assertEqual(status, 404)

    def test_serves_an_attachment_range(self):
        data = b"abcd"
        ref = "sha256:" + hashlib.sha256(data).hexdigest()
        instance = plugin_with(
            [media_event("e1", "image/png", ref, len(data))],
            blobs={ref: data},
        )
        status, headers, body = instance.dispatch("GET", "/attachments/s1/e1", headers={"range": "bytes=1-2"})
        self.assertEqual(status, 206)
        self.assertEqual(headers["content-type"], "image/png")
        self.assertEqual(headers["content-range"], "bytes 1-2/4")
        self.assertEqual(body, b"bc")

    def test_posts_and_deletes_progress(self):
        instance = plugin_with([])
        status, _headers, body = instance.dispatch(
            "POST",
            "/sessions/s1/progress",
            headers={"content-type": "application/json"},
            body={"id": "t1", "label": "Working"},
        )
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["task"]["label"], "Working")
        status, _headers, body = instance.dispatch("GET", "/sessions/s1/progress")
        self.assertEqual(status, 200)
        self.assertEqual(len(json.loads(body)["tasks"]), 1)
        status, _headers, body = instance.dispatch("DELETE", "/sessions/s1/progress/t1")
        self.assertEqual(status, 200)
        self.assertTrue(json.loads(body)["removed"])

    def test_every_mutating_route_reaches_its_method(self):
        """A routing typo would fall through to "no such endpoint"; the method's own refusal is fine."""
        instance = plugin_with([])
        routes = [
            ("POST", "/sessions/s1/messages", {"text": "hi"}),
            ("POST", "/sessions/s1/say", {"text": "hi"}),
            ("POST", "/sessions/s1/media", {}),
            ("POST", "/sessions/s1/close", {}),
            ("POST", "/sessions/s1/unclose", {}),
            ("POST", "/sessions/s1/interrupt", {}),
            ("POST", "/approvals/a1", {"verdict": "approve"}),
            ("PUT", "/tags", {"tags": []}),
            ("DELETE", "/sessions/s1/progress/t1", None),
        ]
        for method, path, body in routes:
            _status, _headers, payload = instance.dispatch(method, path, body=body)
            self.assertNotEqual(
                json.loads(payload).get("error"), "no such endpoint", f"{method} {path} did not reach a method"
            )


class Tags(unittest.TestCase):
    def test_reads_and_writes_the_agents_own_file(self):
        instance = plugin_with([])
        status, _headers, body = instance.dispatch("GET", "/tags")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"tags": []})

        status, _headers, body = instance.dispatch("PUT", "/tags", body={"tags": ["infra", "#media", "INFRA"]})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"tags": ["infra", "media"]})
        with open(instance._tags_path, encoding="utf-8") as handle:
            self.assertEqual(json.load(handle), {"tags": ["infra", "media"]})

        # the agent writes the file itself: read per request, so no restart is needed; junk is dropped
        with open(instance._tags_path, "w", encoding="utf-8") as handle:
            json.dump({"tags": ["research", "two words", "x"]}, handle)
        _status, _headers, body = instance.dispatch("GET", "/tags")
        self.assertEqual(json.loads(body), {"tags": ["research", "x"]})

        # the obvious bare list is accepted too
        with open(instance._tags_path, "w", encoding="utf-8") as handle:
            json.dump(["one", "one", "#two"], handle)
        _status, _headers, body = instance.dispatch("GET", "/tags")
        self.assertEqual(json.loads(body), {"tags": ["one", "two"]})

        # a write is strict about what it stores
        status, _headers, body = instance.dispatch("PUT", "/tags", body={"tags": ["a/b"]})
        self.assertEqual(status, 400)
        self.assertIn("letters", json.loads(body)["error"])
        status, _headers, _body = instance.dispatch("PUT", "/tags", body={"tags": [f"t{i}" for i in range(13)]})
        self.assertEqual(status, 400)
        status, _headers, body = instance.dispatch("PUT", "/tags", body={"tags": []})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body), {"tags": []})


class Voice(unittest.TestCase):
    def test_reads_the_agents_own_voice_file(self):
        instance = plugin_with([])
        path = Path(tempfile.mkdtemp()) / "voice.json"
        with mock.patch.object(plugin_module, "VOICE_FILE", str(path)):
            status, _headers, body = instance.dispatch("GET", "/voice")
            self.assertEqual((status, json.loads(body)), (200, {"voice": {}}))
            path.write_text(json.dumps({"voiceId": "hope", "modelId": "eleven_v4"}), encoding="utf-8")
            _status, _headers, body = instance.dispatch("GET", "/voice")
            self.assertEqual(json.loads(body), {"voice": {"voiceId": "hope", "modelId": "eleven_v4"}})
            # the obvious aliases work; junk is dropped rather than reported
            path.write_text(json.dumps({"voice": "hope", "model": "eleven_v4"}), encoding="utf-8")
            _status, _headers, body = instance.dispatch("GET", "/voice")
            self.assertEqual(json.loads(body), {"voice": {"voiceId": "hope", "modelId": "eleven_v4"}})
            path.write_text(json.dumps({"voiceId": "bad voice!", "modelId": "ok"}), encoding="utf-8")
            _status, _headers, body = instance.dispatch("GET", "/voice")
            self.assertEqual(json.loads(body), {"voice": {}})
            path.write_text("not json", encoding="utf-8")
            _status, _headers, body = instance.dispatch("GET", "/voice")
            self.assertEqual(json.loads(body), {"voice": {}})


class LoopbackServer(unittest.TestCase):
    """The HTTP server is a thin adapter over the same dispatcher the channel uses."""

    def test_serves_describe_and_a_post_with_a_body(self):
        from http.server import ThreadingHTTPServer

        instance = plugin_with([])
        server = ThreadingHTTPServer(("127.0.0.1", 0), plugin_module._make_handler(instance))
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            base = f"http://127.0.0.1:{server.server_address[1]}"
            with urllib.request.urlopen(f"{base}/describe", timeout=3) as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(json.loads(response.read())["agent"], "coral")
            request = urllib.request.Request(
                f"{base}/sessions/s1/progress",
                data=json.dumps({"id": "t2", "label": "Rendering"}).encode(),
                headers={"content-type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(request, timeout=3) as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(json.loads(response.read())["task"]["label"], "Rendering")
            with self.assertRaises(urllib.error.HTTPError) as miss:
                urllib.request.urlopen(f"{base}/nope", timeout=3)
            self.assertEqual(miss.exception.code, 404)
        finally:
            server.shutdown()
            server.server_close()


    def test_adapter_only_door_answers_health_and_describe_not_harness_routes(self):
        from http.server import ThreadingHTTPServer

        instance = plugin_with([])
        instance._adapter_only_door = True
        server = ThreadingHTTPServer(("127.0.0.1", 0), plugin_module._make_handler(instance))
        server.daemon_threads = True
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            base = f"http://127.0.0.1:{server.server_address[1]}"
            with urllib.request.urlopen(f"{base}/health", timeout=3) as response:
                self.assertEqual(response.status, 200)
                self.assertEqual(json.loads(response.read())["agent"], "coral")
            with urllib.request.urlopen(f"{base}/describe", timeout=3) as response:
                self.assertEqual(response.status, 200)
            with self.assertRaises(urllib.error.HTTPError) as blocked:
                urllib.request.urlopen(f"{base}/schedules", timeout=3)
            self.assertEqual(blocked.exception.code, 404)
        finally:
            server.shutdown()
            server.server_close()


class RuntimeChannel(unittest.TestCase):
    """The plugin dials the bridge, and both directions use the same dispatcher."""

    def test_dials_out_answers_a_call_and_pushes_an_event(self):
        try:
            from websockets.sync.server import serve
        except ImportError:
            self.skipTest("websockets is not installed")

        observations: queue.Queue = queue.Queue()
        event_ready = threading.Event()

        def handler(websocket):
            observations.put(("auth", websocket.request.headers.get("Authorization")))
            observations.put(("hello", json.loads(websocket.recv())))
            websocket.send(json.dumps({"type": "welcome", "contract": 1}))
            websocket.send(json.dumps({"type": "call", "id": "c1", "method": "GET", "path": "/describe"}))
            observations.put(("reply", json.loads(websocket.recv())))
            event_ready.wait(3)
            observations.put(("event", json.loads(websocket.recv())))

        server = serve(handler, "127.0.0.1", 0)
        port = server.socket.getsockname()[1]
        threading.Thread(target=server.serve_forever, daemon=True).start()

        instance = plugin_with([])
        instance.bridge = f"http://127.0.0.1:{port}"
        instance.token = "avr_test"
        instance.runtime = "aerie-coral"
        instance._channel_lock = threading.Lock()
        instance._channel_stop = threading.Event()
        instance._channel_out = queue.Queue()
        instance._channel_ws = None
        thread = threading.Thread(target=instance._channel_loop, daemon=True)
        thread.start()
        try:
            kind, value = observations.get(timeout=5)
            self.assertEqual((kind, value), ("auth", "Bearer avr_test"))
            kind, hello = observations.get(timeout=5)
            self.assertEqual(kind, "hello")
            self.assertEqual(hello, {"type": "hello", "contract": 1, "agent": "coral", "runtime": "aerie-coral"})

            kind, reply = observations.get(timeout=5)
            self.assertEqual(kind, "reply")
            self.assertEqual(reply["type"], "reply")
            self.assertEqual(reply["status"], 200)
            described = json.loads(base64.b64decode(reply["body"]))
            self.assertEqual(described["contract"], 1)
            self.assertEqual(described["agent"], "coral")

            instance._emit("aviary/say", {"sessionId": "s1", "item": {"id": "line-1", "text": "hi"}})
            event_ready.set()
            kind, frame = observations.get(timeout=5)
            self.assertEqual(kind, "event")
            self.assertEqual(frame["type"], "event")
            self.assertEqual(frame["event"], "aviary/say")
            self.assertEqual(frame["data"]["sessionId"], "s1")
        finally:
            instance._channel_stop.set()
            instance._channel_out.put(None)
            socket = instance._channel_ws
            if socket is not None:
                try:
                    socket.close()
                except Exception:  # noqa: BLE001 — a closed socket is already stopped
                    pass
            thread.join(timeout=3)
            server.shutdown()

    def test_reconnects_after_the_bridge_closes(self):
        try:
            from websockets.sync.server import serve
        except ImportError:
            self.skipTest("websockets is not installed")

        sockets: queue.Queue = queue.Queue()
        hellos: queue.Queue = queue.Queue()

        def handler(websocket):
            sockets.put(websocket)
            hellos.put(json.loads(websocket.recv()))
            try:
                websocket.recv(timeout=5)
            except Exception:  # noqa: BLE001 — the test closes the socket under the handler
                pass

        server = serve(handler, "127.0.0.1", 0)
        port = server.socket.getsockname()[1]
        threading.Thread(target=server.serve_forever, daemon=True).start()

        instance = plugin_with([])
        instance.bridge = f"http://127.0.0.1:{port}"
        instance.token = "avr_test"
        instance.runtime = "aerie-coral"
        instance._channel_stop = threading.Event()
        instance._channel_out = queue.Queue()
        instance._channel_ws = None
        thread = threading.Thread(target=instance._channel_loop, daemon=True)
        thread.start()
        first = None
        second = None
        try:
            first = sockets.get(timeout=3)
            self.assertEqual(hellos.get(timeout=3)["agent"], "coral")
            first.close()
            second = sockets.get(timeout=5)
            self.assertEqual(hellos.get(timeout=3)["agent"], "coral")
        finally:
            instance._channel_stop.set()
            instance._channel_out.put(None)
            for socket in (second, first):
                if socket is not None:
                    try:
                        socket.close()
                    except Exception:  # noqa: BLE001 — a closed socket is already stopped
                        pass
            thread.join(timeout=3)
            server.shutdown()


class A2AAdapter(unittest.TestCase):
    def test_describe_advertises_the_communication_adapter(self):
        instance = plugin_with([])
        described = instance.describe()
        self.assertIn("a2a", described["capabilities"])
        self.assertEqual(described["routes"]["a2aRequests"], "POST /a2a/requests")
        self.assertEqual(described["routes"]["a2aToPerson"], "POST /a2a/to-person")
        self.assertEqual(described["routes"]["a2aReply"], "POST /a2a/requests/<id>/reply")
        self.assertEqual(described["a2a"]["contract"], 1)

    def test_prompt_names_the_request_sender_intent_and_reply_action(self):
        prompt = AviaryPlugin._a2a_prompt(
            {
                "id": "req_1",
                "requester": {"kind": "agent", "id": "dusk"},
                "intent": "message",
                "topics": ["avatar"],
            },
            {"parts": [{"type": "text", "text": "please render the avatar"}]},
        )
        self.assertIn("[Aviary request req_1]", prompt)
        self.assertIn("from: agent:dusk", prompt)
        self.assertIn("topics: avatar", prompt)
        self.assertIn("please render the avatar", prompt)
        self.assertIn("aviary reply req_1", prompt)
        self.assertNotIn("--from", prompt.replace("do not use --from", ""))

    def test_routes_proxy_the_hub_with_the_plugin_token(self):
        instance = plugin_with([])
        calls: list[tuple[str, str, Any]] = []

        def fake_hub(method: str, path: str, body: Any = None):
            calls.append((method, path, body))
            if path.startswith("/api/a2a/runtime/messages"):
                return 202, {"requestId": "req_out", "state": "queued"}
            if path.startswith("/api/a2a/runtime/requests/req_out/state"):
                return 200, {"request": {"id": "req_out", "state": (body or {}).get("state")}}
            if path.startswith("/api/a2a/runtime/requests/req_out"):
                return 200, {"request": {"id": "req_out"}}
            if path.startswith("/api/a2a/runtime/threads"):
                return 200, {"threads": []}
            if path.startswith("/api/a2a/runtime/directory"):
                return 200, {"contract": 1, "self": {"id": "coral"}, "agents": [{"id": "willow", "canMessage": True}]}
            return 404, {"error": "nope"}

        instance._a2a_hub = fake_hub  # type: ignore[method-assign]
        status, _headers, body = instance.dispatch("POST", "/a2a/send", {}, {"to": "willow", "text": "hi"})
        self.assertEqual(status, 202)
        self.assertEqual(json.loads(body)["requestId"], "req_out")
        self.assertEqual(calls[-1][0], "POST")
        self.assertEqual(calls[-1][1], "/api/a2a/runtime/messages")

        status, _headers, _body = instance.dispatch("GET", "/a2a/threads?limit=5", {})
        self.assertEqual(status, 200)
        self.assertEqual(calls[-1][1], "/api/a2a/runtime/threads?limit=5")

        status, _headers, body = instance.dispatch("GET", "/a2a/agents", {})
        self.assertEqual(status, 200)
        self.assertEqual(calls[-1][1], "/api/a2a/runtime/directory")
        self.assertEqual(json.loads(body)["agents"][0]["id"], "willow")

        status, _headers, _body = instance.dispatch("GET", "/a2a/requests/req_out", {})
        self.assertEqual(status, 200)
        self.assertEqual(calls[-1][1], "/api/a2a/runtime/requests/req_out")

        status, _headers, body = instance.dispatch("POST", "/a2a/requests/req_out/reply", {}, {"text": "final"})
        self.assertEqual(status, 200)
        self.assertEqual(calls[-1][2], {"state": "completed", "provenance": "explicit", "result": {"text": "final"}})
        self.assertEqual(json.loads(body)["request"]["state"], "completed")

        status, _headers, _body = instance.dispatch("POST", "/a2a/requests/req_out/progress", {}, {"label": "working", "percent": 10})
        self.assertEqual(status, 200)
        self.assertEqual(calls[-1][2], {"state": "progress", "progress": {"label": "working", "percent": 10}})

        status, _headers, _body = instance.dispatch("POST", "/a2a/requests/req_out/cancel", {}, {"reason": "stop"})
        self.assertEqual(status, 200)
        self.assertEqual(calls[-1][2], {"state": "cancelled", "reason": "stop"})

    def test_upload_passes_object_refs_and_refuses_outside_workspace_paths(self):
        instance = plugin_with([])
        problem, out = instance._a2a_upload_files([{"objectId": "obj_1", "name": "x", "mime": "text/plain"}])
        self.assertIsNone(problem)
        self.assertEqual(out[0]["objectId"], "obj_1")
        problem, message = instance._a2a_upload_files([{"path": "/etc/hosts"}])
        self.assertEqual(problem, 403)
        self.assertIn("outside", str(message))

    def test_uploads_an_html_artifact_as_an_artifact_ref(self):
        instance = plugin_with([])
        root = Path(instance.ctx.config.agent_workspace_dir("coral"))
        folder = root / "artifacts" / "sess-9"
        folder.mkdir(parents=True)
        (folder / "weekly-report.html").write_text("<h1>Weekly</h1>", encoding="utf-8")
        calls: list[tuple[str, str, Any]] = []

        def fake_hub(method: str, path: str, body: Any = None):
            calls.append((method, path, body))
            if method == "POST" and path == "/api/a2a/runtime/uploads":
                return 201, {"id": "up_1", "upload": {"url": "/api/a2a/runtime/uploads/up_1/content", "method": "PUT", "headers": {}}}
            if method == "POST" and path == "/api/a2a/runtime/uploads/up_1/complete":
                return 200, {"objectId": "file_9", "name": body_name, "mime": "text/html", "size": 15}
            if method == "POST" and path == "/api/a2a/runtime/messages":
                return 202, {"requestId": "req_out", "state": "queued"}
            return 404, {"error": "nope"}

        body_name = "weekly-report.html"
        instance.bridge = "http://hub.example"
        instance._a2a_hub = fake_hub  # type: ignore[method-assign]

        class Ok:
            def __enter__(self):
                return self

            def __exit__(self, *_args):
                return False

        with mock.patch.object(plugin_module.urllib.request, "urlopen", return_value=Ok()):
            status, _headers, body = instance.dispatch(
                "POST",
                "/a2a/send",
                {},
                {"to": "willow", "text": "see report", "artifacts": [{"path": "artifacts/sess-9/weekly-report.html"}]},
            )
        self.assertEqual(status, 202)
        message = [call for call in calls if call[1] == "/api/a2a/runtime/messages"][-1][2]
        self.assertEqual(
            message["artifacts"],
            [
                {
                    "type": "artifact",
                    "objectId": "file_9",
                    "name": "weekly-report.html",
                    "mime": "text/html",
                    "size": 15,
                    "sha256": hashlib.sha256(b"<h1>Weekly</h1>").hexdigest(),
                    "artifactId": "weekly-report.html",
                    "sessionId": "sess-9",
                    "title": "weekly report",
                }
            ],
        )
        # HTTP errors are recorded for the non-HTML file and for a missing artifact.
        (folder / "notes.txt").write_text("x", encoding="utf-8")
        problem, message = instance._a2a_upload_artifacts([{"path": "artifacts/sess-9/notes.txt"}])
        self.assertEqual(problem, 400)
        self.assertIn("HTML", str(message))
        problem, message = instance._a2a_upload_artifacts([{"path": "artifacts/sess-9/missing.html"}])
        self.assertEqual(problem, 404)
        self.assertIn("inside the workspace", str(message))

    def test_prompt_renders_an_artifact_part(self):
        prompt = AviaryPlugin._a2a_prompt(
            {"id": "req_a", "requester": {"kind": "agent", "id": "dusk"}},
            {"parts": [{"type": "artifact", "title": "Weekly report", "objectId": "file_9", "mime": "text/html"}]},
        )
        self.assertIn("artifact: Weekly report", prompt)
        self.assertIn("objectId file_9", prompt)

    def test_inbound_delivery_is_recorded_and_idempotent(self):
        instance = plugin_with([{"session_id": "s1", "scope": "conscious"}])
        instance._a2a_watch = lambda *args: None  # type: ignore[method-assign]
        sent: list[tuple[str, str, str]] = []

        def fake_send(session_id: str, text: str, mode: str, payload: Any = None):
            sent.append((session_id, text, mode))
            return 200, {"accepted": True}

        instance.send_message = fake_send  # type: ignore[method-assign]
        instance._a2a_hub = lambda method, path, body=None: (200, {"ok": True})  # type: ignore[method-assign]
        payload = {
            "request": {
                "id": "req_in",
                "requester": {"kind": "agent", "id": "dusk"},
                "intent": "message",
            },
            "message": {"parts": [{"type": "text", "text": "hello"}]},
        }
        status, body = instance._a2a_deliver(payload)
        self.assertEqual(status, 202)
        self.assertTrue(body["accepted"])
        self.assertEqual(body["state"], "delivered")
        self.assertEqual(len(sent), 1)
        self.assertIn("[Aviary request req_in]", sent[0][1])
        status, body = instance._a2a_deliver(payload)
        self.assertEqual(status, 202)
        self.assertTrue(body["duplicate"])
        self.assertEqual(len(sent), 1)


if __name__ == "__main__":
    unittest.main()
