// Copying content out of Aviary. Text uses the async clipboard with a selection fallback; pictures
// are read as bytes and placed on the clipboard as PNG, which every target browser and the macOS
// shell accept. The source may be a same-origin bridge URL, a desktop aviary-blob:// cache URL, a
// signed CDN URL, or the already-loaded <img> as a last resort.

export interface CopyResult {
  ok: boolean;
  error?: string;
}

const errorText = (error: unknown): string => String((error as Error | undefined)?.message ?? error);

/** True when this window can put a picture on the system clipboard. */
export function canCopyImages(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof navigator.clipboard?.write === "function" &&
    typeof ClipboardItem !== "undefined"
  );
}

function legacyCopyText(text: string): boolean {
  if (typeof document === "undefined" || typeof document.execCommand !== "function") return false;
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.left = "-9999px";
  area.style.top = "0";
  area.style.opacity = "0";
  document.body.appendChild(area);
  const selection = typeof document.getSelection === "function" ? document.getSelection() : null;
  const previous = selection && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined;
  let ok = false;
  try {
    area.select();
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    area.remove();
    if (selection && previous) {
      try {
        selection.removeAllRanges();
        selection.addRange(previous);
      } catch {
        /* the old selection may be gone */
      }
    }
  }
  return ok;
}

/** Put text on the clipboard, falling back to the selection command on browsers without the API. */
export async function copyText(value: string): Promise<CopyResult> {
  const text = String(value ?? "");
  if (!text) return { ok: false, error: "nothing to copy" };
  try {
    if (typeof navigator !== "undefined" && typeof navigator.clipboard?.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return { ok: true };
    }
  } catch {
    /* permission refused or insecure context: try the legacy path below */
  }
  if (legacyCopyText(text)) return { ok: true };
  return { ok: false, error: "could not use the clipboard" };
}

function absoluteUrl(raw: string): URL {
  return new URL(raw, typeof window !== "undefined" ? window.location.href : "https://aviary.invalid/");
}

async function fetchImageBlob(raw: string): Promise<Blob> {
  const url = absoluteUrl(raw);
  const response = await fetch(url.toString(), {
    credentials: url.origin === window.location.origin ? "include" : "omit",
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const blob = await response.blob();
  if (!blob.size) throw new Error("the image is empty");
  return blob;
}

function canvasToPng(width: number, height: number, draw: (context: CanvasRenderingContext2D) => void): Promise<Blob> {
  if (!width || !height) return Promise.reject(new Error("the image has no pixels"));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return Promise.reject(new Error("canvas is unavailable"));
  draw(context);
  return new Promise<Blob>((resolve, reject) => {
    if (typeof canvas.toBlob !== "function") {
      reject(new Error("could not encode the image"));
      return;
    }
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error("could not encode the image"));
    }, "image/png");
  });
}

async function blobToPng(blob: Blob): Promise<Blob> {
  if (blob.type === "image/png") return blob;
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(blob);
      try {
        return await canvasToPng(bitmap.width, bitmap.height, (context) => context.drawImage(bitmap, 0, 0));
      } finally {
        bitmap.close?.();
      }
    } catch {
      /* SVG or an unsupported decoder: fall through to an <img> */
    }
  }
  if (typeof Image === "undefined" || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") {
    throw new Error("this browser cannot decode the image");
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("could not decode the image"));
      image.src = objectUrl;
    });
    return await canvasToPng(image.naturalWidth || image.width, image.naturalHeight || image.height, (context) =>
      context.drawImage(image, 0, 0),
    );
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function elementToPng(element: HTMLImageElement): Promise<Blob> {
  const width = element.naturalWidth || element.width;
  const height = element.naturalHeight || element.height;
  return canvasToPng(width, height, (context) => context.drawImage(element, 0, 0));
}

/**
 * Copy a picture to the system clipboard as PNG. URLs are tried in order (the displayed/cached copy
 * first, the bridge URL second); if neither can be read, the loaded <img> is rasterized.
 */
export async function copyImageToClipboard(input: {
  urls?: Array<string | null | undefined>;
  element?: HTMLImageElement | null;
}): Promise<CopyResult> {
  if (!canCopyImages()) return { ok: false, error: "this browser cannot copy images to the clipboard" };
  let png: Blob | undefined;
  let lastError: string | undefined;
  // The already-decoded picture is the fastest path and keeps the click's user activation intact.
  if (input.element) {
    const element = input.element;
    const width = element.naturalWidth || element.width;
    const height = element.naturalHeight || element.height;
    if (element.complete && width > 0 && height > 0) {
      try {
        png = await elementToPng(element);
      } catch (error) {
        lastError = errorText(error);
      }
    }
  }
  const tried = new Set<string>();
  if (!png) {
    for (const raw of input.urls ?? []) {
      if (!raw || tried.has(raw)) continue;
      tried.add(raw);
      try {
        const blob = await fetchImageBlob(raw);
        png = await blobToPng(blob);
        break;
      } catch (error) {
        lastError = errorText(error);
      }
    }
  }
  if (!png && input.element) {
    try {
      png = await elementToPng(input.element);
    } catch (error) {
      lastError = errorText(error);
    }
  }
  if (!png) return { ok: false, error: lastError ?? "could not read the image" };
  try {
    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    return { ok: true };
  } catch (error) {
    return { ok: false, error: errorText(error) };
  }
}
