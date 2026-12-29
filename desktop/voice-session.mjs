// Long-lived macOS speech helper session used for native read-aloud and hands-free barge-in.
// LaunchServices starts the helper bundle so TCC attributes microphone/speech permissions to it;
// main talks to it over a Unix socket with newline-delimited JSON commands and events. This module
// is independent of Electron so its protocol can be exercised with a fake socket peer in tests.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { connect as netConnect } from "node:net";
import { join } from "node:path";

function voiceCryptoId(prefix) {
  return `${prefix}-${Date.now().toString(36)}-${randomBytes(4).toString("hex")}`;
}

export class NativeVoiceSession {
  constructor({
    helper,
    tempRoot,
    socketDir = "/tmp",
    openCommand = "/usr/bin/open",
    spawnImpl = spawn,
  }) {
    this.helper = helper;
    this.tempRoot = tempRoot;
    this.socketDir = socketDir;
    this.openCommand = openCommand;
    this.spawnImpl = spawnImpl;
    this.socketPath = join(socketDir, `aviary-voice-${process.pid}-${randomBytes(4).toString("hex")}.sock`);
    this.dir = undefined;
    this.client = undefined;
    this.buffer = "";
    this.starting = undefined;
    this.pending = new Map();
    this.listening = new Map();
    this.callOwner = undefined;
    this.closed = false;
  }

  async ensure() {
    if (this.closed) throw new Error("the voice session is closed");
    if (this.client && !this.client.destroyed) return;
    if (this.starting) return this.starting;
    this.starting = this.start().finally(() => {
      this.starting = undefined;
    });
    return this.starting;
  }

  async start() {
    try {
      rmSync(this.socketPath, { force: true });
    } catch {
      /* no old socket */
    }
    this.dir = await mkdtemp(join(this.tempRoot, "aviary-voice-"));
    const openArgs = ["-W", "-n"];
    const logFile = process.env.AVIARY_VOICE_LOG;
    if (logFile) openArgs.push("--stderr", logFile, "--stdout", logFile);
    openArgs.push(this.helper, "--args", "--session", this.socketPath, "--lang", "en-US");
    const chrome = this.spawnImpl(this.openCommand, openArgs, { stdio: ["ignore", "ignore", "ignore"] });
    this.chrome = chrome;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (existsSync(this.socketPath)) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (!existsSync(this.socketPath)) {
      try {
        chrome.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      throw new Error("the macOS speech helper did not open its voice channel");
    }
    const socket = netConnect(this.socketPath);
    await new Promise((resolve, reject) => {
      const onError = (error) => reject(error);
      socket.once("error", onError);
      socket.once("connect", () => {
        socket.off("error", onError);
        resolve();
      });
    });
    this.client = socket;
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => this.onData(chunk));
    socket.on("error", () => undefined);
    socket.on("close", () => this.onClose());
  }

  write(command) {
    if (!this.client || this.client.destroyed || !this.client.writable) return false;
    try {
      // A false return only means Node queued the bytes under backpressure; they still go out.
      this.client.write(`${JSON.stringify(command)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  onData(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue;
      }
      if (event && typeof event === "object") this.onEvent(event).catch(() => undefined);
    }
  }

  async onEvent(event) {
    const id = typeof event.id === "string" ? event.id : undefined;
    const pending = id ? this.pending.get(id) : undefined;
    const listening = id ? this.listening.get(id) : undefined;
    const owner = pending?.owner ?? listening?.owner ?? this.callOwner;
    const forward = (payload, target = owner) => {
      if (target && !target.isDestroyed()) target.send("aviary:speech:event", payload);
    };
    switch (event.event) {
      case "finished":
      case "stopped":
      case "error": {
        if (!pending) return;
        this.pending.delete(id);
        await this.removeFile(pending.clipFile);
        if (event.event === "finished") pending.resolve({ ok: true, reason: "finished" });
        else if (event.event === "stopped") pending.resolve({ ok: false, reason: "stopped" });
        else pending.resolve({ ok: false, reason: "error", error: String(event.error ?? "read aloud failed") });
        return;
      }
      case "barge_in": {
        if (!pending) return;
        this.pending.delete(id);
        await this.removeFile(pending.clipFile);
        pending.resolve({ ok: false, reason: "barge_in" });
        this.listening.set(id, { owner: pending.owner, captureFile: pending.captureFile });
        forward({ type: "barge_in", id });
        return;
      }
      case "listening": {
        if (!this.callOwner || !id) return;
        if (!this.listening.has(id)) {
          this.listening.set(id, { owner: this.callOwner, captureFile: undefined });
        }
        forward({ type: "listening", id }, this.callOwner);
        return;
      }
      case "hearing": {
        if (!listening && !this.callOwner) return;
        forward({ type: "hearing", id });
        return;
      }
      case "partial": {
        if (!listening && !this.callOwner) return;
        forward({ type: "partial", id, text: String(event.text ?? "") });
        return;
      }
      case "final": {
        if (!listening && !this.callOwner) return;
        if (listening) this.listening.delete(id);
        let audio;
        const captureFile =
          typeof event.captureFile === "string" && event.captureFile
            ? event.captureFile
            : listening?.captureFile;
        if (captureFile) {
          try {
            const bytes = await readFile(captureFile);
            if (bytes.length > 44) audio = new Uint8Array(bytes);
          } catch {
            /* no captured audio for this utterance */
          }
          await this.removeFile(captureFile);
        }
        forward({
          type: "final",
          id,
          text: String(event.text ?? ""),
          ...(Number.isFinite(Number(event.durationMs)) ? { durationMs: Number(event.durationMs) } : {}),
          ...(audio ? { audio, mime: "audio/wav" } : {}),
        });
        return;
      }
      case "recognition_error": {
        if (!listening && !this.callOwner) return;
        if (listening) {
          this.listening.delete(id);
          await this.removeFile(listening.captureFile);
        }
        forward({ type: "error", id, error: String(event.error ?? "speech recognition failed") });
        return;
      }
      case "cancelled": {
        if (listening) {
          this.listening.delete(id);
          await this.removeFile(listening.captureFile);
        }
        if (!listening && !this.callOwner) return;
        forward({ type: "cancelled", id });
        return;
      }
      case "call_permission": {
        if (!this.callOwner) return;
        forward({ type: "call_permission" }, this.callOwner);
        return;
      }
      case "call_error": {
        if (!this.callOwner) return;
        forward({ type: "call_error", error: String(event.error ?? "voice call failed") }, this.callOwner);
        return;
      }
      case "call_stopped": {
        const callOwner = this.callOwner;
        this.callOwner = undefined;
        for (const [entryId, entry] of this.listening) {
          if (entry.owner === callOwner) {
            this.listening.delete(entryId);
            void this.removeFile(entry.captureFile);
          }
        }
        if (callOwner) forward({ type: "call_stopped" }, callOwner);
        return;
      }
      default:
        return;
    }
  }

  async removeFile(file) {
    if (!file) return;
    await rm(file, { force: true }).catch(() => undefined);
  }

  async play({ owner, id, audio, mime, lang }) {
    const raw = audio instanceof Uint8Array ? audio : audio instanceof ArrayBuffer ? new Uint8Array(audio) : undefined;
    if (!raw || raw.length === 0 || raw.length > 24 * 1024 * 1024) {
      return { ok: false, reason: "error", error: "no playable audio was provided" };
    }
    const clipId = typeof id === "string" && /^[A-Za-z0-9_.:-]{1,120}$/.test(id) ? id : voiceCryptoId("clip");
    await this.ensure();
    if (!this.dir) return { ok: false, reason: "error", error: "the voice session is unavailable" };
    const ext = mime === "audio/wav" ? "wav" : mime === "audio/mp4" ? "m4a" : "mp3";
    const clipFile = join(this.dir, `clip-${clipId}.${ext}`);
    const captureFile = join(this.dir, `capture-${clipId}.wav`);
    await writeFile(clipFile, Buffer.from(raw), { mode: 0o600 });
    return new Promise((resolve) => {
      this.pending.set(clipId, { resolve, owner, clipFile, captureFile });
      const sent = this.write({
        cmd: "speak",
        id: clipId,
        file: clipFile,
        captureFile,
        lang: typeof lang === "string" && lang ? lang : "en-US",
      });
      if (!sent) {
        this.pending.delete(clipId);
        void this.removeFile(clipFile);
        resolve({ ok: false, reason: "error", error: "the voice helper is not connected" });
      }
    });
  }

  /** Start a streamed PCM clip: chunks arrive over playStreamChunk and end with playStreamEnd. */
  async playStreamStart({ owner, id, sampleRate, channels = 1, lang } = {}) {
    const clipId = typeof id === "string" && /^[A-Za-z0-9_.:-]{1,120}$/.test(id) ? id : voiceCryptoId("clip");
    if (!Number.isFinite(Number(sampleRate)) || Number(sampleRate) < 8000 || Number(sampleRate) > 96000) {
      return { ok: false, reason: "error", error: "a valid streaming sample rate is required" };
    }
    await this.ensure();
    if (!this.dir) return { ok: false, reason: "error", error: "the voice session is unavailable" };
    let settle;
    const done = new Promise((resolve) => { settle = resolve; });
    const entry = {
      resolve: settle,
      owner,
      clipFile: undefined,
      captureFile: undefined,
      kind: "stream",
      done,
    };
    this.pending.set(clipId, entry);
    const sent = this.write({
      cmd: "speak_stream_start",
      id: clipId,
      sampleRate: Number(sampleRate),
      channels: Number(channels) || 1,
      lang: typeof lang === "string" && lang ? lang : "en-US",
    });
    if (!sent) {
      this.pending.delete(clipId);
      settle({ ok: false, reason: "error", error: "the voice helper is not connected" });
      return { ok: false, reason: "error", error: "the voice helper is not connected" };
    }
    return { ok: true, id: clipId };
  }

  async playStreamChunk({ id, audio } = {}) {
    const pending = typeof id === "string" ? this.pending.get(id) : undefined;
    if (!pending || pending.kind !== "stream") return { ok: false, reason: "stopped" };
    const raw = audio instanceof Uint8Array ? audio : audio instanceof ArrayBuffer ? new Uint8Array(audio) : undefined;
    if (!raw || raw.length < 2 || raw.length > 2 * 1024 * 1024) return { ok: false, reason: "error" };
    const sent = this.write({
      cmd: "speak_stream_chunk",
      id,
      pcm: Buffer.from(raw).toString("base64"),
    });
    return sent ? { ok: true } : { ok: false, reason: "error" };
  }

  async playStreamEnd({ id } = {}) {
    const pending = typeof id === "string" ? this.pending.get(id) : undefined;
    if (!pending) return { ok: false, reason: "stopped" };
    const sent = this.write({ cmd: "speak_stream_end", id });
    if (!sent) {
      this.pending.delete(id);
      pending.resolve({ ok: false, reason: "error", error: "the voice helper is not connected" });
      return { ok: false, reason: "error", error: "the voice helper is not connected" };
    }
    return pending.done;
  }

  async callStart({ owner, lang } = {}) {
    await this.ensure();
    this.callOwner = owner;
    const sent = this.write({
      cmd: "call_start",
      lang: typeof lang === "string" && lang ? lang : "en-US",
      captureDir: this.dir,
    });
    if (!sent) {
      this.callOwner = undefined;
      return { ok: false, error: "the voice helper is not connected" };
    }
    return { ok: true };
  }

  callListen() {
    if (!this.client || this.client.destroyed) return;
    this.write({ cmd: "call_listen" });
  }

  callStop() {
    if (!this.client || this.client.destroyed) {
      this.callOwner = undefined;
      return;
    }
    this.write({ cmd: "call_stop" });
  }

  async stop() {
    if (!this.client || this.client.destroyed) {
      for (const [id, pending] of this.pending) {
        pending.resolve({ ok: false, reason: "stopped" });
        void this.removeFile(pending.clipFile);
        this.pending.delete(id);
      }
      return;
    }
    this.write({ cmd: "stop" });
  }

  onClose() {
    this.client = undefined;
    if (this.callOwner) {
      if (!this.callOwner.isDestroyed()) {
        this.callOwner.send("aviary:speech:event", { type: "call_error", error: "the voice helper closed" });
      }
      this.callOwner = undefined;
    }
    for (const [id, pending] of this.pending) {
      pending.resolve({ ok: false, reason: "error", error: "the voice helper closed" });
      void this.removeFile(pending.clipFile);
      this.pending.delete(id);
    }
    for (const [id, listening] of this.listening) {
      if (listening.owner && !listening.owner.isDestroyed()) {
        listening.owner.send("aviary:speech:event", { type: "error", id, error: "the voice helper closed" });
      }
      void this.removeFile(listening.captureFile);
      this.listening.delete(id);
    }
    if (this.dir) {
      const dir = this.dir;
      this.dir = undefined;
      void rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  shutdown() {
    this.closed = true;
    try {
      this.write({ cmd: "shutdown" });
    } catch {
      /* already gone */
    }
    try {
      this.client?.end();
    } catch {
      /* already closed */
    }
    try {
      this.chrome?.kill("SIGTERM");
    } catch {
      /* already gone */
    }
    try {
      rmSync(this.socketPath, { force: true });
    } catch {
      /* no socket */
    }
    if (this.dir) {
      try {
        rmSync(this.dir, { recursive: true, force: true });
      } catch {
        /* already cleaned up */
      }
      this.dir = undefined;
    }
  }
}

