// @vitest-environment node
// The bridge's cached-attachment rules: a missing or generic MIME is inferred from the filename, PDFs
// and media open inline, and an old cache entry is reused except when it needs the inline form.

import { describe, expect, it } from "vitest";
import {
  attachmentCacheIds,
  attachmentMimeOfName,
  bridgeAttachmentUrl,
  bridgeEventAttachments,
  isInlineAttachmentMime,
  reusableLegacyAttachment,
} from "../server/attachment-cache.mjs";

describe("attachment cache rules", () => {
  it("infers MIME from a filename, case-insensitively", () => {
    expect(attachmentMimeOfName("song.mp3")).toBe("audio/mpeg");
    expect(attachmentMimeOfName("CleanShot 2026-12-28 at 12.47.07_2x.png")).toBe("image/png");
    expect(attachmentMimeOfName("report.PDF")).toBe("application/pdf");
    expect(attachmentMimeOfName("archive.unknown")).toBeUndefined();
    expect(attachmentMimeOfName("noextension")).toBeUndefined();
  });

  it("serves media and PDF inline, everything else as a download", () => {
    for (const type of ["image/png", "audio/mpeg", "video/mp4", "application/pdf", "application/x-pdf"]) {
      expect(isInlineAttachmentMime(type), type).toBe(true);
    }
    for (const type of ["text/html", "application/octet-stream", "text/plain", "application/zip"]) {
      expect(isInlineAttachmentMime(type), type).toBe(false);
    }
    expect(isInlineAttachmentMime("audio/webm;codecs=opus")).toBe(true);
  });

  it("gives every attachment a stable v2 id distinct from the pre-inline legacy id", () => {
    const first = attachmentCacheIds("fennel", "s1", "7-0");
    expect(attachmentCacheIds("fennel", "s1", "7-0")).toEqual(first);
    expect(first.objectId).not.toBe(first.legacyId);
    expect(first.objectId).toMatch(/^att_[a-f0-9]{32}$/);
    expect(attachmentCacheIds("fennel", "s1", "7-1").objectId).not.toBe(first.objectId);
  });

  it("reuses ordinary legacy copies but re-caches PDFs and octet-stream entries", () => {
    expect(reusableLegacyAttachment({ id: "old", mime: "audio/mpeg" })).toEqual({ id: "old", mime: "audio/mpeg" });
    expect(reusableLegacyAttachment({ id: "old", mime: "image/png" })).toEqual({ id: "old", mime: "image/png" });
    expect(reusableLegacyAttachment({ id: "old", mime: "application/pdf" })).toBeUndefined();
    expect(reusableLegacyAttachment({ id: "old", mime: "application/x-pdf" })).toBeUndefined();
    expect(reusableLegacyAttachment({ id: "old", mime: "application/octet-stream" })).toBeUndefined();
    expect(reusableLegacyAttachment({ id: "old", mime: "" })).toBeUndefined();
    expect(reusableLegacyAttachment(undefined)).toBeUndefined();
  });
});

describe("attachment URLs on live events", () => {
  it("names the bridge's agent-scoped route, encoding each path segment", () => {
    expect(bridgeAttachmentUrl("fennel", "aviary one", "12-0")).toBe("/api/attachments/fennel/aviary%20one/12-0");
  });

  it("rewrites plugin-relative pointers in item and say payloads without touching other URLs", () => {
    const data = {
      sessionId: "s1",
      items: [
        {
          id: "u-5",
          role: "user",
          text: "",
          attachments: [
            { id: "5-0", kind: "image", url: "/attachments/s1/5-0", mime: "image/png" },
            { id: "5-1", kind: "image", url: "https://example.test/pic.png" },
            { id: "5-2", kind: "ui", url: "", html: "<p>x</p>" },
          ],
        },
        { id: "a-6", role: "assistant", text: "done" },
      ],
    };
    const next = bridgeEventAttachments("fennel", "aviary/item", data) as typeof data;
    expect(next.items[0].attachments).toEqual([
      { id: "5-0", kind: "image", url: "/api/attachments/fennel/s1/5-0", mime: "image/png" },
      { id: "5-1", kind: "image", url: "https://example.test/pic.png" },
      { id: "5-2", kind: "ui", url: "", html: "<p>x</p>" },
    ]);
    expect(next.items[1]).toBe(data.items[1]);
    // the input payload is not mutated in place
    const original = data.items[0] as { attachments: Array<{ url: string }> };
    expect(original.attachments[0]?.url).toBe("/attachments/s1/5-0");
    // a say payload carries a singular item
    const say = bridgeEventAttachments("fennel", "aviary/say", {
      sessionId: "s1",
      item: { id: "say-1", attachments: [{ id: "9-0", kind: "file", url: "/attachments/s1/9-0" }] },
    }) as { item: { attachments: Array<{ url: string }> } };
    expect(say.item.attachments[0].url).toBe("/api/attachments/fennel/s1/9-0");
  });

  it("leaves already-bridged URLs, unrelated events and missing payloads alone", () => {
    const bridged = {
      sessionId: "s1",
      items: [{ id: "u-5", attachments: [{ id: "5-0", url: "/api/attachments/fennel/s1/5-0" }] }],
    };
    expect(bridgeEventAttachments("fennel", "aviary/item", bridged)).toBe(bridged);
    const host = { sessionId: "s1", items: [{ id: "u-5", attachments: [{ id: "5-0", url: "/attachments/s1/5-0" }] }] };
    expect(bridgeEventAttachments("fennel", "user/message", host)).toBe(host);
    expect(bridgeEventAttachments("fennel", "aviary/item", null)).toBeNull();
    const noSession = { items: [{ attachments: [{ url: "/attachments/s1/5-0" }] }] };
    expect(bridgeEventAttachments("fennel", "aviary/item", noSession)).toBe(noSession);
    // an attachment without an id still resolves from the pointer's own tail
    const tail = bridgeEventAttachments("fennel", "aviary/item", {
      sessionId: "s1",
      items: [{ attachments: [{ url: "/attachments/s1/5-0" }] }],
    }) as { items: Array<{ attachments: Array<{ url: string }> }> };
    expect(tail.items[0].attachments[0].url).toBe("/api/attachments/fennel/s1/5-0");
  });
});
