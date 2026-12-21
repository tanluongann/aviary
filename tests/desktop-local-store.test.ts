// @vitest-environment node
// Electron-owned persistence: SQLite key/value cache + content-addressed blob cache (node:sqlite).

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { openLocalStore } from "../desktop/local-store.mjs";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "aviary-local-store-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the Electron local store", () => {
  it("keeps scoped key/value cache across reopen and lists by prefix", () => {
    const dir = tempDir();
    const store = openLocalStore({ dir, maxValueBytes: 15 });
    store.set("aviary.user.avery.fleet", JSON.stringify({ agents: [] }));
    store.set("aviary.user.avery.stream", "42");
    store.set("aviary.user.other.stream", "7");
    expect(store.get("aviary.user.avery.stream")).toBe("42");
    expect(store.keys("aviary.user.avery.")).toEqual([
      "aviary.user.avery.fleet",
      "aviary.user.avery.stream",
    ]);
    store.remove("aviary.user.avery.fleet");
    expect(store.get("aviary.user.avery.fleet")).toBeNull();
    expect(() => store.set("too-big", "x".repeat(20))).toThrow();
    store.close();

    const reopened = openLocalStore({ dir, maxValueBytes: 15 });
    expect(reopened.get("aviary.user.avery.stream")).toBe("42");
    expect(reopened.stats().values).toBe(2);
    reopened.close();
  });

  it("stores blobs content-addressed under userData and reuses them by stable key", () => {
    const dir = tempDir();
    const store = openLocalStore({ dir });
    const key = "/api/attachments/fennel/s1/1282-1";
    expect(store.cachedBlobUrl(key)).toBeNull();
    const put = store.putBlob(key, Buffer.from("hello-bytes"), "audio/webm", "https://aviary.example.com" + key);
    expect(put).toMatchObject({ mime: "audio/webm", size: 11 });
    expect(put.url).toMatch(/^aviary-blob:\/\/media\/[a-f0-9]{32}$/);
    expect(store.cachedBlobUrl(key)).toBe(put.url);
    const id = put.url.split("/").pop()!;
    expect(store.readBlob(id)?.bytes.toString()).toBe("hello-bytes");
    const second = store.putBlob(key, Buffer.from("ignored-new"), "audio/webm");
    expect(second.sha256).not.toBe(put.sha256);
    expect(readdirSync(join(dir, "blobs")).filter((file) => file.endsWith(".bin"))).toHaveLength(1);
    store.close();
  });

  it("never stores a null MIME as the content type", () => {
    const dir = tempDir();
    const store = openLocalStore({ dir });
    const put = store.putBlob("/api/sessions/s/artifacts/page.html", Buffer.from("<h1>hi</h1>"), null);
    expect(put.mime).toBe("application/octet-stream");
    const id = put.url.split("/").pop()!;
    expect(store.readBlob(id)?.mime).toBe("application/octet-stream");
    store.close();
  });

  it("evicts the least recently used blob when the byte budget is exceeded", () => {
    const dir = tempDir();
    const store = openLocalStore({ dir, maxBlobBytes: 10 });
    const a = store.putBlob("/a", Buffer.alloc(6, 1), "image/png");
    const b = store.putBlob("/b", Buffer.alloc(6, 2), "image/png");
    // 12 bytes > 10: the oldest (/a) is evicted, /b stays.
    expect(store.cachedBlobUrl("/a")).toBeNull();
    expect(store.cachedBlobUrl("/b")).toBe(b.url);
    expect(a.url).not.toBe(b.url);
    store.close();
  });
});
