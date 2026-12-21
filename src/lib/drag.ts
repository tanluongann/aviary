// Dragging content across the window boundary, as files. Out goes to Finder/Explorer as a copy: the
// macOS shell hands the native window a temp file and lets the OS drag it (the content itself is
// never moved); a browser gets a DownloadURL so Chrome's desktop drag drops a copy too. In goes from
// Finder/Explorer as files the browser hands us on drop: the chat attaches them, the content panel
// opens them. One vocabulary shared by chat media and the content panel.

import type { DragEvent as ReactDragEvent } from "react";
import { desktopBridge } from "./desktop";
import { canDownloadSource, downloadSource, transferFilename, transferMime, type TransferSource } from "./transfer";

/** Is this drag carrying files from outside the app (Finder, Explorer, another app)? */
export function isFileDrag(event: { dataTransfer?: DataTransfer | null }): boolean {
  const types = event.dataTransfer?.types;
  return Boolean(types && Array.from(types).includes("Files"));
}

/** The files a drop carries, as plain Files. */
export function droppedFiles(event: { dataTransfer?: DataTransfer | null }): File[] {
  return Array.from(event.dataTransfer?.files ?? []);
}

/**
 * Start dragging one transferable source as a file. In the macOS shell the preload asks the main
 * process for a native drag (a temp copy handed to Finder); in a browser the drag carries a
 * DownloadURL (and text/uri-list for links) with copy semantics. `event.preventDefault` is only for
 * the native path: the browser needs the HTML5 drag to start.
 */
export function startFileDrag(event: ReactDragEvent, source: TransferSource | undefined): void {
  if (!canDownloadSource(source)) return;
  const bridge = desktopBridge();
  if (typeof bridge?.startDrag === "function") {
    event.preventDefault();
    event.stopPropagation();
    let url = source.url;
    if (url) {
      try {
        url = bridge.media?.cached(url) ?? url;
      } catch {
        /* the cache probe is an optimisation only */
      }
    }
    const request = {
      ...(url ? { url } : {}),
      ...(source.text !== undefined ? { text: source.text } : {}),
      filename: transferFilename(source),
      ...(source.mime ? { mime: source.mime } : {}),
    };
    void bridge.startDrag(request).then(
      (result) => {
        if (result && result.ok === false && !result.canceled) void downloadSource(source);
      },
      () => undefined,
    );
    return;
  }
  const data = event.dataTransfer;
  if (!data) return;
  try {
    data.effectAllowed = "copy";
  } catch {
    /* older dataTransfer impls may be read-only */
  }
  const filename = transferFilename(source);
  const mime = transferMime(source).split(";")[0] || "application/octet-stream";
  let href: string | undefined;
  if (source.text !== undefined) {
    if (typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      const blob = new Blob([source.text], { type: transferMime(source) });
      const objectUrl = URL.createObjectURL(blob);
      href = objectUrl;
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    }
  } else if (source.url) {
    try {
      href = new URL(source.url, window.location.href).toString();
    } catch {
      href = source.url;
    }
  }
  if (!href) return;
  try {
    data.setData("DownloadURL", `${mime}:${filename}:${href}`);
  } catch {
    /* some engines refuse custom formats; the uri-list below may still work */
  }
  if (/^https?:/i.test(href)) {
    try {
      data.setData("text/uri-list", href);
    } catch {
      /* best effort */
    }
  }
}

/** Spreadable drag attributes for an element representing a source as a file. */
export function fileDragProps(source: TransferSource | undefined): {
  draggable?: boolean;
  onDragStart?: (event: ReactDragEvent) => void;
  onPointerDown?: () => void;
} {
  if (!canDownloadSource(source)) return {};
  const warm = () => {
    if (!source.url) return;
    const media = desktopBridge()?.media;
    if (!media || /^(blob:|data:|aviary-blob:)/.test(source.url)) return;
    try {
      if (media.cached(source.url)) return;
    } catch {
      /* fall through to warming */
    }
    void media.cache(source.url, source.url, source.mime ?? null).catch(() => undefined);
  };
  return {
    draggable: true,
    onDragStart: (event: ReactDragEvent) => startFileDrag(event, source),
    onPointerDown: warm,
  };
}
