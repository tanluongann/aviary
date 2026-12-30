// @vitest-environment node
// ElevenLabs read-aloud through the real bridge: the key stays on the bridge, voices are cached and
// filtered, one reply is proxied as audio, and the message text never lands in the audit log.

import { spawn } from "node:child_process";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as import("node:net").AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface UpstreamCall {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

describe("ElevenLabs read-aloud through the bridge", () => {
  let upstream: Server;
  let upstreamPort = 0;
  let child: ReturnType<typeof spawn>;
  let root = "";
  let base = "";
  let auditPath = "";
  let logs = "";
  const calls: UpstreamCall[] = [];
  let failTts = false;
  let pcmGate: Promise<void> | undefined;
  let releasePcm: (() => void) | undefined;

  beforeAll(async () => {
    upstreamPort = await freePort();
    upstream = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      const body = Buffer.concat(chunks).toString("utf8");
      const url = new URL(req.url ?? "/", `http://127.0.0.1:${upstreamPort}`);
      calls.push({ method: req.method ?? "", path: url.pathname + url.search, headers: req.headers, body });
      if (url.pathname === "/v1/voices") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            voices: [
              {
                voice_id: "voice-calm",
                name: "Calm — Neutral Narrator",
                labels: { language: "en", accent: "american", gender: "neutral" },
                category: "premade",
              },
              {
                voice_id: "voice-warm",
                name: "Warm — Storyteller",
                labels: { language: "en", accent: "british" },
                category: "premade",
              },
            ],
          }),
        );
        return;
      }
      if (url.pathname.startsWith("/v1/text-to-speech/") && url.pathname.endsWith("/stream")) {
        if (url.searchParams.get("output_format") === "pcm_24000") {
          res.writeHead(200, { "content-type": "audio/pcm" });
          res.write(Buffer.from([1, 2, 3, 4]));
          if (pcmGate) await pcmGate;
          res.end(Buffer.from([5, 6, 7, 8]));
          return;
        }
        if (failTts) {
          res.writeHead(500, { "content-type": "application/json" });
          res.end(JSON.stringify({ detail: "upstream exploded" }));
          return;
        }
        res.writeHead(200, { "content-type": "audio/mpeg" });
        res.end(Buffer.from("ID3-fake-audio-bytes"));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => upstream.listen(upstreamPort, "127.0.0.1", resolve));

    root = mkdtempSync(join(tmpdir(), "aviary-speech-"));
    auditPath = join(root, "audit.jsonl");
    const fleetPath = join(root, "fleet.json");
    writeFileSync(fleetPath, JSON.stringify({ dsh: [], other: [] }));
    const port = await freePort();
    base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, [join(process.cwd(), "server/app.mjs"), String(port)], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "test",
        AVIARY_FLEET: fleetPath,
        AVIARY_AUTH: "off",
        AVIARY_HOST: "127.0.0.1",
        AVIARY_PUBLIC_URL: base,
        AVIARY_BOOTSTRAP_ADMIN_ID: "avery",
        AVIARY_BOOTSTRAP_ADMIN_NAME: "Avery Quinn",
        AVIARY_BOOTSTRAP_ADMIN_EMAIL: "avery@example.com",
        AVIARY_ROSTER: join(root, "roster.json"),
        AVIARY_CONTROL_PLANE: join(root, "control-plane.json"),
        AVIARY_AUDIT: auditPath,
        AVIARY_EVENTS_DB: join(root, "events.db"),
        AVIARY_A2A_DB: join(root, "a2a.db"),
        AVIARY_A2A_POLICY: join(root, "a2a-policy.json"),
        AVIARY_RUNTIME_TOKENS: join(root, "tokens.json"),
        AVIARY_OBJECTS_DB: join(root, "objects.db"),
        AVIARY_OBJECTS_DIR: join(root, "objects"),
        AVIARY_PREFS: join(root, "preferences.json"),
        AVIARY_NOTES: join(root, "notes.json"),
        AVIARY_NOTE_BLOBS: join(root, "notes-blobs"),
        AVIARY_AVATARS: join(root, "avatars"),
        AVIARY_PUSH_FILE: join(root, "push.json"),
        ELEVENLABS_API_KEY: "test-key",
        ELEVENLABS_BASE_URL: `http://127.0.0.1:${upstreamPort}`,
        ELEVENLABS_VOICE_ID: "voice-calm",
        ELEVENLABS_MODEL_ID: "eleven_v3",
        ELEVENLABS_CALL_MODEL_ID: "eleven_turbo_v2_5",
        ELEVENLABS_CALL_VOICE_ID: "voice-warm",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    child.stdout?.on("data", (chunk) => (logs += chunk));
    child.stderr?.on("data", (chunk) => (logs += chunk));
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        if ((await fetch(`${base}/healthz`)).ok) break;
      } catch {
        /* bridge is still booting */
      }
      await wait(50);
    }
  }, 20_000);

  afterAll(async () => {
    child?.kill("SIGTERM");
    await wait(150);
    await new Promise<void>((resolve) => upstream?.close(() => resolve()));
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("lists the account's voices from the bridge, caches them and keeps the key off the wire", async () => {
    const response = await fetch(`${base}/api/speech/voices`);
    expect(response.status, logs).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({
      enabled: true,
      defaultVoiceId: "voice-calm",
      modelId: "eleven_v3",
    });
    expect(body.voices).toEqual([
      {
        id: "voice-calm",
        name: "Calm — Neutral Narrator",
        language: "en",
        accent: "american",
        gender: "neutral",
        category: "premade",
      },
      {
        id: "voice-warm",
        name: "Warm — Storyteller",
        language: "en",
        accent: "british",
        category: "premade",
      },
    ]);
    expect(JSON.stringify(body)).not.toContain("test-key");

    const again = await fetch(`${base}/api/speech/voices`);
    expect(again.status).toBe(200);
    const voiceCalls = calls.filter((call) => call.path === "/v1/voices");
    expect(voiceCalls).toHaveLength(1);
    expect(voiceCalls[0].headers["xi-api-key"]).toBe("test-key");
  });

  it("proxies one reply's audio with the selected voice, model and audio tags intact", async () => {
    const text = "[excited] the tests passed [sighs] finally";
    const response = await fetch(`${base}/api/speech/tts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ text, voiceId: "voice-warm" }),
    });
    expect(response.status, logs).toBe(200);
    expect(response.headers.get("content-type")).toBe("audio/mpeg");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(Buffer.from(await response.arrayBuffer()).toString("utf8")).toBe("ID3-fake-audio-bytes");

    const ttsCall = calls.find((call) => call.path.startsWith("/v1/text-to-speech/"));
    expect(ttsCall).toBeTruthy();
    expect(ttsCall?.path).toBe(
      "/v1/text-to-speech/voice-warm/stream?output_format=mp3_44100_128",
    );
    expect(ttsCall?.headers["xi-api-key"]).toBe("test-key");
    expect(JSON.parse(ttsCall?.body ?? "{}")).toEqual({ text, model_id: "eleven_v3" });

    // the audit records the spend, never the reply's words
    const audit = readFileSync(auditPath, "utf8");
    const entry = audit
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { action: string; actor: string; target: string; meta: Record<string, unknown> })
      .find((row) => row.action === "speech.tts");
    expect(entry).toMatchObject({
      action: "speech.tts",
      actor: "avery",
      target: "voice-warm",
      meta: { chars: text.length, model: "eleven_v3" },
    });
    expect(audit).not.toContain("tests passed");
  });

  it("streams call-purpose audio as PCM with the call model and voice, releasing chunks as they arrive", async () => {
    pcmGate = new Promise<void>((resolve) => { releasePcm = resolve; });
    let response: Response;
    try {
      response = await fetch(`${base}/api/speech/tts`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({ text: "hello on the call", purpose: "call" }),
      });
      expect(response.status, logs).toBe(200);
      expect(response.headers.get("content-type")).toBe("audio/pcm");
      expect(response.headers.get("x-audio-sample-rate")).toBe("24000");
      expect(response.headers.get("x-audio-channels")).toBe("1");
      const reader = response.body!.getReader();
      const first = await reader.read();
      expect(Buffer.from(first.value ?? [])).toEqual(Buffer.from([1, 2, 3, 4]));
      releasePcm?.();
      pcmGate = undefined;
      const rest: Buffer[] = [];
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) rest.push(Buffer.from(value));
      }
      expect(Buffer.concat(rest)).toEqual(Buffer.from([5, 6, 7, 8]));
    } finally {
      releasePcm?.();
    }
    const call = calls.filter((entry) => entry.path.includes("pcm_24000")).at(-1);
    expect(call?.path).toBe("/v1/text-to-speech/voice-warm/stream?output_format=pcm_24000");
    expect(JSON.parse(call?.body ?? "{}")).toEqual({ text: "hello on the call", model_id: "eleven_turbo_v2_5" });
    // An agent's own voice and model win over the bridge-wide call voice, still in call-purpose PCM.
    const own = await fetch(`${base}/api/speech/tts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ text: "sounds like me", voiceId: "voice-calm", modelId: "eleven_v4", purpose: "call" }),
    });
    expect(own.status).toBe(200);
    await own.arrayBuffer();
    const byAgent = calls.filter((entry) => entry.path.includes("pcm_24000")).at(-1);
    expect(byAgent?.path).toBe("/v1/text-to-speech/voice-calm/stream?output_format=pcm_24000");
    expect(JSON.parse(byAgent?.body ?? "{}")).toEqual({ text: "sounds like me", model_id: "eleven_v4" });
  });

  it("refuses empty, overlong and malformed requests before spending a provider call", async () => {
    const post = (body: unknown) =>
      fetch(`${base}/api/speech/tts`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify(body),
      });
    expect((await post({ text: "   " })).status).toBe(400);
    expect((await post({ text: "x".repeat(3001) })).status).toBe(400);
    expect((await post({ text: "hello", voiceId: "../nope" })).status).toBe(400);
    const before = calls.filter((call) => call.path.includes("/text-to-speech/")).length;
    await fetch(`${base}/api/speech/tts`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ text: "hello", voiceId: "voice-calm" }),
    });
    const after = calls.filter((call) => call.path.includes("/text-to-speech/")).length;
    expect(after).toBe(before + 1);
  });

  it("maps a provider failure to a quiet 502 without exposing its detail", async () => {
    failTts = true;
    try {
      const response = await fetch(`${base}/api/speech/tts`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({ text: "hello" }),
      });
      expect(response.status).toBe(502);
      const body = await response.json();
      expect(body.error).toContain("could not synthesize");
      expect(JSON.stringify(body)).not.toContain("upstream exploded");
    } finally {
      failTts = false;
    }
  });

  it("caps each person's metered TTS calls with a 429", async () => {
    let status = 0;
    let attempts = 0;
    while (status !== 429 && attempts < 50) {
      attempts += 1;
      const response = await fetch(`${base}/api/speech/tts`, {
        method: "POST",
        headers: { "content-type": "application/json", origin: base },
        body: JSON.stringify({ text: "rate" }),
      });
      status = response.status;
      await response.arrayBuffer().catch(() => undefined);
    }
    expect(status).toBe(429);
    expect(attempts).toBeLessThanOrEqual(40);
    const ttsCalls = calls.filter((call) => call.path.includes("/text-to-speech/"));
    expect(ttsCalls.length).toBeLessThanOrEqual(40);
  });
});
