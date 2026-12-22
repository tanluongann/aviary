// @vitest-environment node
// The real bridge + communication hub, with a fake plugin over the loopback legacy door: runtime
// token identity, policy, delivery, lifecycle reporting, idempotency, human send and admin policy.
// This is the same path production uses through the runtime-channel adapter.

import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { issueToken } from "../server/runtime-tokens.mjs";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as import("node:net").AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("the Aviary communication hub through the bridge", () => {
  it("delivers a request, records the lifecycle, dedupes retries and authorizes by policy", async () => {
    const root = mkdtempSync(join(tmpdir(), "aviary-a2a-bridge-"));
    const port = await freePort();
    const received: any[] = [];
    // What the fake plugin was asked to say to a person, and whether it knows that door at all.
    const saidTo: any[] = [];
    let pluginKnowsPeople = true;
    const plugin = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      req.on("end", () => {
        if (req.url === "/describe") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              contract: 1,
              agent: "willow",
              runtime: { id: "dsh-willow", kind: "dsh", instance: "willow" },
              capabilities: ["sessions", "a2a"],
              routes: { a2aRequests: "POST /a2a/requests" },
            }),
          );
          return;
        }
        if (req.url === "/sessions") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end("[]");
          return;
        }
        if (req.url === "/a2a/requests") {
          received.push(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
          res.writeHead(202, { "content-type": "application/json" });
          res.end(JSON.stringify({ accepted: true, state: "delivered" }));
          return;
        }
        if (req.url === "/a2a/to-person") {
          if (!pluginKnowsPeople) {
            res.writeHead(404);
            res.end();
            return;
          }
          const sent = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
          saidTo.push(sent);
          res.writeHead(202, { "content-type": "application/json" });
          res.end(JSON.stringify({ accepted: true, sessionId: sent.sessionId ?? "aviary_chat_1" }));
          return;
        }
        res.writeHead(404);
        res.end();
      });
    });
    await new Promise<void>((resolve) => plugin.listen(0, "127.0.0.1", () => resolve()));
    const pluginPort = (plugin.address() as import("node:net").AddressInfo).port;

    const fleetPath = join(root, "fleet.json");
    writeFileSync(
      fleetPath,
      JSON.stringify({
        dsh: [
          { id: "dusk", name: "Dusk", hue: 200, host: "localhost", plugin: 1 },
          { id: "willow", name: "Willow", hue: 260, host: "localhost", plugin: pluginPort },
        ],
        other: [],
      }),
    );
    const tokensPath = join(root, "tokens.json");
    // Deployment admin tokens: the environment names token hashes, never the tokens. The second
    // one tries to take the id of a real agent, which must get it nowhere.
    const opsToken = `avr_${randomBytes(24).toString("base64url")}`;
    const shadowToken = `avr_${randomBytes(24).toString("base64url")}`;
    const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
    const dusk = issueToken({ agent: "dusk", runtime: "dsh-dusk", path: tokensPath });
    const willow = issueToken({ agent: "willow", runtime: "dsh-willow", path: tokensPath });
    const policyPath = join(root, "policy.json");
    const policy = {
      version: 1,
      enabled: true,
      owner: "avery",
      sharingMatrix: {
        owner: "avery",
        never_share: ["health"],
        cells: [
          { from_agent: "dusk", to: { user: "avery", agent: "willow" } },
          { from_agent: "partner", to: { user: "avery", agent: "willow" } },
          { from_agent: "dusk", to: { user: "avery" } },
          { from_agent: "willow", to: { user: "avery" } },
          { from_user: "avery", to: { user: "avery", agent: "willow" } },
        ],
      },
      interests: { willow: { wants: ["design", "avatars"] } },
      externalPeers: [
        {
          id: "partner",
          tokenHash: createHash("sha256").update("partner-secret").digest("hex"),
          enabled: true,
        },
      ],
    };
    writeFileSync(policyPath, JSON.stringify(policy));

    const child = spawn(process.execPath, [join(process.cwd(), "server/app.mjs"), String(port)], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "test",
        AVIARY_FLEET: fleetPath,
        AVIARY_AUTH: "off",
        AVIARY_BOOTSTRAP_ADMIN_ID: "avery",
        AVIARY_BOOTSTRAP_ADMIN_NAME: "Avery",
        AVIARY_ROSTER: join(root, "roster.json"),
        AVIARY_HOST: "127.0.0.1",
        AVIARY_PUBLIC_URL: `http://127.0.0.1:${port}`,
        AVIARY_CONTROL_PLANE: join(root, "control-plane.json"),
        AVIARY_AUDIT: join(root, "audit.jsonl"),
        AVIARY_EVENTS_DB: join(root, "events.db"),
        AVIARY_A2A_DB: join(root, "a2a.db"),
        AVIARY_A2A_POLICY: policyPath,
        AVIARY_RUNTIME_TOKENS: tokensPath,
        AVIARY_ADMIN_TOKENS: `ops=${sha256(opsToken)},dusk=${sha256(shadowToken)}`,
        AVIARY_OBJECTS_DB: join(root, "objects.db"),
        AVIARY_OBJECTS_DIR: join(root, "objects"),
        AVIARY_PREFS: join(root, "preferences.json"),
        AVIARY_NOTES: join(root, "notes.json"),
        AVIARY_AVATARS: join(root, "avatars"),
        AVIARY_PUSH_FILE: join(root, "push.json"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let logs = "";
    child.stdout.on("data", (chunk) => (logs += chunk));
    child.stderr.on("data", (chunk) => (logs += chunk));
    const api = async (method: string, path: string, body?: unknown, token?: string) => {
      const response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        headers: {
          ...(body !== undefined ? { "content-type": "application/json" } : {}),
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      const type = response.headers.get("content-type") ?? "";
      return { status: response.status, body: type.includes("json") ? await response.json() : await response.text() };
    };
    try {
      for (let attempt = 0; attempt < 80; attempt += 1) {
        try {
          if ((await fetch(`http://127.0.0.1:${port}/healthz`)).ok) break;
        } catch {
          /* bridge is still booting */
        }
        await wait(50);
      }
      const sent = await api(
        "POST",
        "/api/a2a/runtime/messages",
        { to: "willow", text: "smoke hello", clientId: "smoke-1" },
        dusk.token,
      );
      expect(sent.status, logs).toBe(202);
      const requestId = sent.body.requestId;
      expect(sent.body).toMatchObject({ state: "queued", duplicate: false });
      expect(requestId).toMatch(/^req_/);

      for (let attempt = 0; attempt < 40; attempt += 1) {
        const got = await api("GET", `/api/a2a/runtime/requests/${encodeURIComponent(requestId)}`, undefined, dusk.token);
        if (got.body.request?.state === "delivered") break;
        await wait(100);
      }
      const delivered = await api("GET", `/api/a2a/runtime/requests/${encodeURIComponent(requestId)}`, undefined, dusk.token);
      expect(delivered.status).toBe(200);
      expect(delivered.body.request).toMatchObject({ state: "delivered", requester: { kind: "agent", id: "dusk" } });
      expect(received).toHaveLength(1);
      expect(received[0].request.id).toBe(requestId);
      expect(received[0].message.parts[0].text).toBe("smoke hello");

      const completed = await api(
        "POST",
        `/api/a2a/runtime/requests/${encodeURIComponent(requestId)}/state`,
        { state: "completed", provenance: "explicit", result: { text: "smoke result" } },
        willow.token,
      );
      expect(completed.status).toBe(200);
      expect(completed.body.request).toMatchObject({ state: "completed", provenance: "explicit" });
      const final = await api("GET", `/api/a2a/runtime/requests/${encodeURIComponent(requestId)}`, undefined, dusk.token);
      expect(final.body.request.state).toBe("completed");
      expect(final.body.messages.map((m: any) => m.kind)).toContain("result");

      const duplicate = await api(
        "POST",
        "/api/a2a/runtime/messages",
        { to: "willow", text: "smoke hello", clientId: "smoke-1" },
        dusk.token,
      );
      expect(duplicate.status).toBe(200);
      expect(duplicate.body.duplicate).toBe(true);
      expect(duplicate.body.requestId).toBe(requestId);

      const denied = await api(
        "POST",
        "/api/a2a/runtime/messages",
        { to: "dusk", text: "no cell" },
        willow.token,
      );
      expect(denied.status).toBe(403);
      expect(denied.body.request).toMatchObject({ state: "rejected", reason: "policy:no_matrix_cell" });

      const noToken = await api("GET", "/api/a2a/runtime/threads");
      expect(noToken.status).toBe(401);

      const threads = await api("GET", "/api/a2a/threads");
      expect(threads.status).toBe(200);
      expect(threads.body.threads.some((thread: any) => thread.id === sent.body.threadId)).toBe(true);

      // An admin can read one agent's threads for its page: every hub thread the agent takes part
      // in, with detail opening the messages; a non-participant agent sees no such thread.
      const willowThreads = await api("GET", "/api/admin/a2a/agents/willow/threads");
      expect(willowThreads.status, logs).toBe(200);
      expect(willowThreads.body.threads.some((thread: any) => thread.id === sent.body.threadId)).toBe(true);
      expect(willowThreads.body.threads.every((thread: any) =>
        thread.participants.some((participant: any) => participant.kind === "agent" && participant.id === "willow"),
      )).toBe(true);
      const duskThreads = await api("GET", "/api/admin/a2a/agents/dusk/threads");
      expect(duskThreads.status, logs).toBe(200);
      expect(duskThreads.body.threads.some((thread: any) => thread.id === sent.body.threadId)).toBe(true);
      const willowThread = await api("GET", `/api/admin/a2a/agents/willow/threads/${encodeURIComponent(sent.body.threadId)}`);
      expect(willowThread.status, logs).toBe(200);
      expect(willowThread.body.messages[0].parts[0].text).toBe("smoke hello");
      expect(willowThread.body.messages.some((message: any) => message.kind === "result")).toBe(true);
      // Both participants read it through their own scope; an unknown agent is 404 and an agent
      // token is refused (this is an admin read).
      expect((await api("GET", `/api/admin/a2a/agents/dusk/threads/${encodeURIComponent(sent.body.threadId)}`)).status).toBe(200);
      expect((await api("GET", "/api/admin/a2a/agents/nobody/threads")).status).toBe(404);
      expect((await api("GET", "/api/admin/a2a/agents/dusk/threads", undefined, willow.token)).status).toBe(403);

      const human = await api("POST", "/api/a2a/messages", { to: "willow", text: "from the operator" });
      expect(human.status, logs).toBe(202);
      expect(human.body.request?.requester).toMatchObject({ kind: "human" });
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (received.some((payload) => payload.message?.parts?.[0]?.text === "from the operator")) break;
        await wait(100);
      }
      expect(received.some((payload) => payload.message?.parts?.[0]?.text === "from the operator")).toBe(true);
      // An agent outside that thread gets neither a row for it nor its detail.
      const duskOutsider = await api("GET", "/api/admin/a2a/agents/dusk/threads");
      expect(duskOutsider.body.threads.some((thread: any) => thread.id === human.body.threadId)).toBe(false);
      expect((await api("GET", `/api/admin/a2a/agents/dusk/threads/${encodeURIComponent(human.body.threadId)}`)).status).toBe(404);

      const policyRead = await api("GET", "/api/admin/a2a/policy");
      expect(policyRead.status).toBe(200);
      expect(policyRead.body.policy).toMatchObject({ enabled: true });
      const policyBad = await api("PUT", "/api/admin/a2a/policy", {
        enabled: true,
        sharingMatrix: { cells: [{ from_agent: "x" }] },
      });
      expect(policyBad.status).toBe(400);

      // Standard A2A edge: AgentCard discovery, bearer peer auth, JSON-RPC message/send and tasks/get.
      const card = await api("GET", "/api/a2a/edge/willow/.well-known/agent-card.json");
      expect(card.status).toBe(200);
      expect(card.body).toMatchObject({
        name: "Willow",
        supportedInterfaces: [{ url: `http://127.0.0.1:${port}/api/a2a/edge/willow`, protocolBinding: "JSONRPC" }],
        capabilities: { streaming: false, pushNotifications: false },
        securitySchemes: { bearer: { httpAuthSecurityScheme: { scheme: "bearer" } } },
      });
      const noPeer = await api("POST", "/a2a/willow", { jsonrpc: "2.0", id: 1, method: "message/send", params: {} });
      expect(noPeer.status).toBe(401);
      const stdMessage = {
        jsonrpc: "2.0",
        id: 1,
        method: "message/send",
        params: {
          message: {
            messageId: "external-msg-1",
            role: "ROLE_AGENT",
            parts: [{ text: "hello from the partner" }],
          },
        },
      };
      const sentStd = await api("POST", "/api/a2a/edge/willow", stdMessage, "partner-secret");
      expect(sentStd.status).toBe(200);
      expect(sentStd.body.jsonrpc).toBe("2.0");
      expect(sentStd.body.result).toMatchObject({
        id: expect.stringMatching(/^req_/),
        status: { state: "TASK_STATE_SUBMITTED" },
      });
      const stdRequestId = sentStd.body.result.id;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (received.some((payload) => payload.request?.requester?.id === "partner")) break;
        await wait(100);
      }
      expect(received.some((payload) => payload.request?.requester?.id === "partner")).toBe(true);
      const duplicateStd = await api("POST", "/a2a/willow", stdMessage, "partner-secret");
      expect(duplicateStd.body.result.id).toBe(stdRequestId);
      await api(
        "POST",
        `/api/a2a/runtime/requests/${encodeURIComponent(stdRequestId)}/state`,
        { state: "completed", provenance: "explicit", result: { text: "partner answer" } },
        willow.token,
      );
      const taskGet = await api(
        "POST",
        "/a2a/willow",
        { jsonrpc: "2.0", id: 2, method: "tasks/get", params: { id: stdRequestId } },
        "partner-secret",
      );
      expect(taskGet.body.result).toMatchObject({
        id: stdRequestId,
        status: { state: "TASK_STATE_COMPLETED", message: { role: "ROLE_AGENT", parts: [{ text: "partner answer" }] } },
        artifacts: [expect.objectContaining({ parts: [{ text: "partner answer" }] })],
      });
      const otherPeerTask = await api(
        "POST",
        "/a2a/willow",
        { jsonrpc: "2.0", id: 3, method: "tasks/get", params: { id: stdRequestId } },
        "wrong-token",
      );
      expect(otherPeerTask.status).toBe(401);
      const unknownMethod = await api(
        "POST",
        "/a2a/willow",
        { jsonrpc: "2.0", id: 4, method: "message/stream", params: {} },
        "partner-secret",
      );
      expect(unknownMethod.body.error).toMatchObject({ code: -32601 });

      // Agent-facing directory: allowed peers, interests, roster profile and admin matrix.
      const directory = await api("GET", "/api/a2a/runtime/directory", undefined, dusk.token);
      expect(directory.status).toBe(200);
      expect(directory.body.self).toMatchObject({ id: "dusk" });
      const willowRow = directory.body.agents.find((agent: any) => agent.id === "willow");
      expect(willowRow).toMatchObject({
        id: "willow",
        canMessage: true,
        outbound: { allowed: true },
        interests: { wants: ["design", "avatars"] },
      });
      expect(willowRow).toMatchObject({ online: true });
      expect(directory.body.humans.find((human: any) => human.id === "avery")).toMatchObject({ canMessage: true });

      const consoleData = await api("GET", "/api/admin/a2a/console");
      expect(consoleData.status).toBe(200);
      expect(consoleData.body.agents.map((agent: any) => agent.id)).toEqual(expect.arrayContaining(["dusk", "willow"]));
      // A legacy loopback plugin that answers its probe is online, the same as a channel one.
      expect(consoleData.body.agents.find((agent: any) => agent.id === "willow")?.online).toBe(true);
      expect(consoleData.body.agents.find((agent: any) => agent.id === "dusk")?.online).toBe(false);
      const matrixPair = consoleData.body.matrix.rows
        .find((row: any) => row.from === "dusk")
        .cells.find((cell: any) => cell.to === "willow");
      expect(matrixPair).toMatchObject({ canMessage: true, outbound: { allowed: true } });
      expect(consoleData.body.humans.map((human: any) => human.id)).toContain("avery");
      const humanPair = consoleData.body.matrix.rows
        .find((row: any) => row.from === "avery" && row.fromKind === "human")
        .cells.find((cell: any) => cell.to === "willow" && cell.toKind === "agent");
      expect(humanPair).toMatchObject({ canMessage: true, outbound: { allowed: true } });

      const patched = await api("PATCH", "/api/admin/a2a/roster/willow", {
        role: "media and design agent",
        introduction: "Makes images, video and stories for the fleet.",
        skills: ["comfyui-image-generation", "avatar-video"],
        expertise: ["image generation", "video loops"],
      });
      expect(patched.status).toBe(200);
      expect(patched.body.profile).toMatchObject({
        id: "willow",
        role: "media and design agent",
        skills: ["comfyui-image-generation", "avatar-video"],
      });
      const directoryAfter = await api("GET", "/api/a2a/runtime/directory", undefined, dusk.token);
      expect(directoryAfter.body.agents.find((agent: any) => agent.id === "willow").profile).toMatchObject({
        role: "media and design agent",
        introduction: "Makes images, video and stories for the fleet.",
        expertise: ["image generation", "video loops"],
      });
      const cardAfter = await api("GET", "/a2a/willow/.well-known/agent-card.json");
      expect(cardAfter.body).toMatchObject({
        description: "Makes images, video and stories for the fleet.",
        skills: expect.arrayContaining([expect.objectContaining({ id: "avatar-video" })]),
      });

      // Agent file upload → object ref in a message → signed URL in the delivered payload.
      const bytes = Buffer.from("hello files");
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      const ticket = await api(
        "POST",
        "/api/a2a/runtime/uploads",
        { name: "notes.txt", mime: "text/plain", size: bytes.length, sha256 },
        dusk.token,
      );
      expect(ticket.status).toBe(201);
      expect(ticket.body.upload.url).toMatch(/^\/api\/a2a\/runtime\/uploads\//);
      const put = await fetch(`http://127.0.0.1:${port}${ticket.body.upload.url}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${dusk.token}`, "content-type": "text/plain" },
        body: bytes,
      });
      expect(put.status).toBe(200);
      const done = await api("POST", `/api/a2a/runtime/uploads/${ticket.body.id}/complete`, {}, dusk.token);
      expect(done.status).toBe(200);
      expect(done.body).toMatchObject({ objectId: done.body.id, sha256 });
      const sentFile = await api(
        "POST",
        "/api/a2a/runtime/messages",
        {
          to: "willow",
          text: "see attached",
          files: [{ objectId: done.body.objectId, name: "notes.txt", mime: "text/plain" }],
        },
        dusk.token,
      );
      expect(sentFile.status).toBe(202);
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (received.some((payload) => payload.message?.parts?.some((part: any) => part.type === "file" && part.objectId === done.body.objectId && part.url))) break;
        await wait(100);
      }
      const fileDelivery = received.find((payload) =>
        payload.message?.parts?.some((part: any) => part.type === "file" && part.objectId === done.body.objectId),
      );
      expect(fileDelivery.message.parts.find((part: any) => part.type === "file")).toMatchObject({
        objectId: done.body.objectId,
        name: "notes.txt",
        url: expect.stringMatching(/^http:\/\/127\.0\.0\.1:/),
      });

      // An answer that carries a file: whoever may read the request gets a URL that opens, on every
      // door — the agent's, the person's and the standard edge. The bytes need no credential beyond
      // the signed URL, and someone outside the thread still sees nothing.
      const answerBytes = Buffer.from("the answer file");
      const answerTicket = await api(
        "POST",
        "/api/a2a/runtime/uploads",
        {
          name: "answer.txt",
          mime: "text/plain",
          size: answerBytes.length,
          sha256: createHash("sha256").update(answerBytes).digest("hex"),
        },
        willow.token,
      );
      await fetch(`http://127.0.0.1:${port}${answerTicket.body.upload.url}`, {
        method: "PUT",
        headers: { authorization: `Bearer ${willow.token}`, "content-type": "text/plain" },
        body: answerBytes,
      });
      const answerDone = await api("POST", `/api/a2a/runtime/uploads/${answerTicket.body.id}/complete`, {}, willow.token);
      const answerFile = { objectId: answerDone.body.objectId, name: "answer.txt", mime: "text/plain" };
      const answered = await api(
        "POST",
        `/api/a2a/runtime/requests/${sentFile.body.requestId}/state`,
        { state: "completed", provenance: "explicit", result: { text: "here it is", files: [answerFile] } },
        willow.token,
      );
      expect(answered.status, logs).toBe(200);
      const resultFileOf = (detail: any, requestId: string) =>
        detail.messages
          .find((message: any) => message.kind === "result" && message.requestId === requestId)
          .parts.find((part: any) => part.type === "file");
      for (const read of [
        await api("GET", `/api/a2a/runtime/requests/${sentFile.body.requestId}`, undefined, dusk.token),
        await api("GET", `/api/a2a/runtime/threads/${sentFile.body.threadId}`, undefined, dusk.token),
        await api("GET", `/api/a2a/requests/${sentFile.body.requestId}`),
        await api("GET", `/api/a2a/threads/${sentFile.body.threadId}`),
        await api("GET", `/api/admin/a2a/agents/dusk/threads/${sentFile.body.threadId}`),
      ]) {
        expect(read.status).toBe(200);
        expect(resultFileOf(read.body, sentFile.body.requestId).url).toMatch(/^http:\/\/127\.0\.0\.1:/);
        expect(await (await fetch(resultFileOf(read.body, sentFile.body.requestId).url)).text()).toBe("the answer file");
      }
      expect((await api("GET", `/api/a2a/runtime/requests/${sentFile.body.requestId}`, undefined, opsToken)).status).toBe(404);

      // The standard edge: taken by the target but not begun is SUBMITTED (WORKING is `started`), an
      // answer's file is an artifact the peer can open, and tasks/cancel is the same cancel.
      const partnerMessage = (id: number, messageId: string, text: string) => ({
        jsonrpc: "2.0",
        id,
        method: "message/send",
        params: { message: { messageId, role: "ROLE_AGENT", parts: [{ text }] } },
      });
      const fileTaskId = (
        await api("POST", "/a2a/willow", partnerMessage(5, "external-msg-2", "send me a file"), "partner-secret")
      ).body.result.id;
      for (let attempt = 0; attempt < 40 && !received.some((payload) => payload.request?.id === fileTaskId); attempt += 1) {
        await wait(100);
      }
      const takenNotBegun = await api(
        "POST",
        "/a2a/willow",
        { jsonrpc: "2.0", id: 6, method: "tasks/get", params: { id: fileTaskId } },
        "partner-secret",
      );
      expect(takenNotBegun.body.result.status.state).toBe("TASK_STATE_SUBMITTED");
      await api(
        "POST",
        `/api/a2a/runtime/requests/${fileTaskId}/state`,
        // The file and no text: the natural answer to "send me a file".
        { state: "completed", provenance: "explicit", result: { files: [answerFile] } },
        willow.token,
      );
      const fileTask = await api(
        "POST",
        "/a2a/willow",
        { jsonrpc: "2.0", id: 7, method: "tasks/get", params: { id: fileTaskId } },
        "partner-secret",
      );
      const fileArtifact = fileTask.body.result.artifacts.find((artifact: any) => artifact.name === "answer.txt");
      expect(fileTask.body.result.artifacts).toHaveLength(1);
      expect(fileTask.body.result.status.message.parts).toEqual([expect.objectContaining({ file: expect.objectContaining({ mimeType: "text/plain" }) })]);
      expect(fileArtifact.parts[0].file.uri).toMatch(/^http:\/\/127\.0\.0\.1:/);
      expect(await (await fetch(fileArtifact.parts[0].file.uri)).text()).toBe("the answer file");

      // Cancel is one mechanism on every door: the requester withdraws, the target gives up, nobody
      // else and only while the request is open. It does not reach work already queued on the
      // target — a late answer is refused instead of overwriting the final state.
      const toCancel = await api(
        "POST",
        "/api/a2a/runtime/messages",
        { to: "willow", text: "never mind", clientId: "cancel-1" },
        dusk.token,
      );
      expect(
        (await api("POST", `/api/a2a/runtime/requests/${toCancel.body.requestId}/cancel`, {}, opsToken)).status,
      ).toBe(404);
      expect((await api("GET", `/api/a2a/runtime/requests/${toCancel.body.requestId}/cancel`, undefined, dusk.token)).status).toBe(405);
      const withdrawn = await api(
        "POST",
        `/api/a2a/runtime/requests/${toCancel.body.requestId}/cancel`,
        { reason: "not needed" },
        dusk.token,
      );
      expect(withdrawn.status).toBe(200);
      expect(withdrawn.body.request).toMatchObject({ state: "cancelled", stateSource: "hub", reason: "not needed" });
      expect(
        (
          await api(
            "POST",
            `/api/a2a/runtime/requests/${toCancel.body.requestId}/state`,
            { state: "completed", result: "too late" },
            willow.token,
          )
        ).status,
      ).toBe(409);
      const toRefuse = await api(
        "POST",
        "/api/a2a/runtime/messages",
        { to: "willow", text: "decline this", clientId: "decline-1" },
        dusk.token,
      );
      const givenUp = await api("POST", `/api/a2a/runtime/requests/${toRefuse.body.requestId}/cancel`, {}, willow.token);
      expect(givenUp.body.request).toMatchObject({ state: "cancelled", stateSource: "plugin", reason: "cancelled_by_target" });

      // A person withdraws their own request on the person's door. The approve/deny door for a
      // held request is gone: nothing has been able to put a request on hold.
      const humanAsk = await api("POST", "/api/a2a/messages", { to: "willow", text: "cancel this one" });
      expect(humanAsk.status).toBe(202);
      const humanCancel = await api("POST", `/api/a2a/requests/${humanAsk.body.requestId}/cancel`, {});
      expect(humanCancel.body.request).toMatchObject({
        state: "cancelled",
        requester: { kind: "human", id: "avery" },
        reason: "cancelled_by_requester",
      });
      expect(
        readFileSync(join(root, "audit.jsonl"), "utf8"),
      ).toContain('"action":"a2a.cancel"');
      expect((await api("POST", `/api/a2a/requests/${humanAsk.body.requestId}/decide`, { decision: "approve" })).status).toBe(404);

      // …and the standard edge cancels a task the same way.
      const stdToCancel = await api("POST", "/a2a/willow", partnerMessage(8, "external-msg-3", "cancel me"), "partner-secret");
      const cancelCall = { jsonrpc: "2.0", method: "tasks/cancel", params: { id: stdToCancel.body.result.id } };
      expect((await api("POST", "/a2a/willow", { ...cancelCall, id: 9 }, "partner-secret")).body.result.status.state).toBe(
        "TASK_STATE_CANCELED",
      );
      // a task that already ended is returned as it stands; another agent's task does not exist here
      expect((await api("POST", "/a2a/willow", { ...cancelCall, id: 10 }, "partner-secret")).body.result.status.state).toBe(
        "TASK_STATE_CANCELED",
      );
      const notMine = await api(
        "POST",
        "/a2a/willow",
        { jsonrpc: "2.0", id: 11, method: "tasks/cancel", params: { id: sentFile.body.requestId } },
        "partner-secret",
      );
      expect(notMine.body.error.code).toBe(-32001);

      // An agent's line to a person goes back to the agent's own plugin, which says it in a chat. The
      // request is complete once the chat has it, and the next line in that thread names that chat.
      const line = (text: string) =>
        api("POST", "/api/a2a/runtime/messages", { to: { kind: "human", id: "avery" }, text }, willow.token);
      const requestFor = async (id: string) =>
        (await api("GET", `/api/a2a/runtime/requests/${encodeURIComponent(id)}`, undefined, willow.token)).body.request;
      const settled = async (id: string) => {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          const request = await requestFor(id);
          if (["completed", "failed", "cancelled", "expired", "rejected"].includes(request?.state)) return request;
          await wait(100);
        }
        throw new Error(`request ${id} never ended: ${JSON.stringify(await requestFor(id))}\n${logs}`);
      };
      const toHuman = await line("a note for the operator");
      expect(toHuman.status, logs).toBe(202);
      expect(toHuman.body.request).toMatchObject({ state: "queued", target: { kind: "human", id: "avery" } });
      expect(await settled(toHuman.body.requestId)).toMatchObject({ state: "completed", stateSource: "plugin", sessionId: "aviary_chat_1" });
      expect(saidTo).toHaveLength(1);
      expect(saidTo[0].request.target).toEqual({ kind: "human", id: "avery" });
      expect(saidTo[0].message.parts[0].text).toBe("a note for the operator");
      expect(saidTo[0].sessionId).toBeUndefined();
      const threadsAfterHuman = await api("GET", "/api/a2a/threads");
      expect(threadsAfterHuman.body.threads.some((thread: any) => thread.id === toHuman.body.threadId)).toBe(true);
      const nextLine = await line("another note");
      expect(nextLine.body.threadId).toBe(toHuman.body.threadId);
      expect(await settled(nextLine.body.requestId)).toMatchObject({ state: "completed", sessionId: "aviary_chat_1" });
      expect(saidTo[1].sessionId).toBe("aviary_chat_1");
      // A line may name its chat; the receipt names it back and the plugin is asked to say it there.
      const named = await api(
        "POST",
        "/api/a2a/runtime/messages",
        { to: { kind: "human", id: "avery" }, text: "in the named chat", sessionId: "aviary_named" },
        willow.token,
      );
      expect(named.status, logs).toBe(202);
      expect(named.body).toMatchObject({ state: "queued", sessionId: "aviary_named" });
      expect(await settled(named.body.requestId)).toMatchObject({ state: "completed", sessionId: "aviary_named" });
      expect(saidTo[2].sessionId).toBe("aviary_named");
      // And the binding moved with it: the next line with no chat named goes there too.
      const afterNamed = await line("after the named chat");
      expect(await settled(afterNamed.body.requestId)).toMatchObject({ state: "completed", sessionId: "aviary_named" });
      expect(saidTo[3].sessionId).toBe("aviary_named");
      // An agent's session is chosen on its side: naming one for an agent is refused.
      const namedAgent = await api(
        "POST",
        "/api/a2a/runtime/messages",
        { to: "willow", text: "x", sessionId: "aviary_named" },
        dusk.token,
      );
      expect(namedAgent.status).toBe(400);
      expect(namedAgent.body.error).toMatch(/only for a message to a person/);
      // The person's thread holds the lines and nothing open: their reply is their next turn in the chat.
      const thread = await api("GET", `/api/a2a/threads/${encodeURIComponent(toHuman.body.threadId)}`);
      // (The person's own earlier messages to this agent are in the same thread.)
      expect(thread.body.messages.filter((message: any) => message.sender.id === "willow").map((message: any) => message.kind)).toEqual([
        "request",
        "request",
        "request",
        "request",
      ]);
      expect(thread.body.requests.filter((request: any) => request.requester.id === "willow").map((request: any) => request.state)).toEqual([
        "completed",
        "completed",
        "completed",
        "completed",
      ]);

      // A plugin from before a line could be said to a person has no door for it. The sender is told
      // that, not left believing the person heard it.
      pluginKnowsPeople = false;
      const toOldPlugin = await line("to a plugin that cannot say it");
      expect(await settled(toOldPlugin.body.requestId)).toMatchObject({
        state: "failed",
        error: expect.stringContaining("predates messages to people"),
      });
      pluginKnowsPeople = true;

      // A line to a person is text: a chat cannot show a file.
      const withFile = await api(
        "POST",
        "/api/a2a/runtime/messages",
        { to: { kind: "human", id: "avery" }, text: "see attached", files: [{ objectId: "obj_none", name: "report.pdf" }] },
        willow.token,
      );
      expect(withFile.status).toBe(400);
      expect(withFile.body.error).toMatch(/text only/);

      // The person has to be able to read the agent. The directory and the matrix say so before anyone
      // tries, and the refusal names what to fix.
      expect((await api("POST", "/api/admin/people", { id: "dana", name: "Dana" })).status).toBe(201);
      const danaCell = await api(
        "PATCH",
        "/api/admin/a2a/policy",
        { cell: { from: "dusk", to: { kind: "human", id: "dana" }, access: true } },
        opsToken,
      );
      expect(danaCell.status, logs).toBe(200);
      const forDusk = await api("GET", "/api/a2a/runtime/directory", undefined, dusk.token);
      expect(forDusk.body.humans.find((human: any) => human.id === "dana")).toMatchObject({ canMessage: false, reason: "no_read_grant" });
      const matrixAfter = await api("GET", "/api/admin/a2a/console");
      expect(
        matrixAfter.body.matrix.rows.find((row: any) => row.from === "dusk").cells.find((cell: any) => cell.to === "dana"),
      ).toMatchObject({ outbound: { allowed: true }, canMessage: false, reason: "no_read_grant" });
      const refused = await api("POST", "/api/a2a/runtime/messages", { to: { kind: "human", id: "dana" }, text: "hello dana" }, dusk.token);
      expect(refused.status).toBe(403);
      expect(refused.body.error).toMatch(/dana cannot read dusk.*grant them access to the agent under Users/);
      expect(refused.body.request).toMatchObject({ state: "rejected", reason: "no_read_grant" });
      // Once the person can read the agent, the same line is queued for the agent's plugin.
      expect((await api("PUT", "/api/admin/agents/dusk/grants/dana", { caps: ["read"] })).status).toBe(200);
      const allowed = await api("POST", "/api/a2a/runtime/messages", { to: { kind: "human", id: "dana" }, text: "hello dana" }, dusk.token);
      expect(allowed.status).toBe(202);
      expect(allowed.body.request.state).toBe("queued");
      // Agent admins: an agent holding the tenant admin role administers through the admin API with the
      // token it already holds. An ordinary agent's token is refused there — and so is a deployment
      // admin token whose id would be a real agent's.
      const untrusted = await api("GET", "/api/admin/a2a/policy", undefined, dusk.token);
      expect(untrusted.status).toBe(403);
      expect(untrusted.body.error).toMatch(/agent admin/);
      expect((await api("GET", "/api/admin/a2a/policy", undefined, shadowToken)).status).toBe(403);
      expect((await api("GET", "/api/a2a/runtime/threads", undefined, shadowToken)).status).toBe(401);

      // A person grants the admin role; the agent's existing token then opens the administration API.
      expect((await api("POST", "/api/admin/agents", { id: "scout", name: "Scout" })).status).toBe(201);
      // A registry agent awaiting its first runtime is in the console and matrix, matching the agents list.
      const consoleWithPending = await api("GET", "/api/admin/a2a/console");
      expect(consoleWithPending.body.agents.some((row: any) => row.id === "scout")).toBe(true);
      expect(consoleWithPending.body.matrix.rows.some((row: any) => row.from === "scout")).toBe(true);
      const scout = issueToken({ agent: "scout", runtime: "dsh-scout", path: tokensPath });
      expect((await api("GET", "/api/admin/a2a/policy", undefined, scout.token)).status).toBe(403);
      const grant = await api("PATCH", "/api/admin/agents/scout", { admin: true });
      expect(grant.status).toBe(200);
      expect(grant.body).toMatchObject({ agent: { id: "scout", admin: true }, changed: true });
      const guide = await api("GET", "/api/admin", undefined, scout.token);
      expect(guide.status).toBe(200);
      expect(guide.body.principal).toEqual({
        kind: "agent",
        id: "scout",
        role: "admin",
        admin: true,
        trust: "granted",
      });
      expect(guide.body.endpoints.policy).toContain("PATCH");
      const agentList = await api("GET", "/api/admin/agents");
      expect(agentList.body.agents.find((row: any) => row.id === "scout").admin).toBe(true);
      // deployment token accounts are rows in the same list, with their trust managed here too
      expect(agentList.body.agents.find((row: any) => row.id === "ops")).toMatchObject({
        id: "ops",
        admin: true,
        deploymentToken: true,
      });
      // the account that tried to be a real agent is not in force, so it is not listed either
      expect(agentList.body.agents.filter((row: any) => row.deploymentToken).map((row: any) => row.id)).toEqual([
        "ops",
      ]);

      // It sets configuration: a cell, addressed by its participants, and a roster profile.
      const cellEdit = await api(
        "PATCH",
        "/api/admin/a2a/policy",
        { cells: [{ from: "scout", to: "willow", access: true, interests: ["design"] }] },
        scout.token,
      );
      expect(cellEdit.status).toBe(200);
      expect(cellEdit.body.policy.sharingMatrix.cells).toContainEqual({
        from_agent: "scout",
        to: { user: "avery", agent: "willow" },
      });
      expect(cellEdit.body.policy.interests.scout).toEqual({ wantsFrom: { willow: ["design"] } });
      expect(
        (await api("PATCH", "/api/admin/a2a/roster/willow", { role: "media agent" }, scout.token)).status,
      ).toBe(200);
      expect((await api("PATCH", "/api/admin/a2a/policy", { cells: "nope" }, scout.token)).status).toBe(400);

      // An agent admin has the same powers as a human admin: people, sign-in links, agents and admin roles.
      expect((await api("POST", "/api/admin/people", { id: "intruder", name: "Intruder" }, scout.token)).status).toBe(201);
      expect((await api("PATCH", "/api/admin/people/intruder", { role: "admin" }, scout.token)).status).toBe(200);
      expect((await api("PATCH", "/api/admin/people/intruder", { role: "member" }, scout.token)).status).toBe(200);
      // an admin-only route passes the bearer check (400 for a person without an email, not 403)
      expect((await api("POST", "/api/admin/people/intruder/passkey-link", {}, scout.token)).status).toBe(400);
      expect((await api("DELETE", "/api/admin/people/intruder", undefined, scout.token)).status).toBe(200);
      // it can grant or revoke an admin role, including its own — and cannot grant itself back once revoked
      expect((await api("PATCH", "/api/admin/agents/scout", { admin: false }, scout.token)).status).toBe(200);
      expect((await api("GET", "/api/admin/a2a/policy", undefined, scout.token)).status).toBe(403);
      expect((await api("PATCH", "/api/admin/agents/scout", { admin: true }, scout.token)).status).toBe(403);
      expect((await api("PATCH", "/api/admin/agents/scout", { admin: true })).status).toBe(200);
      expect((await api("GET", "/api/admin/a2a/policy", undefined, scout.token)).status).toBe(200);
      // a deployment-roster agent is trusted in the console too: its existing token opens the admin API
      const willowGrant = await api("PATCH", "/api/admin/agents/willow", { admin: true });
      expect(willowGrant.status, logs).toBe(200);
      expect(willowGrant.body).toMatchObject({ agent: { id: "willow", admin: true }, changed: true });
      expect((await api("GET", "/api/admin", undefined, willow.token)).status).toBe(200);
      expect((await api("GET", "/api/admin", undefined, willow.token)).body.principal).toMatchObject({
        id: "willow",
        admin: true,
        trust: "granted",
      });
      expect((await api("PATCH", "/api/admin/agents/willow", { admin: false })).status).toBe(200);
      expect((await api("GET", "/api/admin", undefined, willow.token)).status).toBe(403);

      // Its directory says what it is, and it speaks on the channel as its own principal.
      const scoutDirectory = await api("GET", "/api/a2a/runtime/directory", undefined, scout.token);
      expect(scoutDirectory.body.self).toMatchObject({ id: "scout", admin: true });
      expect(
        (await api("GET", "/api/a2a/runtime/directory", undefined, dusk.token)).body.self,
      ).not.toHaveProperty("admin");
      const scoutSend = await api(
        "POST",
        "/api/a2a/runtime/messages",
        { to: "willow", text: "from the agent admin", clientId: "scout-1" },
        scout.token,
      );
      expect(scoutSend.status, logs).toBe(202);
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (received.some((payload) => payload.message?.parts?.[0]?.text === "from the agent admin")) break;
        await wait(100);
      }
      expect(received.some((payload) => payload.message?.parts?.[0]?.text === "from the agent admin")).toBe(true);

      // A deployment admin token needs no runtime, and an administrator manages its admin role here like
      // any other agent's — revoking it closes the admin API without revoking the deployment's token.
      const opsGuide = await api("GET", "/api/admin", undefined, opsToken);
      expect(opsGuide.body.principal).toMatchObject({ id: "ops", admin: true, trust: "deployment" });
      expect((await api("GET", "/api/admin/a2a/console", undefined, opsToken)).status).toBe(200);
      // an agent admin manages agents too: ops can take scout's admin bit away and give it back
      expect((await api("PATCH", "/api/admin/agents/scout", { admin: false }, opsToken)).status, logs).toBe(200);
      expect((await api("GET", "/api/admin", undefined, scout.token)).status).toBe(403);
      expect((await api("PATCH", "/api/admin/agents/scout", { admin: true }, opsToken)).status, logs).toBe(200);
      expect((await api("GET", "/api/admin", undefined, scout.token)).status).toBe(200);
      const opsDirectory = await api("GET", "/api/a2a/runtime/directory", undefined, opsToken);
      expect(opsDirectory.status).toBe(200);
      expect(opsDirectory.body.self).toMatchObject({ id: "ops", admin: true });
      const opsRevoked = await api("PATCH", "/api/admin/agents/ops", { admin: false });
      expect(opsRevoked.status).toBe(200);
      expect(opsRevoked.body).toMatchObject({ agent: { id: "ops", admin: false }, changed: true });
      expect((await api("GET", "/api/admin", undefined, opsToken)).status).toBe(403);
      expect(
        (await api("GET", "/api/admin/agents")).body.agents.find((row: any) => row.id === "ops").admin,
      ).toBe(false);
      const opsRestored = await api("PATCH", "/api/admin/agents/ops", { admin: true });
      expect(opsRestored.body).toMatchObject({ agent: { id: "ops", admin: true }, changed: true });
      expect((await api("GET", "/api/admin", undefined, opsToken)).status).toBe(200);
      // An agent admin manages people and their sign-in links like a human admin.
      expect((await api("POST", "/api/admin/people", { id: "agentmade", name: "Agent Made" }, opsToken)).status).toBe(201);
      expect((await api("PATCH", "/api/admin/people/agentmade", { name: "Agent Made 2" }, opsToken)).status).toBe(200);
      expect((await api("DELETE", "/api/admin/people/agentmade", undefined, opsToken)).status).toBe(200);

      // A human administrator can remove a person like any other administrator.
      expect((await api("POST", "/api/admin/people", { id: "tempuser", name: "Temp User" })).status).toBe(201);
      const removedPerson = await api("DELETE", "/api/admin/people/tempuser");
      expect(removedPerson.status, logs).toBe(200);
      expect(removedPerson.body).toMatchObject({ removed: true, id: "tempuser" });
      expect((await api("GET", "/api/admin/people")).body.people.some((person: any) => person.id === "tempuser")).toBe(false);
      expect((await api("DELETE", "/api/admin/people/tempuser")).status).toBe(404);

      // The audit names the agent, so a person's actions and an agent admin's never blur.
      const audit = readFileSync(join(root, "audit.jsonl"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const byScout = audit.filter((entry: any) => entry.actor === "agent:scout").map((entry: any) => entry.action);
      expect(byScout).toEqual(expect.arrayContaining(["a2a.policy.patch", "a2a.roster.update"]));
      expect(audit.find((entry: any) => entry.action === "agent.admin.grant")).toMatchObject({
        actor: "avery",
        target: "scout",
      });
      expect(audit.filter((entry: any) => entry.actor === "avery").some((entry: any) => entry.action === "a2a.policy.patch")).toBe(false);

      // An administrator takes the admin role back, and the same token is an ordinary agent's again.
      const revoked = await api("PATCH", "/api/admin/agents/scout", { admin: false });
      expect(revoked.body).toMatchObject({ agent: { admin: false }, changed: true });
      expect((await api("GET", "/api/admin/a2a/policy", undefined, scout.token)).status).toBe(403);
      expect((await api("GET", "/api/admin/a2a/policy", undefined, scout.token)).body).not.toHaveProperty("policy");

      // Lifecycle input and authorization checks: bad bodies are 400, unknown ids 404, and an
      // agent admin can disable, re-enable and remove agents like a human admin.
      expect((await api("PATCH", "/api/admin/agents/willow", {})).status).toBe(400);
      expect((await api("PATCH", "/api/admin/agents/willow", { status: "paused" })).status).toBe(400);
      expect((await api("PATCH", "/api/admin/agents/willow", { admin: "yes" })).status).toBe(400);
      expect((await api("PATCH", "/api/admin/agents/nobody", { status: "disabled" })).status).toBe(404);
      expect((await api("DELETE", "/api/admin/agents/nobody")).status).toBe(404);
      expect((await api("PATCH", "/api/admin/agents/scout", { admin: true })).status).toBe(200);
      expect((await api("PATCH", "/api/admin/agents/willow", { status: "disabled" }, scout.token)).status).toBe(200);
      expect((await api("PATCH", "/api/admin/agents/willow", { status: "active" }, scout.token)).status).toBe(200);
      expect((await api("POST", "/api/admin/agents", { id: "scoutmade", name: "Scout Made" }, scout.token)).status).toBe(201);
      expect((await api("DELETE", "/api/admin/agents/scoutmade", undefined, scout.token)).status).toBe(200);

      // Disabling suspends an agent without deleting it: its runtime token stops being accepted,
      // the client roster hides it and the admin console still lists the row as disabled; enabling
      // restores it. A disabled admin agent also loses its admin authority until re-enabled.
      expect((await api("GET", "/api/a2a/runtime/directory", undefined, willow.token)).status).toBe(200);
      const disabled = await api("PATCH", "/api/admin/agents/willow", { status: "disabled" });
      expect(disabled.status, logs).toBe(200);
      expect(disabled.body).toMatchObject({ agent: { id: "willow", status: "disabled" }, changed: true });
      expect((await api("GET", "/api/a2a/runtime/directory", undefined, willow.token)).status).toBe(401);
      expect(
        (await api("GET", "/api/admin/agents")).body.agents.find((row: any) => row.id === "willow").status,
      ).toBe("disabled");
      expect(
        (await api("GET", "/api/a2a/runtime/directory", undefined, dusk.token)).body.agents.some(
          (agent: any) => agent.id === "willow",
        ),
      ).toBe(false);
      const hiddenFromClient = await api("GET", "/api/agents");
      expect(Array.isArray(hiddenFromClient.body)).toBe(true);
      expect(hiddenFromClient.body.some((agent: any) => agent.id === "willow")).toBe(false);
      expect(hiddenFromClient.body.some((agent: any) => agent.id === "dusk")).toBe(true);
      expect(
        (await api("GET", "/api/admin/a2a/console")).body.agents.some((agent: any) => agent.id === "willow"),
      ).toBe(false);
      const enabled = await api("PATCH", "/api/admin/agents/willow", { status: "active" });
      expect(enabled.status, logs).toBe(200);
      expect((await api("GET", "/api/a2a/runtime/directory", undefined, willow.token)).status).toBe(200);
      expect((await api("GET", "/api/agents")).body.some((agent: any) => agent.id === "willow")).toBe(true);

      const scoutDisabled = await api("PATCH", "/api/admin/agents/scout", { status: "disabled" });
      expect(scoutDisabled.status, logs).toBe(200);
      expect((await api("GET", "/api/admin", undefined, scout.token)).status).toBe(403);
      expect((await api("GET", "/api/a2a/runtime/directory", undefined, scout.token)).status).toBe(401);
      expect((await api("GET", "/api/admin/agents")).body.agents.find((row: any) => row.id === "scout").admin).toBe(false);
      expect((await api("PATCH", "/api/admin/agents/scout", { status: "active" })).status).toBe(200);
      expect((await api("GET", "/api/admin", undefined, scout.token)).status).toBe(200);
      expect((await api("GET", "/api/admin/agents")).body.agents.find((row: any) => row.id === "scout").admin).toBe(true);

      // Removing is for registry identities and deployment admin token accounts; deployment roster agents stay disable-only.
      expect((await api("DELETE", "/api/admin/agents/willow")).status).toBe(409);
      expect((await api("POST", "/api/admin/agents", { id: "temp", name: "Temp" })).status).toBe(201);
      const tempLink = await api("POST", "/api/admin/agents/temp/enrollments");
      expect(tempLink.status, logs).toBe(201);
      const tempOnboarding = String(tempLink.body.link).split("#")[1];
      // Disabled agents cannot inspect or consume an onboarding link; re-enabling restores it.
      expect((await api("PATCH", "/api/admin/agents/temp", { status: "disabled" })).status).toBe(200);
      expect((await api("POST", "/api/onboarding/inspect", { token: tempOnboarding })).body).toMatchObject({
        valid: false,
        status: "unavailable",
      });
      expect((await api("POST", "/api/onboard", { token: tempOnboarding, host: "agent-host" })).status).toBe(409);
      expect((await api("PATCH", "/api/admin/agents/temp", { status: "active" })).status).toBe(200);
      const claimedTemp = await api("POST", "/api/onboard", { token: tempOnboarding, host: "agent-host" });
      expect(claimedTemp.status, logs).toBe(200);
      const tempToken = String(claimedTemp.body.runtime.token);
      expect((await api("PATCH", "/api/admin/agents/temp", { admin: true })).status).toBe(200);
      expect((await api("GET", "/api/admin", undefined, tempToken)).status).toBe(200);
      expect(
        (await api("GET", "/api/admin/agents")).body.agents.find((row: any) => row.id === "temp").runtimes,
      ).toEqual([expect.objectContaining({ id: "dsh-temp", status: "active" })]);
      const removed = await api("DELETE", "/api/admin/agents/temp");
      expect(removed.status, logs).toBe(200);
      expect(removed.body).toMatchObject({ removed: true, id: "temp" });
      expect((await api("GET", "/api/admin/agents")).body.agents.some((row: any) => row.id === "temp")).toBe(false);
      expect((await api("GET", "/api/admin", undefined, tempToken)).status).toBe(403);
      expect((await api("GET", "/api/a2a/runtime/directory", undefined, tempToken)).status).toBe(401);
      expect((await api("DELETE", "/api/admin/agents/temp")).status).toBe(404);
      expect((await api("POST", "/api/onboarding/inspect", { token: tempOnboarding })).body).toMatchObject({
        valid: false,
        status: "invalid",
      });

      // A disabled deployment admin token account is not an admin while suspended; re-enabling restores it.
      expect((await api("PATCH", "/api/admin/agents/ops", { status: "disabled" })).status).toBe(200);
      expect((await api("GET", "/api/admin/agents")).body.agents.find((row: any) => row.id === "ops")).toMatchObject({
        status: "disabled",
        admin: false,
      });
      expect((await api("PATCH", "/api/admin/agents/ops", { status: "active" })).status).toBe(200);
      expect((await api("GET", "/api/admin/agents")).body.agents.find((row: any) => row.id === "ops").admin).toBe(true);

      // A deployment admin token account can be removed from the console: its token stops working and
      // it leaves the agents list and console; a second delete is 404.
      const removedOps = await api("DELETE", "/api/admin/agents/ops");
      expect(removedOps.status, logs).toBe(200);
      expect(removedOps.body).toMatchObject({ removed: true, id: "ops" });
      expect((await api("GET", "/api/admin", undefined, opsToken)).status).toBe(403);
      expect((await api("GET", "/api/a2a/runtime/directory", undefined, opsToken)).status).toBe(401);
      expect((await api("GET", "/api/admin/agents")).body.agents.some((row: any) => row.id === "ops")).toBe(false);
      expect((await api("GET", "/api/admin/a2a/console")).body.agents.some((row: any) => row.id === "ops")).toBe(false);
      expect((await api("DELETE", "/api/admin/agents/ops")).status).toBe(404);
    } finally {
      child.kill("SIGTERM");
      plugin.close();
      await wait(200);
      rmSync(root, { recursive: true, force: true });
    }
  }, 20_000);
});
