// The DSH plugin's media projection: a host may name a video explicitly or call it a file with a video
// mime, and a voice note has no caption at all. Both must become rows the window can render.

import { describe, expect, it } from "vitest";
import { attachmentKind, attachmentsOf, projectEvents } from "../harness-plugin/lib/sessions.js";

const t = (n: number) => 1796339924000 + n * 1000;

describe("attachment kinds", () => {
  it("reads a video part, and a file whose mime is video", () => {
    expect(attachmentKind({ type: "video", mimeType: "video/mp4" })).toBe("video");
    expect(attachmentKind({ type: "file", mime: "video/webm" })).toBe("video");
    expect(attachmentKind({ type: "file", mime: "audio/ogg" })).toBe("audio");
    expect(attachmentKind({ type: "file", mime: "image/png" })).toBe("image");
    expect(attachmentKind({ type: "file", mime: "application/pdf" })).toBe("file");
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
