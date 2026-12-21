// Media cache for the macOS shell. Pictures, audio and video documents are fetched once by the
// Electron main process into its filesystem cache and then served from aviary-blob:// — keyed by the
// stable object URL, not an expiring signed URL. In the browser this is simply the original URL.
import { useEffect, useState } from "react";
import { desktopBridge } from "./desktop";

const isLocal = (url: string) => /^(blob:|data:|aviary-blob:)/.test(url);

/** Resolve a document URL to the Electron blob cache first (fetching it once in the main process),
 * falling back to the original URL in the browser or when the fetch fails. */
export async function resolveDesktopMediaUrl(url: string, mime?: string | null): Promise<string> {
  const media = desktopBridge()?.media;
  if (!media || !url || isLocal(url)) return url;
  try {
    const cached = media.cached(url);
    if (cached) return cached;
    return (await media.cache(url, url, mime ?? null)) ?? url;
  } catch {
    return url;
  }
}

export function useDesktopMedia(url: string | undefined, mime?: string): string | undefined {
  const media = desktopBridge()?.media;
  const cacheable = Boolean(url && media && !isLocal(url));
  const [src, setSrc] = useState<string | undefined>(() => {
    if (!cacheable || !url || !media) return url;
    try {
      return media.cached(url) ?? url;
    } catch {
      return url;
    }
  });

  useEffect(() => {
    if (!url || !media || isLocal(url)) {
      setSrc(url);
      return;
    }
    let cached: string | null = null;
    try {
      cached = media.cached(url);
    } catch {
      cached = null;
    }
    if (cached) {
      setSrc(cached);
      return;
    }
    setSrc(url);
    let alive = true;
    void media
      .cache(url, url, mime ?? null)
      .then((local) => {
        if (alive && local) setSrc(local);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [url, mime, media]);

  return src;
}
