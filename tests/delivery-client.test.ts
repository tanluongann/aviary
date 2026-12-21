// @vitest-environment jsdom
// The browser's direct-upload flow: request a ticket, PUT the bytes to storage, complete, then send
// the object reference (never the bytes) with the message.

import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpConnector } from "../src/lib/httpConnector";
import type { OutgoingFile } from "../src/types";

const reply = (status: number, body: unknown) =>
  ({
    ok: status >= 200 && status < 300,
    status,
    statusText: String(status),
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: new Headers({ "content-type": "application/json" }),
  }) as Response;

afterEach(() => vi.unstubAllGlobals());

describe("direct object upload", () => {
  it("uploads through a ticket and sends only the object reference with the message", async () => {
    const calls: Array<{ url: string; method?: string; headers?: Record<string, string>; body?: unknown }> = [];
    const responses: Response[] = [
      reply(201, {
        id: "file_abc",
        name: "notes.txt",
        mime: "text/plain",
        size: 5,
        status: "pending",
        upload: {
          url: "/api/uploads/file_abc/content",
          method: "PUT",
          headers: { "content-type": "text/plain" },
          expiresAt: "2026-12-15T12:10:00.000Z",
        },
      }),
      reply(200, { ok: true }),
      reply(200, { id: "file_abc", name: "notes.txt", mime: "text/plain", size: 5, url: "/api/files/file_abc" }),
      reply(200, { accepted: true, mode: "turn" }),
    ];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const body =
          typeof init?.body === "string"
            ? JSON.parse(init.body)
            : init?.body instanceof Blob
              ? await new Promise<string>((resolve, reject) => {
                  const reader = new FileReader();
                  reader.onload = () => resolve(String(reader.result ?? ""));
                  reader.onerror = () => reject(reader.error);
                  reader.readAsText(init.body as Blob);
                })
              : undefined;
        calls.push({
          url,
          method: init?.method,
          headers: init?.headers as Record<string, string> | undefined,
          body,
        });
        return responses.shift() ?? reply(500, { error: "unexpected request" });
      }),
    );

    const connector = new HttpConnector();
    const file: OutgoingFile = {
      blob: new Blob(["hello"], { type: "text/plain" }),
      name: "notes.txt",
      mime: "text/plain",
    };
    const uploaded = await connector.uploadFile!("fennel", "dsh-fennel", "s1", file);
    expect(uploaded).toEqual({ id: "file_abc", name: "notes.txt", mime: "text/plain", size: 5, url: "/api/files/file_abc" });

    expect(calls[0]).toMatchObject({
      url: "/api/uploads",
      method: "POST",
      body: { agent: "fennel", sessionId: "s1", name: "notes.txt", mime: "text/plain", size: 5 },
    });
    expect(calls[1]).toMatchObject({
      url: "/api/uploads/file_abc/content",
      method: "PUT",
      headers: { "content-type": "text/plain" },
      body: "hello",
    });
    expect(calls[2]).toMatchObject({ url: "/api/uploads/file_abc/complete", method: "POST" });

    const sent = await connector.sendMessage("fennel", "dsh-fennel", "s1", "see attached", "turn", undefined, [file], [uploaded]);
    expect(sent).toBe("turn");
    expect(calls[3]).toMatchObject({
      url: "/api/sessions/s1/messages?agent=fennel",
      method: "POST",
      body: {
        text: "see attached",
        mode: "turn",
        files: [{ id: "file_abc", name: "notes.txt", mime: "text/plain" }],
      },
    });
  });

  it("refuses to upload when the bridge rejects the ticket", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => reply(403, { error: "no send grant" })));
    const connector = new HttpConnector();
    await expect(
      connector.uploadFile!("fennel", "dsh-fennel", "s1", {
        blob: new Blob(["x"]),
        name: "x.txt",
        mime: "text/plain",
      }),
    ).rejects.toThrow("no send grant");
  });
});
