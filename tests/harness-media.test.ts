// The DSH plugin's media projection: a host may name a video explicitly or call it a file with a video
// mime, and a voice note has no caption at all. Both must become rows the window can render.

import { describe, expect, it } from "vitest";
import { attachmentKind, attachmentMime, attachmentsOf, projectEvents, withUploads } from "../harness-plugin/lib/sessions.js";

const t = (n: number) => 1796339924000 + n * 1000;

describe("attachment kinds", () => {
  it("reads a video part, and a file whose mime is video", () => {
    expect(attachmentKind({ type: "video", mimeType: "video/mp4" })).toBe("video");
    expect(attachmentKind({ type: "file", mime: "video/webm" })).toBe("video");
    expect(attachmentKind({ type: "file", mime: "audio/ogg" })).toBe("audio");
    expect(attachmentKind({ type: "file", mime: "image/png" })).toBe("image");
    expect(attachmentKind({ type: "file", mime: "application/pdf" })).toBe("file");
  });

  it("infers the kind and mime from the filename when the host sent octet-stream", () => {
    expect(attachmentMime({ type: "file", mimeType: "application/octet-stream", name: "song.mp3" })).toBe("audio/mpeg");
    expect(attachmentMime({ type: "file", mimeType: "application/octet-stream", path: "/inbox/s/abc-0-shot.png" })).toBe("image/png");
    expect(attachmentKind({ type: "file", mimeType: "application/octet-stream", name: "song.mp3" })).toBe("audio");
    expect(attachmentKind({ type: "file", mimeType: "application/octet-stream", name: "screenshot.png" })).toBe("image");
    expect(attachmentsOf("s1", 2, [{ type: "file", mimeType: "application/octet-stream", name: "shot.png" }])[0]).toMatchObject({
      kind: "image",
      mime: "image/png",
    });
  });

  it("ignores a ui part without markup, and anything unknown", () => {
    expect(attachmentKind({ type: "ui" })).toBeUndefined();
    expect(attachmentKind({ type: "reasoning", text: "x" })).toBeUndefined();
  });

  it("carries kind, url, mime and duration", () => {
    expect(attachmentsOf("s1", 7, [{ type: "audio", mimeType: "audio/ogg", durationMs: 9000, name: "note.ogg" }])).toEqual([
      {
        id: "7-0",
        kind: "audio",
        url: "/attachments/s1/7-0",
        mime: "audio/ogg",
        alt: "note.ogg",
        title: "note.ogg",
        durationMs: 9000,
      },
    ]);
  });
});

describe("uploaded files in a human message", () => {
  it("drops the model's Attached pointer from the shown words and keeps the file as an attachment", () => {
    const path = "/home/agent/workspace/inbox/aviary-s1/abc-0-shot.png";
    const events = withUploads(
      [
        {
          type: "user/message",
          seq: 5,
          time: t(5),
          data: {
            id: "msg-1",
            source: { kind: "user" },
            content: [{ type: "text", text: `look at this\n\nAttached:\n- shot.png: ${path}` }],
          },
        },
      ],
      new Map([["msg-1", [{ name: "shot.png", mime: "application/octet-stream", kind: "image", path }]]]),
    );
    const { items } = projectEvents(events, "s1");
    expect(items).toHaveLength(1);
    expect(items[0].text).toBe("look at this");
    expect(items[0].attachments).toEqual([
      expect.objectContaining({ kind: "image", mime: "image/png", title: "shot.png", url: "/attachments/s1/5-1" }),
    ]);
  });

  it("keeps a file-only message as an attachment row with no pointer bubble", () => {
    const path = "/home/agent/workspace/inbox/aviary-s1/abc-0-song.mp3";
    const events = withUploads(
      [
        {
          type: "user/message",
          seq: 6,
          time: t(6),
          data: {
            id: "msg-2",
            source: { kind: "user" },
            content: [{ type: "text", text: `Attached:\n- song.mp3: ${path}` }],
          },
        },
      ],
      new Map([["msg-2", [{ name: "song.mp3", mime: "audio/mpeg", kind: "audio", path }]]]),
    );
    const { items } = projectEvents(events, "s1");
    expect(items[0].text).toBe("");
    expect(items[0].attachments?.[0]).toMatchObject({ kind: "audio", mime: "audio/mpeg", title: "song.mp3" });
  });
});

describe("media-only rows", () => {
  it("keeps a voice note with no text", () => {
    const { items } = projectEvents(
      [
        {
          type: "user/message",
          seq: 3,
          time: t(3),
          data: { source: { kind: "user" }, content: [{ type: "audio", mimeType: "audio/ogg" }] },
        },
      ],
      "s1",
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "u-3", role: "user", text: "" });
    expect(items[0].attachments?.[0]).toMatchObject({ kind: "audio", mime: "audio/ogg" });
  });

  it("marks a video row as video even when the host says file", () => {
    const { items } = projectEvents(
      [
        {
          type: "assistant/message",
          seq: 4,
          time: t(4),
          data: { message: { role: "assistant", content: [{ type: "file", mime: "video/mp4", name: "clip.mp4" }] } },
        },
      ],
      "s1",
    );
    expect(items[0].attachments?.[0]).toMatchObject({ kind: "video", mime: "video/mp4", title: "clip.mp4" });
  });
});
