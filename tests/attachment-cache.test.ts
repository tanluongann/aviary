// @vitest-environment node
// The bridge's cached-attachment rules: a missing or generic MIME is inferred from the filename, PDFs
// and media open inline, and an old cache entry is reused except when it needs the inline form.

import { describe, expect, it } from "vitest";
import {
  attachmentCacheIds,
  attachmentMimeOfName,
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
