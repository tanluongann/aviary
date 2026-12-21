// @vitest-environment node
// The delivery primitives: a durable resumable event log and the object-store ticket/promote/sign
// flow (local filesystem backend here; the S3 backend shares the same contract).

import { createHash, generateKeyPairSync } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEventLog } from "../server/event-log.mjs";
import { createObjectStore, signCloudFrontUrl } from "../server/object-store.mjs";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "aviary-delivery-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the durable event log", () => {
  it("numbers events monotonically, filters replay by cursor and agent, and survives reopening", () => {
    const path = join(tempDir(), "events.db");
    const log = createEventLog({ path, retention: 100 });
    const first = log.append({ type: "aviary/say", agent: "fennel", sessionId: "s1", data: { text: "one" } });
    const second = log.append({ type: "aviary/say", agent: "hazel", sessionId: "s2", data: { text: "two" } });
    const third = log.append({ type: "aviary/closed", agent: "fennel", sessionId: "s1", data: { closed: true } });
    expect([first.seq, second.seq, third.seq]).toEqual([1, 2, 3]);
    expect(first.id).toMatch(/^evt_/);
    expect(first).toMatchObject({ type: "aviary/say", agent: "fennel", sessionId: "s1", data: { text: "one" } });

    const fromOne = log.replay({ after: 1 });
    expect(fromOne.reset).toBe(false);
    expect(fromOne.events.map((event) => event.seq)).toEqual([2, 3]);
    const fennel = log.replay({ after: 0, agents: ["fennel"] });
    expect(fennel.events.map((event) => event.sessionId)).toEqual(["s1", "s1"]);
    expect(fennel.events.every((event) => event.agent === "fennel")).toBe(true);
    log.close();

    const reopened = createEventLog({ path, retention: 100 });
    expect(reopened.stats()).toMatchObject({ oldest: 1, latest: 3 });
    expect(reopened.replay({ after: 2 }).events[0]).toMatchObject({ seq: 3, type: "aviary/closed" });
    reopened.close();
  });

  it("signals reset instead of silently skipping events lost from the retained window", () => {
    const log = createEventLog({ retention: 3 });
    for (let index = 0; index < 5; index += 1) {
      log.append({ type: "aviary/say", agent: "fennel", data: { index } });
    }
    expect(log.stats()).toMatchObject({ oldest: 3, latest: 5 });
    // 1 is gone; after 1 needs 2..3 which were pruned → reset.
    expect(log.replay({ after: 1 }).reset).toBe(true);
    // 2 is the last retained event before 3; after 2 has no gap.
    expect(log.replay({ after: 2 }).reset).toBe(false);
    expect(log.replay({ after: 2 }).events.map((event) => event.seq)).toEqual([3, 4, 5]);
    // A cursor from a replaced/older database is also a reset, not an empty tail.
    expect(log.replay({ after: 99 }).reset).toBe(true);
    log.close();
  });

  it("notifies live subscribers in append order and isolates listener failures", () => {
    const log = createEventLog();
    const seen: number[] = [];
    log.subscribe(() => {
      throw new Error("broker failure");
    });
    const off = log.subscribe((event) => seen.push(event.seq));
    log.append({ type: "turn/start", agent: "fennel", sessionId: "s1" });
    log.append({ type: "turn/end", agent: "fennel", sessionId: "s1" });
    off();
    log.append({ type: "turn/start", agent: "fennel", sessionId: "s1" });
    expect(seen).toEqual([1, 2]);
    log.close();
  });
});

describe("the object store", () => {
  it("issues an upload ticket, promotes a verified object, and signs a short-lived download", async () => {
    const dir = tempDir();
    const store = createObjectStore({
      backend: "local",
      dbPath: ":memory:",
      localDir: dir,
      localSecret: "test-secret",
      maxBytes: 1024,
      uploadTtlSeconds: 60,
      downloadTtlSeconds: 60,
    });
    const ticket = await store.createUpload({
      agent: "fennel",
      sessionId: "s1",
      owner: "user-1",
      name: "notes.txt",
      mime: "text/plain",
      size: 11,
    });
    expect(ticket).toMatchObject({ status: "pending", name: "notes.txt", mime: "text/plain", size: 11 });
    expect(ticket.upload.method).toBe("PUT");
    expect(ticket.upload.url).toBe(`/api/uploads/${ticket.id}/content`);

    // Another owner cannot complete it.
    await expect(store.completeUpload({ id: ticket.id, owner: "user-2" })).rejects.toMatchObject({ status: 404 });

    await store.writeLocalUpload(ticket.id, Buffer.from("hello world"));
    const file = await store.completeUpload({ id: ticket.id, owner: "user-1" });
    expect(file).toMatchObject({
      id: ticket.id,
      status: "active",
      name: "notes.txt",
      mime: "text/plain",
      size: 11,
      sha256: createHash("sha256").update("hello world").digest("hex"),
    });
    expect(store.getFile(ticket.id)).toMatchObject({ status: "active" });

    const signed = await store.downloadUrl(ticket.id);
    const parsed = new URL(signed.url, "https://example.invalid");
    const exp = parsed.searchParams.get("exp")!;
    const sig = parsed.searchParams.get("sig")!;
    expect(store.verifyLocalDownload(ticket.id, exp, sig)).toBe(true);
    expect(store.verifyLocalDownload(ticket.id, exp, "0".repeat(64))).toBe(false);
    expect(store.verifyLocalDownload(ticket.id, "1", sig)).toBe(false);

    const row = store.getRawRow(ticket.id)!;
    const whole = await store.readLocalObject(row);
    expect(whole.bytes.toString()).toBe("hello world");
    const slice = await store.readLocalObject(row, { range: "bytes=0-4" });
    expect(slice.status).toBe(206);
    expect(slice.bytes.toString()).toBe("hello");
    expect(slice.headers["content-range"]).toBe("bytes 0-4/11");
    store.close();
  });

  it("keeps the base MIME for recorder types that carry parameters", async () => {
    const store = createObjectStore({ backend: "local", dbPath: ":memory:", localDir: tempDir(), maxBytes: 1024 });
    const ticket = await store.createUpload({
      agent: "fennel",
      owner: "u",
      name: "voice-note.webm",
      mime: "audio/webm;codecs=opus",
      size: 5,
    });
    expect(ticket.mime).toBe("audio/webm");
    expect(ticket.upload.headers).toMatchObject({ "content-type": "audio/webm" });
    store.close();
  });

  it("rejects a size mismatch and oversized upload, and marks the ticket failed", async () => {
    const store = createObjectStore({ backend: "local", dbPath: ":memory:", localDir: tempDir(), maxBytes: 16 });
    const mismatch = await store.createUpload({ agent: "fennel", owner: "u", name: "a.txt", mime: "text/plain", size: 5 });
    await store.writeLocalUpload(mismatch.id, Buffer.from("longer than five"));
    await expect(store.completeUpload({ id: mismatch.id, owner: "u" })).rejects.toMatchObject({ status: 400 });
    expect(store.getFile(mismatch.id)).toBeUndefined();

    await expect(
      store.createUpload({ agent: "fennel", owner: "u", name: "big.bin", mime: "application/octet-stream", size: 100 }),
    ).rejects.toMatchObject({ status: 413 });
    await expect(store.createUpload({ agent: "../boss", owner: "u", name: "x" })).rejects.toMatchObject({ status: 400 });
    store.close();
  });

  it("signs CloudFront URLs with the policy, signature and key-pair id CloudFront expects", () => {
    const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const expiresAt = new Date("2026-12-15T12:00:00Z");
    const url = signCloudFrontUrl({
      url: "https://files.example.com/objects/fennel/s1/f.txt",
      keyPairId: "K123",
      privateKey: privateKey.export({ type: "pkcs1", format: "pem" }).toString(),
      expiresAt,
    });
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://files.example.com/objects/fennel/s1/f.txt");
    expect(parsed.searchParams.get("Key-Pair-Id")).toBe("K123");
    expect(parsed.searchParams.get("Signature")).toBeTruthy();
    const policy = Buffer.from(
      parsed.searchParams.get("Policy")!.replace(/-/g, "+").replace(/_/g, "=").replace(/~/g, "/"),
      "base64",
    ).toString("utf8");
    expect(JSON.parse(policy)).toMatchObject({
      Statement: [
        {
          Resource: "https://files.example.com/objects/fennel/s1/f.txt",
          Condition: { DateLessThan: { "AWS:EpochTime": Math.floor(expiresAt.getTime() / 1000) } },
        },
      ],
    });
  });
});

describe("attachment object cache", () => {
  it("stores runtime bytes once and returns a signed download for subsequent reads", async () => {
    const store = createObjectStore({ backend: "local", dbPath: ":memory:", localDir: tempDir(), localSecret: "s" });
    const bytes = Buffer.from("RIFF....WEBM");
    const first = await store.cacheObject({
      id: "att_test",
      agent: "fennel",
      sessionId: "s1",
      name: "voice-note.webm",
      mime: "audio/webm",
      disposition: "inline",
      bytes,
    });
    expect(first).toMatchObject({ id: "att_test", status: "active", mime: "audio/webm", size: bytes.length });
    const second = await store.cacheObject({
      id: "att_test",
      agent: "fennel",
      sessionId: "s1",
      name: "voice-note.webm",
      mime: "audio/webm",
      bytes: Buffer.from("changed-but-ignored"),
    });
    expect(second).toMatchObject({ id: "att_test", size: bytes.length });
    const signed = await store.downloadUrl("att_test");
    expect(signed.url).toContain("/api/files/att_test/content");
    store.close();
  });
});
