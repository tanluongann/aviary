// @vitest-environment node
// The macOS voice-helper session protocol: main writes an audio clip, speaks over a Unix socket,
// routes barge-in/partial/final events to the owning window, and turns the captured WAV into bytes
// for the composer while cleaning up every temp file.

import { createServer, type Server, type Socket } from "node:net";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NativeVoiceSession } from "../desktop/voice-session.mjs";

interface FakeHelper {
  socketPath: string;
  server: Server;
  socket?: Socket;
  commands: Array<Record<string, unknown>>;
  send: (event: Record<string, unknown>) => void;
  close: () => Promise<void>;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error("timed out waiting for condition");
    await wait(10);
  }
}

const dirs: string[] = [];
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Create a session whose helper is a real Unix-socket peer on `socketPath`. */
async function makeSession() {
  const tempRoot = mkdtempSync(join(tmpdir(), "aviary-vs-root-"));
  dirs.push(tempRoot);
  const tempSock = mkdtempSync(join("/tmp", "aviary-vs-"));
  dirs.push(tempSock);
  const helper: FakeHelper = {
    socketPath: "",
    server: undefined as unknown as Server,
    commands: [],
    send: (event) => {
      helper.socket?.write(`${JSON.stringify(event)}\n`);
    },
    close: async () => {
      helper.socket?.destroy();
      await new Promise<void>((resolve) => helper.server.close(() => resolve()));
    },
  };
  let socketPath = "";
  const spawnImpl = vi.fn((_command: string, args: string[]) => {
    const index = args.indexOf("--session");
    socketPath = args[index + 1];
    helper.socketPath = socketPath;
    helper.server = createServer((socket) => {
      helper.socket = socket;
      socket.setEncoding("utf8");
      let buffer = "";
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        let newline;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (!line) continue;
          try {
            helper.commands.push(JSON.parse(line));
          } catch {
            /* ignore malformed test input */
          }
        }
      });
    });
    void new Promise<void>((resolve) => helper.server.listen(socketPath, resolve));
    return { kill: vi.fn() };
  });
  const session = new NativeVoiceSession({
    helper: "/fake/AviarySpeech.app",
    tempRoot,
    socketDir: tempSock,
    spawnImpl,
  });
  cleanups.push(async () => {
    session.shutdown();
    rmSync(session.socketPath, { force: true });
    if (helper.server?.listening) await helper.close();
    else {
      helper.socket?.destroy();
      try {
        helper.server?.close();
      } catch {
        /* not listening */
      }
    }
  });
  const owner = {
    destroyed: false,
    sent: [] as unknown[],
    isDestroyed: () => owner.destroyed,
    send: (_channel: string, payload: unknown) => {
      owner.sent.push(payload);
    },
  };
  return { session, helper, owner, spawnImpl };
}

describe("NativeVoiceSession", () => {
  it("writes the clip, speaks over the socket, resolves finished and removes the clip", async () => {
    const { session, helper, owner } = await makeSession();
    const reading = session.play({ owner, id: "clip-1", audio: new Uint8Array([1, 2, 3]), mime: "audio/mpeg", lang: "en-US" });
    await until(() => helper.commands.some((command) => command.cmd === "speak"));
    const command = helper.commands.find((entry) => entry.cmd === "speak")!;
    expect(command).toMatchObject({ cmd: "speak", id: "clip-1", lang: "en-US" });
    expect(readFileSync(String(command.file))).toEqual(Buffer.from([1, 2, 3]));
    expect(String(command.captureFile)).toMatch(/capture-clip-1\.wav$/);
    helper.send({ event: "started", id: "clip-1" });
    helper.send({ event: "finished", id: "clip-1" });
    await expect(reading).resolves.toEqual({ ok: true, reason: "finished" });
    await until(() => !existsSync(String(command.file)));
    expect(owner.sent).toEqual([]);
  });

  it("resolves barge-in, forwards partial/final events and delivers the captured WAV", async () => {
    const { session, helper, owner } = await makeSession();
    const reading = session.play({ owner, id: "clip-2", audio: new Uint8Array([7, 8]), mime: "audio/mpeg" });
    await until(() => helper.commands.length === 1);
    const command = helper.commands[0];
    const wav = Buffer.concat([Buffer.from("RIFF-captured-audio"), Buffer.alloc(64)]);
    writeFileSync(String(command.captureFile), wav);
    helper.send({ event: "barge_in", id: "clip-2" });
    await expect(reading).resolves.toEqual({ ok: false, reason: "barge_in" });
    helper.send({ event: "partial", id: "clip-2", text: "check" });
    helper.send({ event: "partial", id: "clip-2", text: "check the disk" });
    helper.send({ event: "final", id: "clip-2", text: "check the disk", durationMs: 1500, captureFile: String(command.captureFile) });
    await until(() => owner.sent.some((event) => (event as { type?: string }).type === "final"));
    expect(owner.sent.slice(0, 2)).toEqual([
      { type: "barge_in", id: "clip-2" },
      { type: "partial", id: "clip-2", text: "check" },
    ]);
    const final = owner.sent.at(-1) as { type: string; id: string; text: string; durationMs: number; mime: string; audio: Uint8Array };
    expect(final).toMatchObject({ type: "final", id: "clip-2", text: "check the disk", durationMs: 1500, mime: "audio/wav" });
    expect(Buffer.from(final.audio).toString("utf8").startsWith("RIFF-captured-audio")).toBe(true);
    await until(() => !existsSync(String(command.captureFile)));
    // events for an unknown or already-finished capture are ignored
    helper.send({ event: "final", id: "clip-2", text: "again" });
    await wait(30);
    expect(owner.sent).toHaveLength(4);
  });

  it("forwards recognizer errors and cancellations and removes the capture file", async () => {
    const { session, helper, owner } = await makeSession();
    const first = session.play({ owner, id: "clip-3", audio: new Uint8Array([1]), mime: "audio/mpeg" });
    await until(() => helper.commands.length === 1);
    const firstCapture = String(helper.commands[0].captureFile);
    writeFileSync(firstCapture, Buffer.from("data"));
    helper.send({ event: "barge_in", id: "clip-3" });
    await first;
    helper.send({ event: "recognition_error", id: "clip-3", error: "speech recognition failed" });
    await until(() => owner.sent.some((event) => (event as { type?: string }).type === "error"));
    expect(owner.sent.at(-1)).toEqual({ type: "error", id: "clip-3", error: "speech recognition failed" });
    await until(() => !existsSync(firstCapture));

    const second = session.play({ owner, id: "clip-4", audio: new Uint8Array([2]), mime: "audio/mpeg" });
    await until(() => helper.commands.length === 2);
    const secondCapture = String(helper.commands[1].captureFile);
    writeFileSync(secondCapture, Buffer.from("data"));
    helper.send({ event: "barge_in", id: "clip-4" });
    await second;
    helper.send({ event: "cancelled", id: "clip-4" });
    await until(() => owner.sent.some((event) => (event as { type?: string }).type === "cancelled"));
    expect(owner.sent.at(-1)).toEqual({ type: "cancelled", id: "clip-4" });
    await until(() => !existsSync(secondCapture));
  });

  it("resolves stopped/error and rejects invalid or unavailable audio without spawning", async () => {
    const { session, helper, owner, spawnImpl } = await makeSession();
    await expect(session.play({ owner, id: "bad", audio: new Uint8Array(0), mime: "audio/mpeg" })).resolves.toMatchObject({
      ok: false,
      reason: "error",
    });
    expect(spawnImpl).not.toHaveBeenCalled();

    const first = session.play({ owner, id: "clip-5", audio: new Uint8Array([1]), mime: "audio/mpeg" });
    await until(() => helper.commands.length === 1);
    helper.send({ event: "stopped", id: "clip-5" });
    await expect(first).resolves.toEqual({ ok: false, reason: "stopped" });

    const second = session.play({ owner, id: "clip-6", audio: new Uint8Array([2]), mime: "audio/mpeg" });
    await until(() => helper.commands.length === 2);
    helper.send({ event: "error", id: "clip-6", error: "decoder failed" });
    await expect(second).resolves.toEqual({ ok: false, reason: "error", error: "decoder failed" });
  });

  it("writes stop/shutdown, closes the socket and cleans up temp audio", async () => {
    const { session, helper, owner } = await makeSession();
    const reading = session.play({ owner, id: "clip-7", audio: new Uint8Array([1, 2]), mime: "audio/mpeg" });
    await until(() => helper.commands.length === 1);
    const clipFile = String(helper.commands[0].file);
    await session.stop();
    await until(() => helper.commands.some((command) => command.cmd === "stop"));
    helper.send({ event: "stopped", id: "clip-7" });
    await reading;
    session.shutdown();
    await until(() => helper.commands.some((command) => command.cmd === "shutdown"));
    await until(() => !existsSync(clipFile));
  });

  it("streams PCM chunks to the helper and resolves when the final buffer finishes", async () => {
    const { session, helper, owner } = await makeSession();
    await expect(
      session.playStreamStart({ owner, id: "stream-1", sampleRate: 24000, channels: 1, lang: "en-US" }),
    ).resolves.toEqual({ ok: true, id: "stream-1" });
    await until(() => helper.commands.some((command) => command.cmd === "speak_stream_start"));
    expect(helper.commands.find((command) => command.cmd === "speak_stream_start")).toMatchObject({
      cmd: "speak_stream_start",
      id: "stream-1",
      sampleRate: 24000,
      channels: 1,
      lang: "en-US",
    });
    await expect(session.playStreamChunk({ id: "stream-1", audio: new Uint8Array([1, 2, 3, 4]) })).resolves.toEqual({ ok: true });
    await until(() => helper.commands.some((command) => command.cmd === "speak_stream_chunk"));
    expect(helper.commands.find((command) => command.cmd === "speak_stream_chunk")).toMatchObject({
      cmd: "speak_stream_chunk",
      id: "stream-1",
      pcm: "AQIDBA==",
    });
    const ended = session.playStreamEnd({ id: "stream-1" });
    await until(() => helper.commands.some((command) => command.cmd === "speak_stream_end"));
    helper.send({ event: "finished", id: "stream-1" });
    await expect(ended).resolves.toEqual({ ok: true, reason: "finished" });
    await expect(session.playStreamChunk({ id: "stream-1", audio: new Uint8Array([5, 6]) })).resolves.toMatchObject({ ok: false });
  });

  it("treats socket backpressure as queued data instead of a failed chunk", async () => {
    const { session, helper, owner } = await makeSession();
    await session.playStreamStart({ owner, id: "stream-bp", sampleRate: 24000 });
    await until(() => helper.commands.some((command) => command.cmd === "speak_stream_start"));
    const socket = (session as unknown as { client: Socket }).client;
    const realWrite = socket.write.bind(socket);
    socket.write = ((...args: Parameters<typeof realWrite>) => {
      realWrite(...args);
      return false;
    }) as typeof socket.write;
    try {
      await expect(session.playStreamChunk({ id: "stream-bp", audio: new Uint8Array(16384) })).resolves.toEqual({ ok: true });
      await until(() => helper.commands.some((command) => command.cmd === "speak_stream_chunk"));
      const pcm = String(helper.commands.find((command) => command.cmd === "speak_stream_chunk")?.pcm);
      expect(Buffer.from(pcm, "base64").length).toBe(16384);
    } finally {
      socket.write = realWrite;
    }
    const ended = session.playStreamEnd({ id: "stream-bp" });
    await until(() => helper.commands.some((command) => command.cmd === "speak_stream_end"));
    helper.send({ event: "finished", id: "stream-bp" });
    await expect(ended).resolves.toEqual({ ok: true, reason: "finished" });
  });

  it("stops streaming chunks after barge-in and resolves the pending stream", async () => {
    const { session, helper, owner } = await makeSession();
    await session.playStreamStart({ owner, id: "stream-2", sampleRate: 24000 });
    await until(() => helper.commands.some((command) => command.cmd === "speak_stream_start"));
    const ended = session.playStreamEnd({ id: "stream-2" });
    await until(() => helper.commands.some((command) => command.cmd === "speak_stream_end"));
    helper.send({ event: "barge_in", id: "stream-2" });
    await expect(ended).resolves.toEqual({ ok: false, reason: "barge_in" });
    await expect(session.playStreamChunk({ id: "stream-2", audio: new Uint8Array([1, 2]) })).resolves.toMatchObject({ ok: false });
  });

  it("runs a call session: idle listening, captured final, stop/listen commands and call errors", async () => {
    const { session, helper, owner } = await makeSession();
    await expect(session.callStart({ owner, lang: "en-US" })).resolves.toEqual({ ok: true });
    await until(() => helper.commands.some((command) => command.cmd === "call_start"));
    const start = helper.commands.find((command) => command.cmd === "call_start")!;
    expect(start).toMatchObject({ cmd: "call_start", lang: "en-US" });
    expect(typeof start.captureDir).toBe("string");

    helper.send({ event: "listening", id: "utt-1" });
    await until(() => owner.sent.some((event) => (event as { type?: string }).type === "listening"));
    expect(owner.sent.at(-1)).toEqual({ type: "listening", id: "utt-1" });
    helper.send({ event: "partial", id: "utt-1", text: "call" });
    await until(() => owner.sent.some((event) => (event as { type?: string }).type === "partial"));

    const capture = join(String(start.captureDir), "capture-utt-1.wav");
    writeFileSync(capture, Buffer.concat([Buffer.from("RIFF-call-audio"), Buffer.alloc(64)]));
    helper.send({ event: "final", id: "utt-1", text: "call me back", durationMs: 700, captureFile: capture });
    await until(() => owner.sent.some((event) => (event as { type?: string }).type === "final"));
    const final = owner.sent.at(-1) as { type: string; text: string; durationMs: number; mime: string; audio: Uint8Array };
    expect(final).toMatchObject({ type: "final", text: "call me back", durationMs: 700, mime: "audio/wav" });
    expect(Buffer.from(final.audio).toString("utf8").startsWith("RIFF-call-audio")).toBe(true);
    await until(() => !existsSync(capture));

    session.callListen();
    await until(() => helper.commands.some((command) => command.cmd === "call_listen"));
    helper.send({ event: "call_error", error: "microphone permission was denied" });
    await until(() => owner.sent.some((event) => (event as { type?: string }).type === "call_error"));
    expect(owner.sent.at(-1)).toEqual({ type: "call_error", error: "microphone permission was denied" });

    session.callStop();
    await until(() => helper.commands.some((command) => command.cmd === "call_stop"));
    helper.send({ event: "call_stopped" });
    await until(() => owner.sent.some((event) => (event as { type?: string }).type === "call_stopped"));
    // after call_stopped, late call errors are no longer forwarded to the window
    const before = owner.sent.length;
    helper.send({ event: "call_error", error: "late" });
    await wait(30);
    expect(owner.sent).toHaveLength(before);
  });

  it("resolves pending work and notifies listeners when the helper disconnects", async () => {
    const { session, helper, owner } = await makeSession();
    const reading = session.play({ owner, id: "clip-8", audio: new Uint8Array([1]), mime: "audio/mpeg" });
    await until(() => helper.commands.length === 1);
    helper.socket?.destroy();
    await expect(reading).resolves.toMatchObject({ ok: false, reason: "error" });
  });
});
