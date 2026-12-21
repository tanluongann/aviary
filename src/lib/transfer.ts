// Getting a file out of Aviary and onto the device — or into another app.
//
// The click happens in the renderer, but the actual transfer belongs to the platform: the macOS
// shell asks its native save dialog / share sheet (with the main process fetching through the
// authenticated session), while a browser or installed PWA uses a download and the Web Share API.
// Every surface goes through this one vocabulary so a picture, a document and a file behave alike.

import type { Artifact, Attachment } from "../types";
import { tabFromArtifact, type ContentKind, type ContentTab } from "./content";
import { desktopBridge } from "./desktop";

export type TransferKind = ContentKind | "video" | "audio";

export interface TransferSource {
  /** bytes served by a URL (relative to Aviary, or an absolute URL) */
  url?: string;
  /** inline document text, for an artifact or a rendered payload */
  text?: string;
  /** the suggested filename; the extension is added from the MIME/kind when missing */
  filename?: string;
  title?: string;
  mime?: string;
  kind?: TransferKind;
  /** a webpage link shared as a link rather than fetched as a file */
  link?: string;
}

export interface TransferResult {
  ok: boolean;
  canceled?: boolean;
  error?: string;
}

const MIME_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
  "image/avif": "avif",
  "image/svg+xml": "svg",
  "image/heic": "heic",
  "image/heif": "heif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  "video/quicktime": "mov",
  "video/x-matroska": "mkv",
  "audio/mpeg": "mp3",
  "audio/mp4": "m4a",
  "audio/ogg": "ogg",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/webm": "webm",
  "audio/flac": "flac",
  "application/pdf": "pdf",
  "application/zip": "zip",
  "application/json": "json",
  "application/xml": "xml",
  "text/markdown": "md",
  "text/x-markdown": "md",
  "text/plain": "txt",
  "text/html": "html",
  "text/css": "css",
  "text/csv": "csv",
  "text/javascript": "js",
  "application/javascript": "js",
  "application/yaml": "yaml",
  "application/x-yaml": "yaml",
};

const KIND_EXTENSIONS: Partial<Record<TransferKind, string>> = {
  html: "html",
  markdown: "md",
  text: "txt",
  image: "png",
  video: "mp4",
  audio: "ogg",
};

const mimeKey = (mime?: string) => (mime ?? "").split(";")[0].trim().toLowerCase();

/** The file extension for a MIME type, when we know one. */
export function extensionForMime(mime?: string): string | undefined {
  return MIME_EXTENSIONS[mimeKey(mime)];
}

/** A filename that cannot escape a directory and keeps its extension. */
export function safeTransferName(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+/, "")
    .slice(0, 180)
    .trim()
    .replace(/[. ]+$/g, "");
  return cleaned && cleaned !== "." && cleaned !== ".." ? cleaned : "download";
}

function hasExtension(name: string): boolean {
  return /\.[A-Za-z0-9]{1,10}$/.test(name);
}

function urlBasename(url?: string): string | undefined {
  if (!url) return undefined;
  try {
    const path = url.startsWith("/") ? url.split(/[?#]/)[0] : new URL(url, "https://aviary.invalid").pathname;
    const last = path.split("/").filter(Boolean).pop();
    if (!last) return undefined;
    try {
      return decodeURIComponent(last);
    } catch {
      return last;
    }
  } catch {
    return undefined;
  }
}

/** The name the browser or the save dialog offers, with an extension when the source tells us one. */
export function transferFilename(source: TransferSource, responseMime?: string): string {
  const raw = source.filename?.trim() || source.title?.trim() || urlBasename(source.url) || "download";
  let name = safeTransferName(raw);
  if (!hasExtension(name)) {
    const extension =
      extensionForMime(source.mime) ??
      extensionForMime(responseMime) ??
      (source.kind ? KIND_EXTENSIONS[source.kind] : undefined);
    if (extension) name = `${name}.${extension}`;
  }
  return name;
}

/** A transcript attachment as a transferable file. `urlOverride` lets the desktop shell hand over
 * its cached `aviary-blob://` copy when it has one. */
export function attachmentSource(attachment: Attachment, urlOverride?: string): TransferSource | undefined {
  const title = attachment.title || attachment.alt || undefined;
  if (attachment.kind === "ui") {
    if (attachment.html === undefined) return undefined;
    return { text: attachment.html, filename: title, title: title || "content", mime: "text/html", kind: "html" };
  }
  const url = urlOverride || attachment.url;
  if (!url) return undefined;
  return {
    url,
    filename: attachment.title || attachment.alt || undefined,
    title: title || attachment.id,
    mime: attachment.mime,
    kind: attachment.kind,
  };
}

/** One open content-panel document as a transferable file or link. */
export function tabSource(tab: ContentTab): TransferSource | undefined {
  const title = tab.title || "document";
  if (tab.kind === "url") return tab.url ? { link: tab.url, title, kind: "url" } : undefined;
  if (tab.html !== undefined) {
    return {
      text: tab.html,
      filename: tab.title,
      title,
      mime: tab.mime ?? (tab.kind === "html" ? "text/html" : undefined),
      kind: tab.kind,
    };
  }
  if (!tab.url) return undefined;
  return { url: tab.url, filename: tab.title, title, mime: tab.mime, kind: tab.kind };
}

/** A session artifact (from the home file list) as a transferable document. */
export function artifactSource(artifact: Artifact): TransferSource | undefined {
  const tab = tabFromArtifact(artifact);
  return tab ? tabSource(tab) : undefined;
}

export function canDownloadSource(source: TransferSource | undefined): source is TransferSource {
  return Boolean(source && (source.text !== undefined || source.url));
}

export function transferMime(source: TransferSource): string {
  if (source.mime) return source.mime;
  if (source.kind === "html") return "text/html;charset=utf-8";
  if (source.kind === "markdown") return "text/markdown;charset=utf-8";
  return "text/plain;charset=utf-8";
}

function absoluteUrl(raw: string): string {
  return new URL(raw, window.location.href).toString();
}

function errorText(error: unknown): string {
  return String((error as Error | undefined)?.message ?? error);
}

function isAbort(error: unknown): boolean {
  return (error as { name?: string } | undefined)?.name === "AbortError";
}

type SharePayload = { files?: File[]; title?: string; text?: string; url?: string };
type ShareNavigator = Navigator & {
  share?: (data: SharePayload) => Promise<void>;
  canShare?: (data?: SharePayload) => boolean;
};

function shareNavigator(): ShareNavigator | undefined {
  if (typeof navigator === "undefined") return undefined;
  return navigator as ShareNavigator;
}

/** Can this device share files through its native sheet? */
export function canShareFiles(): boolean {
  const nav = shareNavigator();
  if (!nav || typeof nav.share !== "function" || typeof nav.canShare !== "function") return false;
  try {
    const probe = new File(["aviary"], "probe.txt", { type: "text/plain" });
    return nav.canShare({ files: [probe] });
  } catch {
    return false;
  }
}

export function canShareSource(source: TransferSource | undefined): source is TransferSource {
  if (!source) return false;
  if (typeof desktopBridge()?.share === "function") {
    const hasBytes = source.text !== undefined || Boolean(source.url);
    return hasBytes || Boolean(source.link);
  }
  const nav = shareNavigator();
  if (!nav || typeof nav.share !== "function") return false;
  if (source.link) return true;
  return canShareFiles();
}

async function sourceBlob(source: TransferSource): Promise<{ blob: Blob; filename: string }> {
  if (source.text !== undefined) {
    return { blob: new Blob([source.text], { type: transferMime(source) }), filename: transferFilename(source) };
  }
  if (!source.url) throw new Error("nothing to download");
  const target = absoluteUrl(source.url);
  const sameOrigin = new URL(target).origin === window.location.origin;
  const response = await fetch(target, { credentials: sameOrigin ? "same-origin" : "omit" });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await response.blob();
  return { blob, filename: transferFilename(source, blob.type) };
}

function clickAnchor(anchor: HTMLAnchorElement): void {
  anchor.style.display = "none";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
}

function browserDownloadBlob(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = filename;
  anchor.rel = "noopener";
  clickAnchor(anchor);
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
}

/**
 * Save a source onto the device. The macOS shell gets a native save dialog; a browser/PWA gets a
 * download with the proper filename. A cross-origin link whose bytes cannot be read (no CORS) still
 * falls back to the browser's own download navigation.
 */
export async function downloadSource(source: TransferSource): Promise<TransferResult> {
  if (!canDownloadSource(source)) return { ok: false, error: "nothing to download" };
  const bridge = desktopBridge();
  if (typeof bridge?.saveFile === "function") {
    try {
      const result = await bridge.saveFile({
        ...(source.url ? { url: source.url } : {}),
        ...(source.text !== undefined ? { text: source.text } : {}),
        filename: transferFilename(source),
        ...(source.mime ? { mime: source.mime } : {}),
      });
      if (!result || typeof result !== "object") return { ok: false, error: "could not save the file" };
      return {
        ok: Boolean(result.ok),
        ...(result.canceled ? { canceled: true } : {}),
        ...(!result.ok && result.error ? { error: result.error } : {}),
      };
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  }
  if (typeof window === "undefined" || typeof document === "undefined") {
    return { ok: false, error: "downloads are not available here" };
  }
  const filename = transferFilename(source);
  try {
    if (source.text === undefined && source.url && /^(blob:|data:)/.test(source.url)) {
      const target = absoluteUrl(source.url);
      const anchor = document.createElement("a");
      anchor.href = target;
      anchor.download = filename;
      anchor.rel = "noopener";
      clickAnchor(anchor);
      return { ok: true };
    }
    const { blob, filename: named } = await sourceBlob(source);
    browserDownloadBlob(blob, named);
    return { ok: true };
  } catch (error) {
    // A signed or external URL without CORS cannot be read into a blob, but the browser can still
    // hand its own downloader the link (the user sees where it opens).
    if (source.text === undefined && source.url) {
      try {
        const target = absoluteUrl(source.url);
        const parsed = new URL(target);
        if ((parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.origin !== window.location.origin) {
          const anchor = document.createElement("a");
          anchor.href = target;
          anchor.download = filename;
          anchor.rel = "noopener";
          anchor.target = "_blank";
          clickAnchor(anchor);
          return { ok: true };
        }
      } catch {
        /* fall through to the original error */
      }
    }
    return { ok: false, error: errorText(error) };
  }
}

/**
 * Share a source through the device's native sheet: the macOS app's ShareMenu, or the Web Share API
 * on phones (and browsers that implement it). A URL tab is shared as a link; a file is fetched and
 * shared as a File so the target app receives the bytes, not an auth-gated address.
 */
export async function shareSource(source: TransferSource): Promise<TransferResult> {
  if (!source) return { ok: false, error: "nothing to share" };
  const bridge = desktopBridge();
  if (typeof bridge?.share === "function") {
    try {
      const result = await bridge.share({
        ...(source.url ? { url: source.url } : {}),
        ...(source.text !== undefined ? { text: source.text } : {}),
        ...(source.link ? { link: source.link } : {}),
        ...(source.title ? { title: source.title } : {}),
        filename: transferFilename(source),
        ...(source.mime ? { mime: source.mime } : {}),
      });
      if (!result || typeof result !== "object") return { ok: false, error: "could not share this" };
      return {
        ok: Boolean(result.ok),
        ...(!result.ok && result.error ? { error: result.error } : {}),
      };
    } catch (error) {
      return { ok: false, error: errorText(error) };
    }
  }
  const nav = shareNavigator();
  if (!nav || typeof nav.share !== "function") return { ok: false, error: "sharing is not available on this device" };
  try {
    if (source.link) {
      await nav.share({ ...(source.title ? { title: source.title } : {}), url: source.link });
      return { ok: true };
    }
    const { blob, filename } = await sourceBlob(source);
    const file = new File([blob], filename, { type: blob.type || source.mime || "application/octet-stream" });
    if (typeof nav.canShare === "function" && !nav.canShare({ files: [file] })) {
      return { ok: false, error: "this device cannot share files from the browser" };
    }
    await nav.share({ files: [file], ...(source.title ? { title: source.title } : {}) });
    return { ok: true };
  } catch (error) {
    if (isAbort(error)) return { ok: false, canceled: true };
    return { ok: false, error: errorText(error) };
  }
}
