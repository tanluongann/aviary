#!/usr/bin/env python3
"""Aviary messaging client (contract 1, docs/AVIARY-MESSAGES.md).

This is the thin client agents use to message anyone through Aviary. The recipient decides the
channel: another agent is reached through the hub, a person (`user:<id>`) in this agent's chat
with them. The client talks only to the local harness plugin's adapter door; the plugin holds the
runtime token, so the hub derives the sender's identity. There is no `--from`: identity is the
authenticated runtime binding, never a flag.

Usage:
  aviary send <agent> | user:<person> "message" [--text ...] [--body-file ...] [--intent K] [--purpose K]
                    [--topics a,b] [--client-id ID] [--file PATH ...] [--artifact PATH ...] [--wait]
                    [--timeout N] [--json]
                    [--session ID]     # to a person: the chat to say it in
  aviary reply <request-id> (--text "final answer" | --body-file FILE) [--data JSON] [--parts JSON]
                    [--file PATH ...] [--artifact PATH ...] [--json]
  aviary progress <request-id> --label "..." [--percent N] [--eta N] [--text ...]
  aviary status <request-id> | aviary await <request-id> [--timeout N]
  aviary agents [--json]        # who you can talk to, topics, interests, skills
  aviary threads [--limit N] | aviary cancel <request-id>
  aviary sessions [--json]           # this agent's conversations: with agents by sender and purpose
  aviary admin                       # the administration guide: who this agent is and what it may set
  aviary admin <METHOD> /api/admin/… [--data JSON | --body-file FILE]   # an agent admin only

Exit codes, which callers rely on: 0 done (a send is accepted, a wait ended in `completed`); 2
accepted but not finished when `--timeout` ran out; 3 ended without an answer (a 403/409 answer, a
request that failed, was rejected, cancelled or expired); 64 a usage error; 1 anything else.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path


def die(message: str, code: int = 1) -> None:
    print(f"aviary: {message}", file=sys.stderr)
    sys.exit(code)


class Parser(argparse.ArgumentParser):
    """A mistyped command exits 64, never argparse's 2. Callers read this client's exit codes — the
    nightly info-exchange relay takes 2 as "accepted, no reply yet" — so a usage error must never
    pass for a delivery. Subparsers are this class too."""

    def error(self, message: str) -> None:  # noqa: D102
        self.print_usage(sys.stderr)
        die(message, 64)


def discover_url(explicit: str | None) -> str:
    if explicit or os.environ.get("AVIARY_A2A_URL"):
        return str(explicit or os.environ["AVIARY_A2A_URL"]).rstrip("/")
    candidates = []
    profile_dir = os.environ.get("DSH_PROFILE_DIR")
    if profile_dir:
        candidates.append(os.path.join(profile_dir, ".aviary.json"))
    candidates.append(os.path.join(os.getcwd(), ".aviary.json"))
    # The older name of the same file, for a plugin that has not been updated yet.
    if profile_dir:
        candidates.append(os.path.join(profile_dir, ".aviary-a2a.json"))
    candidates.append(os.path.join(os.getcwd(), ".aviary-a2a.json"))
    agent = os.environ.get("DSH_PROFILE") or os.environ.get("A2A_AGENT") or os.environ.get("OPENCLAW_AGENT_ID")
    dsh_home = os.environ.get("DSH_HOME") or os.path.expanduser("~/.dsh")
    if agent:
        candidates.append(os.path.join(dsh_home, agent, ".aviary.json"))
        candidates.append(os.path.join(dsh_home, agent, ".aviary-a2a.json"))
    for path in candidates:
        try:
            with open(path, encoding="utf-8") as handle:
                value = json.load(handle)
            if isinstance(value, dict) and isinstance(value.get("url"), str) and value["url"]:
                return value["url"].rstrip("/")
        except (OSError, ValueError):
            continue
    die("no local adapter found — set AVIARY_A2A_URL or run from the agent workspace with the plugin's discovery file")


def target_of(value: str) -> dict | str:
    """`user:<id>` (or `human:<id>`) names a person; anything else is an agent id. The hub decides
    whether this sender may message the target at all."""
    for prefix in ("user:", "human:"):
        if value.startswith(prefix) and value[len(prefix):].strip():
            return {"kind": "human", "id": value[len(prefix):].strip()}
    return value


def attach_specs(paths: list[str]) -> list[dict]:
    """Attach paths as the caller's shell meant them: relative paths resolve from this client's cwd,
    not from the plugin's workspace root. The plugin still rejects anything outside the workspace."""
    return [{"path": os.path.abspath(os.path.expanduser(path))} for path in paths]


def call(method: str, path: str, body: dict | None = None, url: str | None = None) -> tuple[int, dict]:
    base = discover_url(url)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {"content-type": "application/json"} if data is not None else {}
    request = urllib.request.Request(f"{base}{path}", data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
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
        die(f"adapter unreachable: {exc}")


def request_json(method: str, path: str, body: dict | None = None, url: str | None = None) -> dict:
    status, payload = call(method, path, body, url)
    if not (200 <= status < 300):
        die(f"hub answered {status}: {payload.get('error') or json.dumps(payload)[:300]}")
    return payload


def file_line(part: dict) -> str:
    """A file in a message: where the adapter fetched it on this machine, else its name."""
    name = str(part.get("name") or part.get("objectId") or "file")
    if part.get("path"):
        return f"file: {name} -> {part['path']}"
    if part.get("note"):
        return f"file: {name} ({part['note']})"
    return f"file: {name}" + (f" (download: {part['url']})" if part.get("url") else "")


def artifact_line(part: dict) -> str:
    """An artifact in a message: its title, and where the adapter fetched it on this machine."""
    title = str(part.get("title") or part.get("name") or part.get("artifactId") or part.get("objectId") or "artifact")
    if part.get("path"):
        return f"artifact: {title} -> {part['path']}"
    if part.get("note"):
        return f"artifact: {title} ({part['note']})"
    return f"artifact: {title}" + (f" (download: {part['url']})" if part.get("url") else "")


def text_of(message: dict | None) -> str:
    parts = (message or {}).get("parts")
    if not isinstance(parts, list):
        return ""
    rendered = []
    for part in parts:
        if not isinstance(part, dict):
            continue
        if part.get("type") == "text":
            rendered.append(str(part.get("text") or ""))
        elif part.get("type") == "data":
            rendered.append(json.dumps(part.get("data")))
        elif part.get("type") == "file":
            rendered.append(file_line(part))
        elif part.get("type") == "artifact":
            rendered.append(artifact_line(part))
    return "\n".join(item for item in rendered if item)


def result_text(detail: dict) -> str:
    request = detail.get("request") if isinstance(detail.get("request"), dict) else detail
    messages = detail.get("messages") if isinstance(detail.get("messages"), list) else []
    for message in messages:
        if isinstance(message, dict) and message.get("kind") in ("result", "error"):
            text = text_of(message)
            if text:
                return text
    return str((request or {}).get("result") or "")


def print_request(detail: dict, as_json: bool = False) -> None:
    if as_json:
        print(json.dumps(detail, indent=2))
        return
    request = detail.get("request") if isinstance(detail.get("request"), dict) else detail
    state = (request or {}).get("state", "?")
    reason = (request or {}).get("reason")
    error = (request or {}).get("error")
    line = f"{(request or {}).get('id', '?')} {state}"
    if reason:
        line += f" ({reason})"
    if error:
        line += f" ({error})"
    print(line)
    chat = (request or {}).get("sessionId")
    if chat:
        print(f"chat {chat}")
    text = result_text(detail)
    if text:
        print(text)


def wait_exit(state: str | None) -> int:
    """0 the request was answered; 3 it ended without an answer; 2 it is still running (time ran out)."""
    if state == "completed":
        return 0
    return 3 if state in ("failed", "rejected", "cancelled", "expired") else 2


def wait_for(request_id: str, timeout: float, url: str | None = None) -> dict:
    deadline = time.time() + timeout
    while True:
        detail = request_json("GET", f"/a2a/requests/{request_id}", url=url)
        request = detail.get("request") if isinstance(detail.get("request"), dict) else detail
        if (request or {}).get("state") in ("completed", "failed", "cancelled", "expired", "rejected"):
            return detail
        if time.time() >= deadline:
            return detail
        time.sleep(1.0)


def main() -> None:
    parser = Parser(prog="aviary", description="Aviary messaging client: send a message to an agent or a person")
    parser.add_argument("--url", default=None, help="local adapter URL (default: discovery file or AVIARY_A2A_URL)")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p = sub.add_parser("send", help="send a message to an agent, or to a person (user:<id>)")
    p.add_argument("agentId")
    p.add_argument("message", nargs="?", default=None)
    p.add_argument("--text", default=None)
    p.add_argument("--body-file", default=None)
    p.add_argument("--intent", default=None)
    p.add_argument("--purpose", default=None)
    p.add_argument("--topics", default=None)
    p.add_argument("--session", default=None, help="to a person: the chat (session id) to say it in")
    p.add_argument("--client-id", default=None)
    p.add_argument("--data", default=None)
    p.add_argument("--file", action="append", default=[], help="attach a workspace file (repeatable)")
    p.add_argument("--artifact", action="append", default=[], help="share an HTML artifact from the workspace (repeatable)")
    p.add_argument("--wait", action="store_true")
    p.add_argument("--timeout", type=float, default=120)
    p.add_argument("--json", action="store_true")
    # Nothing this client sends is trimmed, so the flag has no effect; it is accepted because older
    # callers (the nightly info-exchange relay) still pass it and read an exit 2 as a delivery.
    p.add_argument("--max-chars", type=int, default=None, help="accepted for older callers; nothing is trimmed")
    p.add_argument("--from", dest="sender", default=None, help="rejected: identity comes from the runtime token")

    p = sub.add_parser("reply", help="record the explicit final result for a request")
    p.add_argument("requestId")
    p.add_argument("--text", default=None)
    p.add_argument("--body-file", default=None, help="read the text from a file, so the shell never parses it")
    p.add_argument("--data", default=None)
    p.add_argument("--parts", default=None)
    p.add_argument("--file", action="append", default=[], help="attach a workspace file (repeatable)")
    p.add_argument("--artifact", action="append", default=[], help="share an HTML artifact from the workspace (repeatable)")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("progress", help="report interim progress")
    p.add_argument("requestId")
    p.add_argument("--label", default=None)
    p.add_argument("--percent", type=float, default=None)
    p.add_argument("--eta", type=float, default=None)
    p.add_argument("--text", default=None)

    p = sub.add_parser("status", help="read a request")
    p.add_argument("requestId")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("await", help="wait for a request to reach a terminal state")
    p.add_argument("requestId")
    p.add_argument("--timeout", type=float, default=120)
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("sessions", help="list this agent's conversations on Aviary")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("threads", help="list visible threads")
    p.add_argument("--limit", type=int, default=None)
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("cancel", help="withdraw a request you sent, or give up one you received")
    p.add_argument("requestId")

    p = sub.add_parser("admin", help="the administration API (an agent admin only)")
    p.add_argument("method", nargs="?", default=None, help="GET (default), POST, PUT, PATCH or DELETE")
    p.add_argument("path", nargs="?", default=None, help="an /api/admin/… path; the guide when omitted")
    p.add_argument("--data", default=None, help="the JSON body of the request")
    p.add_argument("--body-file", default=None, help="read the JSON body from a file")
    p.add_argument("--json", action="store_true")

    p = sub.add_parser("agents", help="who you can talk to, their interests and skills")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("directory", help="alias for agents")
    p.add_argument("--json", action="store_true")
    p = sub.add_parser("peers", help="alias for agents (the hub is the address book)")
    p.add_argument("--json", action="store_true")

    args = parser.parse_args()
    url = args.url
    if args.cmd in ("peers", "agents", "directory"):
        payload = request_json("GET", "/a2a/agents", url=url)
        if getattr(args, "json", False):
            print(json.dumps(payload, indent=2))
            return
        self_info = payload.get("self") if isinstance(payload.get("self"), dict) else {}
        print(f"self: {self_info.get('id', '?')} — {self_info.get('name', '')}".rstrip())
        for agent in payload.get("agents") or []:
            if not isinstance(agent, dict):
                continue
            topics = ((agent.get("outbound") or {}).get("topics") or []) if isinstance(agent.get("outbound"), dict) else []
            profile = agent.get("profile") if isinstance(agent.get("profile"), dict) else {}
            interests = agent.get("interests") if isinstance(agent.get("interests"), dict) else {}
            wants = interests.get("wants") if isinstance(interests.get("wants"), list) else []
            wants_from = interests.get("wantsFrom") if isinstance(interests.get("wantsFrom"), dict) else {}
            self_id = self_info.get("id")
            expects = wants_from.get(self_id) if self_id is not None and isinstance(wants_from.get(self_id), list) else []
            state = "yes" if agent.get("canMessage") else f"no ({agent.get('reason', 'blocked')})"
            print(
                f"{agent.get('id')} ({agent.get('name', '')}) — talk: {state}"
                + (f" · topics: {', '.join(str(t) for t in topics)}" if topics else "")
                + (f" · wants from you: {', '.join(str(t) for t in expects)}" if expects else "")
                + (f" · interests: {', '.join(str(w) for w in wants)}" if wants else "")
                + (f" · role: {profile.get('role')}" if profile.get("role") else "")
            )
        for human in payload.get("humans") or []:
            if isinstance(human, dict) and human.get("canMessage"):
                print(f"{human.get('id')} ({human.get('name', '')}) — human, talk: yes")
        return
    if getattr(args, "sender", None):
        die("--from is not accepted: sender identity comes from the plugin's runtime token")
    try:
        if args.cmd == "send":
            text = args.text
            if text is None and args.body_file:
                with open(args.body_file, encoding="utf-8") as handle:
                    text = handle.read().rstrip("\n")
            if text is None and args.message is not None:
                text = args.message
            target = target_of(args.agentId)
            to_person = isinstance(target, dict) and target.get("kind") == "human"
            if args.session and not to_person:
                die("an agent chooses its own session; --session is for a message to a person (user:<id>)")
            body: dict = {"to": target}
            if args.session:
                body["sessionId"] = args.session
            if text:
                body["text"] = text
            if args.intent:
                body["intent"] = args.intent
            if args.purpose:
                body["purpose"] = args.purpose
            if args.topics:
                body["topics"] = [item.strip() for item in args.topics.split(",") if item.strip()]
            if args.client_id:
                body["clientId"] = args.client_id
            if args.data is not None:
                try:
                    body["data"] = json.loads(args.data)
                except ValueError:
                    die("--data must be JSON")
            if args.file:
                body["files"] = attach_specs(args.file)
            if args.artifact:
                body["artifacts"] = attach_specs(args.artifact)
            if not text and "data" not in body and "files" not in body and "artifacts" not in body:
                die("send needs a message, --text, --body-file, --data, --file or --artifact")
            status, receipt = call("POST", "/a2a/send", body, url)
            if not (200 <= status < 300):
                # A refusal is its own exit code whichever output was asked for: a caller that reads
                # "3 = refused, not delivered" must not depend on --json.
                if args.json:
                    print(json.dumps({"status": status, **receipt}, indent=2))
                else:
                    print(
                        f"aviary: hub answered {status}: "
                        f"{receipt.get('error') or receipt.get('request', {}).get('reason') or json.dumps(receipt)[:300]}",
                        file=sys.stderr,
                    )
                sys.exit(3 if status in (403, 409) else 1)
            if args.json:
                print(json.dumps(receipt, indent=2))
            else:
                print(
                    f"{receipt.get('requestId', '?')} {receipt.get('state', '?')} "
                    f"thread {receipt.get('threadId', '?')}"
                    + (f" chat {receipt['sessionId']}" if receipt.get("sessionId") else "")
                    + (" (duplicate)" if receipt.get("duplicate") else "")
                )
            if args.wait and receipt.get("requestId"):
                detail = wait_for(receipt["requestId"], args.timeout, url)
                print_request(detail, args.json)
                sys.exit(wait_exit((detail.get("request") or detail).get("state")))
            return
        if args.cmd == "reply":
            text = args.text
            if text is None and args.body_file:
                with open(args.body_file, encoding="utf-8") as handle:
                    text = handle.read().rstrip("\n")
            body = {}
            if text is not None:
                body["text"] = text
            if args.data is not None:
                try:
                    body["data"] = json.loads(args.data)
                except ValueError:
                    die("--data must be JSON")
            if args.parts is not None:
                try:
                    body["parts"] = json.loads(args.parts)
                except ValueError:
                    die("--parts must be JSON")
            if args.file:
                body["files"] = attach_specs(args.file)
            if args.artifact:
                body["artifacts"] = attach_specs(args.artifact)
            if not body:
                die("reply needs --text, --body-file, --data, --parts, --file or --artifact")
            print_request(request_json("POST", f"/a2a/requests/{args.requestId}/reply", body, url), args.json)
            return
        if args.cmd == "progress":
            body = {}
            if args.label is not None:
                body["label"] = args.label
            if args.percent is not None:
                body["percent"] = args.percent
            if args.eta is not None:
                body["etaSeconds"] = args.eta
            if args.text is not None:
                body["text"] = args.text
            request_json("POST", f"/a2a/requests/{args.requestId}/progress", body, url)
            print(f"{args.requestId} progress")
            return
        if args.cmd == "status":
            print_request(request_json("GET", f"/a2a/requests/{args.requestId}", url=url), args.json)
            return
        if args.cmd == "await":
            detail = wait_for(args.requestId, args.timeout, url)
            print_request(detail, args.json)
            # Same codes as `send --wait`.
            sys.exit(wait_exit((detail.get("request") or detail).get("state")))
            return
        if args.cmd == "sessions":
            payload = request_json("GET", "/a2a/sessions", url=url)
            if getattr(args, "json", False):
                print(json.dumps(payload, indent=2))
                return
            for session in payload.get("sessions") or []:
                purpose = f"[{session.get('purpose')}]" if session.get("purpose") else "[general]"
                state = "closed" if session.get("closed") else (session.get("status") or "idle")
                if session.get("kind") == "chat":
                    title = f"  {session['title']}" if session.get("title") else ""
                    print(f"{session.get('id')}  chat {session.get('personId') or '?'}  {purpose}{title}  {state}")
                else:
                    print(f"{session.get('id')}  {session.get('senderId') or '?'}  {purpose}  {state}")
            return
        if args.cmd == "threads":
            query = f"?limit={args.limit}" if args.limit else ""
            payload = request_json("GET", f"/a2a/threads{query}", url=url)
            if args.json:
                print(json.dumps(payload, indent=2))
            else:
                for thread in payload.get("threads") or []:
                    people = ", ".join(f"{p.get('kind')}:{p.get('id')}" for p in (thread.get("participants") or []))
                    latest = (thread.get("latestRequest") or {}).get("state") or "-"
                    meta = thread.get("metadata") if isinstance(thread.get("metadata"), dict) else {}
                    purpose = meta.get("purpose") or thread.get("title") or ""
                    print(f"{thread.get('id')}  {people}" + (f"  [{purpose}]" if purpose else "") + f"  {latest}")
            return
        if args.cmd == "cancel":
            print_request(request_json("POST", f"/a2a/requests/{args.requestId}/cancel", {}, url))
            return
        if args.cmd == "admin":
            # The hub decides, with the runtime token this client never sees, whether the agent holds
            # the tenant admin role. Bare `admin` reads the guide; otherwise a method and an /api/admin path.
            methods = ("GET", "POST", "PUT", "PATCH", "DELETE")
            method = (args.method or "GET").upper()
            if method not in methods:
                die(f"unknown admin method: {args.method}")
            path = args.path or (args.method if method == "GET" else None) or "/api/admin"
            if not re.fullmatch(r"/api/admin(?:/[A-Za-z0-9._~-]+)*/?", path) or ".." in path:
                die("an admin path starts with /api/admin")
            body = None
            if args.body_file:
                try:
                    body = json.loads(Path(args.body_file).read_text(encoding="utf-8"))
                except (OSError, ValueError) as exc:
                    die(f"--body-file must hold JSON: {exc}")
            elif args.data is not None:
                try:
                    body = json.loads(args.data)
                except ValueError:
                    die("--data must be JSON")
            request = {"method": method, "path": path}
            if body is not None:
                request["body"] = body
            payload = request_json("POST", "/a2a/admin", request, url)
            if method == "GET" and path == "/api/admin" and not args.json:
                who = payload.get("principal") if isinstance(payload.get("principal"), dict) else {}
                trust = f"agent admin ({who.get('trust', 'granted')})" if who.get("admin") else who.get("role", "?")
                print(f"{who.get('kind', '?')}:{who.get('id', '?')} — {trust}")
                for line in payload.get("may") or []:
                    print(f"may: {line}")
                for line in payload.get("mayNot") or []:
                    print(f"may not: {line}")
                for name, route in (payload.get("endpoints") or {}).items():
                    print(f"{name}: {route}")
                return
            print(json.dumps(payload, indent=2))
            return
        die(f"unknown command: {args.cmd}")
    except urllib.error.URLError as exc:
        die(str(exc))


if __name__ == "__main__":
    main()
