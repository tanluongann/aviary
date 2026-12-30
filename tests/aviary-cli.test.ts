// @vitest-environment node
// Aviary's messaging client (harness-plugin/aviary.py), run for real against a stand-in adapter: what
// it posts, and the exit codes its callers rely on. The nightly info-exchange relay reads 2 as
// "accepted, no reply yet", so nothing that is not a delivery may ever exit 2.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

const cli = fileURLToPath(new URL("../harness-plugin/aviary.py", import.meta.url));
const olderName = fileURLToPath(new URL("../harness-plugin/a2a.py", import.meta.url));
const work = mkdtempSync(join(tmpdir(), "a2a-cli-"));

type Reply = { status: number; body: unknown };
const accepted: Reply = { status: 202, body: { requestId: "req_1", state: "queued", threadId: "thr_1" } };
const directory = {
  self: { id: "fennel", profile: { id: "fennel" } },
  agents: [
    {
      id: "hazel",
      name: "Hazel",
      online: true,
      canMessage: true,
      outbound: { allowed: true, topics: [] },
      interests: { wantsFrom: { fennel: ["infra", "scheduling"] } },
      profile: { id: "hazel", role: "designer" },
    },
    { id: "dusk", name: "Dusk", online: true, canMessage: false, reason: "no_matrix_cell", profile: { id: "dusk" } },
  ],
  humans: [
    { id: "avery", name: "Avery Quinn", canMessage: true },
    { id: "someone", name: "Someone Else", canMessage: false, reason: "no_matrix_cell" },
  ],
};

let base = "";
let server: ReturnType<typeof createServer>;
let sendAnswer: Reply = accepted;
let requestState = "running";
let requestDetail: unknown;
let sessionList: unknown = { sessions: [] };
const posted: Array<{ path: string; body: any }> = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
    req.on("end", () => {
      const path = req.url ?? "/";
      const raw = Buffer.concat(chunks).toString("utf8");
      const reply = (answer: Reply) => {
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(JSON.stringify(answer.body));
      };
      if (req.method === "POST" && path === "/a2a/send") {
        posted.push({ path, body: raw ? JSON.parse(raw) : undefined });
        return reply(sendAnswer);
      }
      if (req.method === "POST" && /^\/a2a\/requests\/[^/]+\/cancel$/.test(path)) {
        posted.push({ path, body: raw ? JSON.parse(raw) : undefined });
        return reply({ status: 200, body: { request: { id: "req_1", state: "cancelled" } } });
      }
      if (req.method === "POST" && /^\/a2a\/requests\/[^/]+\/reply$/.test(path)) {
        posted.push({ path, body: raw ? JSON.parse(raw) : undefined });
        return reply({ status: 200, body: { request: { id: "req_1", state: "completed" }, messages: [] } });
      }
      if (req.method === "GET" && path === "/a2a/agents") return reply({ status: 200, body: directory });
      if (req.method === "GET" && path === "/a2a/sessions") return reply({ status: 200, body: sessionList });
      if (req.method === "GET" && /^\/a2a\/requests\/[^/]+$/.test(path)) {
        return reply({
          status: 200,
          body: requestDetail ?? { request: { id: "req_1", state: requestState }, messages: [] },
        });
      }
      reply({ status: 404, body: { error: "no such adapter route" } });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  base = `http://127.0.0.1:${(server.address() as import("node:net").AddressInfo).port}`;
});

afterAll(() => {
  server.close();
  rmSync(work, { recursive: true, force: true });
});

beforeEach(() => {
  posted.length = 0;
  sendAnswer = accepted;
  requestState = "running";
  requestDetail = undefined;
  sessionList = { sessions: [] };
});

// Async on purpose: a synchronous spawn would hold this process's event loop, and the stand-in
// adapter lives in this process.
const runClient = (file: string, ...args: string[]) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn("python3", [file, ...args], { cwd: work, env: { ...process.env, AVIARY_A2A_URL: base } });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });
const a2a = (...args: string[]) => runClient(cli, ...args);
const nodeClient = (...args: string[]) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL("../harness-plugin/aviary.mjs", import.meta.url)), ...args], {
      cwd: work,
      env: { ...process.env, AVIARY_A2A_URL: base },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
  });

describe("Aviary's messaging client", () => {
  it("answers to its older name too: as the command the nightly relay runs, and as an import", async () => {
    const relay = await runClient(olderName, "send", "maple", "a note", "--timeout", "30", "--max-chars", "0");
    expect(relay.status).toBe(0);
    expect(posted).toEqual([{ path: "/a2a/send", body: { to: "maple", text: "a note" } }]);
    // A fleet test imports a helper from the old name rather than running it.
    const imported = await new Promise<{ stdout: string; stderr: string }>((resolve) => {
      const child = spawn(
        "python3",
        [
          "-c",
          "import importlib.util, sys; s = importlib.util.spec_from_file_location('older', sys.argv[1]); m = importlib.util.module_from_spec(s); s.loader.exec_module(m); print(m.target_of('user:avery')['id'], m.wait_exit('completed'), m.wait_exit('cancelled'))",
          olderName,
        ],
        { cwd: work },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
      child.on("close", () => resolve({ stdout, stderr }));
    });
    expect(imported.stderr).toBe("");
    expect(imported.stdout.trim()).toBe("avery 0 3");
    const node = await new Promise<{ status: number | null; stdout: string }>((resolve) => {
      const child = spawn(process.execPath, [fileURLToPath(new URL("../harness-plugin/a2a.mjs", import.meta.url)), "agents"], {
        cwd: work,
        env: { ...process.env, AVIARY_A2A_URL: base },
      });
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.on("close", (status) => resolve({ status, stdout }));
    });
    expect(node.status).toBe(0);
    expect(node.stdout).toContain("self: fennel");
  });

  it("finds the adapter through .aviary.json first, and falls back to .aviary-a2a.json for an older plugin", async () => {
    // No AVIARY_A2A_URL: discovery is the only way to the adapter.
    const env = { ...process.env };
    delete env.AVIARY_A2A_URL;
    const runIn = (cwd: string, file: string, ...args: string[]) =>
      new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
        const child = spawn("python3", [file, ...args], { cwd, env });
        let stdout = "";
        let stderr = "";
        child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
        child.stderr.setEncoding("utf8").on("data", (chunk: string) => (stderr += chunk));
        child.on("close", (status) => resolve({ status, stdout, stderr }));
      });
    // The new file wins when both are there: the old one points nowhere on purpose.
    const both = join(work, "discover-both");
    mkdirSync(both, { recursive: true });
    writeFileSync(join(both, ".aviary.json"), JSON.stringify({ agent: "fennel", url: base }));
    writeFileSync(join(both, ".aviary-a2a.json"), JSON.stringify({ agent: "fennel", url: "http://127.0.0.1:1" }));
    const fresh = await runIn(both, cli, "agents");
    expect(fresh.status, fresh.stderr).toBe(0);
    expect(fresh.stdout).toContain("self: fennel");
    const nodeFresh = await new Promise<{ status: number | null; stdout: string }>((resolve) => {
      const child = spawn(process.execPath, [fileURLToPath(new URL("../harness-plugin/aviary.mjs", import.meta.url)), "agents"], { cwd: both, env });
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.on("close", (status) => resolve({ status, stdout }));
    });
    expect(nodeFresh.status).toBe(0);
    expect(nodeFresh.stdout).toContain("self: fennel");

    // A plugin that predates the rename wrote only the old file; the client still finds it.
    const oldOnly = join(work, "discover-old");
    mkdirSync(oldOnly, { recursive: true });
    writeFileSync(join(oldOnly, ".aviary-a2a.json"), JSON.stringify({ agent: "fennel", url: base }));
    const legacy = await runIn(oldOnly, cli, "agents");
    expect(legacy.status, legacy.stderr).toBe(0);
    expect(legacy.stdout).toContain("self: fennel");
    const nodeLegacy = await new Promise<{ status: number | null; stdout: string }>((resolve) => {
      const child = spawn(process.execPath, [fileURLToPath(new URL("../harness-plugin/aviary.mjs", import.meta.url)), "agents"], { cwd: oldOnly, env });
      let stdout = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => (stdout += chunk));
      child.on("close", (status) => resolve({ status, stdout }));
    });
    expect(nodeLegacy.status).toBe(0);
    expect(nodeLegacy.stdout).toContain("self: fennel");
  });

  it("sends the message whole, with the nightly relay's exact call", async () => {
    const note = `[info-exchange from fennel] ${"a shareable fact ".repeat(90)}`;
    expect(note.length).toBeGreaterThan(1200);
    const result = await a2a("send", "maple", note, "--timeout", "30", "--max-chars", "0");
    expect(result.status).toBe(0);
    expect(posted).toEqual([{ path: "/a2a/send", body: { to: "maple", text: note } }]);
    expect(result.stdout).toContain("req_1 queued thread thr_1");
  });

  it("exits 64 on a usage error, never the 2 a caller reads as a delivery", async () => {
    const result = await a2a("send", "maple", "note", "--no-such-flag", "1");
    expect(result.status).toBe(64);
    expect(result.stderr).toContain("aviary: unrecognized arguments");
    expect((await a2a("nonsense")).status).toBe(64);
    expect((await a2a("send")).status).toBe(64);
    expect(posted).toHaveLength(0);
  });

  it("refuses --from: the sender is whoever's adapter this is", async () => {
    const result = await a2a("send", "maple", "note", "--from", "fennel");
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("--from is not accepted");
    expect(posted).toHaveLength(0);
  });

  it("addresses a person as user:<id>; the hub decides whether the sender may", async () => {
    expect((await a2a("send", "user:avery", "the renders are ready")).status).toBe(0);
    expect(posted[0].body).toEqual({ to: { kind: "human", id: "avery" }, text: "the renders are ready" });
    expect((await a2a("send", "human: blair ", "hi")).status).toBe(0);
    expect(posted[1].body).toEqual({ to: { kind: "human", id: "blair" }, text: "hi" });
  });

  it("carries purpose, topics and intent in the body", async () => {
    const result = await a2a(
      "send",
      "willow",
      "render it",
      "--purpose",
      "avatar",
      "--topics",
      "design, assets",
      "--intent",
      "task",
      "--client-id",
      "ops-1",
    );
    expect(result.status).toBe(0);
    expect(posted[0].body).toEqual({
      to: "willow",
      text: "render it",
      intent: "task",
      purpose: "avatar",
      topics: ["design", "assets"],
      clientId: "ops-1",
    });
  });

  it("resolves relative --file paths from the client's cwd, so a workspace-relative path is not lost", async () => {
    mkdirSync(join(work, "reports"), { recursive: true });
    writeFileSync(join(work, "reports", "weekly.md"), "# weekly\n");
    const expected = join(realpathSync(work), "reports", "weekly.md");
    const py = await a2a("send", "maple", "see attached", "--file", "reports/weekly.md");
    expect(py.status, py.stderr).toBe(0);
    expect(posted[0].body.files).toEqual([{ path: expected }]);
    const node = await nodeClient("send", "maple", "see attached", "--file", "./reports/weekly.md");
    expect(node.status, node.stderr).toBe(0);
    expect(posted[1].body.files).toEqual([{ path: expected }]);
    // reply resolves the same way
    const replied = await a2a("reply", "req_1", "--text", "here", "--file", "reports/weekly.md");
    expect(replied.status, replied.stderr).toBe(0);
    expect(posted[2].body.files).toEqual([{ path: expected }]);
  });

  it("reply reads its text from --body-file, whole, so the shell never parses it", async () => {
    const file = join(work, "answer.md");
    const text = `Done.\n\nDusk's reply, verbatim:\n\n    Why don't scientists trust atoms? Because they make up everything!\n`;
    writeFileSync(file, text);
    const result = await a2a("reply", "req_1", "--body-file", file);
    expect(result.status).toBe(0);
    expect(posted[0]).toEqual({ path: "/a2a/requests/req_1/reply", body: { text: text.replace(/\n$/, "") } });
  });

  it("--wait exits 0 once completed, 2 while it is still running, 3 once it failed", async () => {
    requestState = "completed";
    expect((await a2a("send", "maple", "note", "--wait", "--timeout", "5")).status).toBe(0);
    requestState = "started";
    expect((await a2a("send", "maple", "note", "--wait", "--timeout", "0.2")).status).toBe(2);
    requestState = "failed";
    expect((await a2a("send", "maple", "note", "--wait", "--timeout", "0.2")).status).toBe(3);
    expect((await a2a("await", "req_1", "--timeout", "0.2")).status).toBe(3);
  });

  it("a request that was cancelled or expired ended without an answer: 3, never a still-running 2", async () => {
    requestState = "cancelled";
    expect((await a2a("await", "req_1", "--timeout", "0.2")).status).toBe(3);
    requestState = "expired";
    expect((await a2a("send", "maple", "note", "--wait", "--timeout", "0.2")).status).toBe(3);
    requestState = "delivered";
    expect((await a2a("await", "req_1", "--timeout", "0.2")).status).toBe(2);
  });

  it("sends --artifact paths as artifacts, resolved from the client's cwd, and prints fetched artifact paths", async () => {
    mkdirSync(join(work, "artifacts", "s1"), { recursive: true });
    writeFileSync(join(work, "artifacts", "s1", "weekly.html"), "<h1>Weekly</h1>");
    const expected = join(realpathSync(work), "artifacts", "s1", "weekly.html");
    const py = await a2a("send", "maple", "see artifact", "--artifact", "artifacts/s1/weekly.html");
    expect(py.status, py.stderr).toBe(0);
    expect(posted[0].body.artifacts).toEqual([{ path: expected }]);
    const node = await nodeClient("send", "maple", "see artifact", "--artifact", "./artifacts/s1/weekly.html");
    expect(node.status, node.stderr).toBe(0);
    expect(posted[1].body.artifacts).toEqual([{ path: expected }]);
    requestDetail = {
      request: { id: "req_1", state: "completed" },
      messages: [
        {
          kind: "result",
          parts: [
            { type: "artifact", title: "Weekly report", name: "weekly.html", path: "/ws/inbox/req_1/weekly.html" },
            { type: "artifact", title: "Remote", name: "remote.html", url: "https://example.test/remote.html" },
          ],
        },
      ],
    };
    expect((await a2a("status", "req_1")).stdout).toBe(
      "req_1 completed\nartifact: Weekly report -> /ws/inbox/req_1/weekly.html\nartifact: Remote (download: https://example.test/remote.html)\n",
    );
  });

  it("names where an answer's file was saved, and shows a completion that has no answer of its own", async () => {
    requestDetail = {
      request: { id: "req_1", state: "completed" },
      messages: [
        {
          kind: "result",
          parts: [
            { type: "text", text: "here it is" },
            { type: "file", name: "answer.txt", path: "/ws/inbox/req_1/answer.txt" },
            { type: "file", name: "raw.bin", url: "https://example.test/raw" },
          ],
        },
      ],
    };
    const result = await a2a("status", "req_1");
    expect(result.stdout).toBe(
      "req_1 completed\nhere it is\nfile: answer.txt -> /ws/inbox/req_1/answer.txt\nfile: raw.bin (download: https://example.test/raw)\n",
    );
    requestDetail = {
      request: { id: "req_1", state: "completed" },
      messages: [{ kind: "result", parts: [{ type: "text", text: "(completed with no answer text)" }] }],
    };
    expect((await a2a("status", "req_1")).stdout).toContain("(completed with no answer text)");
  });

  it("cancel goes to the adapter, which knows whether this agent asked or was asked", async () => {
    const result = await a2a("cancel", "req_1");
    expect(result.status).toBe(0);
    expect(posted).toEqual([{ path: "/a2a/requests/req_1/cancel", body: {} }]);
    expect(result.stdout).toContain("req_1 cancelled");
  });

  it("exits 3 when the hub refuses the send", async () => {
    sendAnswer = { status: 403, body: { error: "policy:no_matrix_cell" } };
    const result = await a2a("send", "dusk", "note", "--timeout", "30", "--max-chars", "0");
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("policy:no_matrix_cell");
  });

  it("--session names the chat for a message to a person, and is refused with a hint for an agent", async () => {
    const toChat = await a2a("send", "user:avery", "the renders are ready", "--session", "aviary-chat-1");
    expect(toChat.status).toBe(0);
    expect(posted[0].body).toEqual({
      to: { kind: "human", id: "avery" },
      text: "the renders are ready",
      sessionId: "aviary-chat-1",
    });
    // The same flag on an agent target is a mistake the client catches before anything is sent: an
    // agent chooses its own session on its side.
    posted.length = 0;
    const toAgent = await a2a("send", "maple", "note", "--session", "aviary-chat-1");
    expect(toAgent.status).toBe(1);
    expect(toAgent.stderr).toContain("an agent chooses its own session");
    expect(posted).toHaveLength(0);
    // The Node client behaves the same way.
    const nodeToChat = await nodeClient("send", "user:avery", "hello", "--session", "aviary-chat-2");
    expect(nodeToChat.status).toBe(0);
    expect(posted[0].body).toEqual({ to: { kind: "human", id: "avery" }, text: "hello", sessionId: "aviary-chat-2" });
    posted.length = 0;
    const nodeToAgent = await nodeClient("send", "maple", "note", "--session", "aviary-chat-2");
    expect(nodeToAgent.status).toBe(1);
    expect(nodeToAgent.stderr).toContain("an agent chooses its own session");
    expect(posted).toHaveLength(0);
  });

  it("names the chat a line to a person was said in, in the receipt and in a read", async () => {
    sendAnswer = {
      status: 202,
      body: { requestId: "req_9", state: "queued", threadId: "thr_9", sessionId: "aviary-chat-9" },
    };
    const sent = await a2a("send", "user:avery", "said so");
    expect(sent.status).toBe(0);
    expect(sent.stdout).toBe("req_9 queued thread thr_9 chat aviary-chat-9\n");
    const nodeSent = await nodeClient("send", "user:avery", "said so");
    expect(nodeSent.status).toBe(0);
    expect(nodeSent.stdout).toBe("req_9 queued thread thr_9 chat aviary-chat-9\n");

    requestDetail = {
      request: { id: "req_9", state: "completed", sessionId: "aviary-chat-9" },
      messages: [],
    };
    const read = await a2a("status", "req_9");
    expect(read.stdout).toBe("req_9 completed\nchat aviary-chat-9\n");
    const nodeRead = await nodeClient("status", "req_9");
    expect(nodeRead.stdout).toBe("req_9 completed\nchat aviary-chat-9\n");
    // A request to an agent has no chat line, and reads exactly as before.
    requestDetail = { request: { id: "req_1", state: "completed" }, messages: [] };
    expect((await a2a("status", "req_1")).stdout).toBe("req_1 completed\n");
  });

  it("sessions lists chats beside pair sessions, and keeps a pair line as it was", async () => {
    sessionList = {
      sessions: [
        {
          id: "aviary-chat-1",
          kind: "chat",
          personId: "avery",
          purpose: "weekly digest",
          title: "Weekly digest",
          closed: false,
          status: "idle",
          lastUsedAt: "2026-12-19T10:00:00.000Z",
        },
        {
          id: "aviary-chat-2",
          kind: "chat",
          purpose: "",
          title: "Lunch",
          closed: false,
          status: "idle",
          lastUsedAt: "2026-12-19T09:00:00.000Z",
        },
        {
          id: "a2a-dusk-fennel-avatar",
          kind: "pair",
          senderId: "dusk",
          purpose: "avatar",
          closed: false,
          status: "idle",
          lastUsedAt: "2026-12-19T08:00:00.000Z",
        },
        {
          id: "a2a-dusk-fennel",
          senderId: "dusk",
          purpose: "",
          closed: true,
          status: "idle",
        },
      ],
    };
    const listed = await a2a("sessions");
    expect(listed.status).toBe(0);
    expect(listed.stdout).toBe(
      [
        "aviary-chat-1  chat avery  [weekly digest]  Weekly digest  idle",
        "aviary-chat-2  chat ?  [general]  Lunch  idle",
        "a2a-dusk-fennel-avatar  dusk  [avatar]  idle",
        "a2a-dusk-fennel  dusk  [general]  closed",
      ].join("\n") + "\n",
    );
    const nodeListed = await nodeClient("sessions");
    expect(nodeListed.status).toBe(0);
    expect(nodeListed.stdout).toBe(listed.stdout);
  });

  it("agents lists each peer with its talk state and what it wants from you", async () => {
    const result = await a2a("agents");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("self: fennel");
    expect(result.stdout).toContain("hazel (Hazel) — talk: yes · wants from you: infra, scheduling · role: designer");
    expect(result.stdout).toContain("dusk (Dusk) — talk: no (no_matrix_cell)");
    expect(result.stdout).toContain("avery (Avery Quinn) — human, talk: yes");
    expect(result.stdout).not.toContain("Someone Else");
  });
});
