// Naming and cache-identity rules for attachments the bridge copies from a runtime into the object
// store. Kept pure so the server and its tests agree on when a cached copy is reusable.

import { createHash } from "node:crypto";

/** A file extension's MIME type, for when the plugin or an older sidecar only gave a filename. */
export const ATTACHMENT_TYPES_BY_EXT = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  svg: "image/svg+xml",
  mp3: "audio/mpeg",
  m4a: "audio/mp4",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  flac: "audio/flac",
  aac: "audio/aac",
  weba: "audio/webm",
  mp4: "video/mp4",
  m4v: "video/x-m4v",
  webm: "video/webm",
  mov: "video/quicktime",
  ogv: "video/ogg",
  pdf: "application/pdf",
};

export function attachmentMimeOfName(name) {
  const ext = String(name ?? "").split(/[?#]/)[0].split(".").pop()?.toLowerCase() ?? "";
  return ATTACHMENT_TYPES_BY_EXT[ext];
}

/** Media and PDFs open in a frame or player inline; HTML and other files stay downloads. */
export function isInlineAttachmentMime(mime) {
  const type = String(mime ?? "").split(";")[0].trim().toLowerCase();
  return /^(image|audio|video)\//.test(type) || type === "application/pdf" || type === "application/x-pdf";
}

/**
 * Two object ids: v2 is current, the unversioned one predates serving PDFs inline. A cached PDF was
 * written with an `attachment` disposition, which stops the content panel's frame from rendering it,
 * so PDFs re-cache once under the current id while every other old copy is reused as is.
 */
export function attachmentCacheIds(agentId, sessionId, attachmentId) {
  const cacheKey = `att:${agentId}:${sessionId}:${attachmentId}`;
  return {
    cacheKey,
    objectId: `att_${createHash("sha256").update(`${cacheKey}:v2`).digest("hex").slice(0, 32)}`,
    legacyId: `att_${createHash("sha256").update(cacheKey).digest("hex").slice(0, 32)}`,
  };
}

/**
 * Whether an older cached object can be reused as is. PDFs were cached as downloads, and an early
 * octet-stream copy has neither a playable MIME nor an inline disposition; both re-cache once.
 */
export function reusableLegacyAttachment(file) {
  if (!file) return undefined;
  const type = String(file.mime ?? "").toLowerCase();
  if (!type || type === "application/octet-stream" || type === "application/pdf" || type === "application/x-pdf") {
    return undefined;
  }
  return file;
}
