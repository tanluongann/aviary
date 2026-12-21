import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { noticeFor } from "../server/push-notice.mjs";
import { createPush } from "../server/push.mjs";

const dirs: string[] = [];
function tempFile(): string {
  const dir = mkdtempSync(join(tmpdir(), "aviary-push-"));
  dirs.push(dir);
  return join(dir, "push.json");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const subscription = (endpoint = "https://push.example/abc") => ({
  endpoint,
  keys: { p256dh: "B".repeat(32), auth: "A".repeat(16) },
});

describe("web push", () => {
  it("mints a VAPID keypair once and reuses it", () => {
    const file = tempFile();
    const first = createPush({ file, send: vi.fn() });
    const second = createPush({ file, send: vi.fn() });
    expect(first.publicKey).toBeTruthy();
    expect(second.publicKey).toBe(first.publicKey);
  });

  it("keeps one subscription per endpoint, hard-caps the list and removes gone devices", async () => {
    const file = tempFile();
    const send = vi
      .fn()
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(Object.assign(new Error("gone"), { statusCode: 410 }));
    const push = createPush({ file, send });
    expect(push.subscribe("avery", subscription())).toBe(1);
    expect(push.subscribe("avery", subscription())).toBe(1);
    expect(push.subscribe("avery", subscription("https://push.example/def"))).toBe(2);
    expect(send).not.toHaveBeenCalled();

    const result = await push.sendTo("avery", { title: "Aviary", body: "hi", url: "/?agent=fennel" });
    expect(send).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ sent: 1, removed: 1 });
    expect(push.subscriptionsFor("avery")).toHaveLength(1);

    for (let index = 0; index < 12; index += 1) push.subscribe("avery", subscription(`https://push.example/${index}`));
    expect(push.subscriptionsFor("avery")).toHaveLength(10);

    const endpoint = push.subscriptionsFor("avery")[0].endpoint;
    expect(push.unsubscribe("avery", endpoint)).toBe(1);
    expect(push.unsubscribe("avery", "https://push.example/none")).toBe(0);
  });

  it("refuses non-https endpoints and malformed keys", () => {
    const push = createPush({ file: tempFile(), send: vi.fn() });
    expect(() => push.subscribe("avery", { endpoint: "http://push.example/abc", keys: subscription().keys })).toThrow(/https/);
    expect(() => push.subscribe("avery", { endpoint: "https://push.example/abc", keys: { p256dh: "short", auth: "short" } })).toThrow(/keys/);
    expect(() => push.subscribe("avery", { endpoint: "https://push.example/abc" } as never)).toThrow(/keys/);
  });
});

describe("which runtime events ask for a push", () => {
  const turnEnd = (reason: unknown) => ({ sessionId: "s1", event: { data: { reason } } });

  it("asks for one when a turn ends, and says so when it failed", () => {
    expect(noticeFor("turn/end", turnEnd({ kind: "success" }))).toEqual({ sessionId: "s1" });
    expect(noticeFor("turn/end", turnEnd({ kind: "error", error: { message: "provider is down" } }))).toEqual({
      sessionId: "s1",
      failure: "provider is down",
    });
  });

  it("asks for one when a background task is done or failed, not while it runs", () => {
    expect(noticeFor("aviary/progress", { sessionId: "s1", task: { state: "running", label: "render" } })).toBeUndefined();
    expect(noticeFor("aviary/progress", { sessionId: "s1", task: { state: "done", label: "render" } })).toEqual({
      sessionId: "s1",
      task: true,
    });
    expect(noticeFor("aviary/progress", { sessionId: "s1", task: { state: "failed" } })).toEqual({
      sessionId: "s1",
      task: true,
      failure: "A task failed",
    });
  });

  it("asks for one for a line the agent sent a person on purpose, and not for a line said mid-turn", () => {
    expect(noticeFor("aviary/say", { sessionId: "s1", notify: true, item: { text: "the build is green" } })).toEqual({
      sessionId: "s1",
      message: true,
    });
    expect(noticeFor("aviary/say", { sessionId: "s1", notify: false, item: { text: "still working" } })).toBeUndefined();
    expect(noticeFor("aviary/say", { sessionId: "s1", item: { text: "still working" } })).toBeUndefined();
  });

  it("asks for nothing without a session, or for any other event", () => {
    expect(noticeFor("turn/end", { event: { data: { reason: { kind: "success" } } } })).toBeUndefined();
    expect(noticeFor("aviary/say", { notify: true })).toBeUndefined();
    expect(noticeFor("item", { sessionId: "s1" })).toBeUndefined();
    expect(noticeFor("turn/end", undefined)).toBeUndefined();
  });
});
