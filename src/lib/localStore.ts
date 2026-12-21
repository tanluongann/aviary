// One storage door for cached browser state. In the macOS shell it is Electron-owned SQLite in
// userData (survives reloads/upgrades and has no browser quota); in the browser/PWA it falls back to
// localStorage. Existing localStorage keys are migrated on first read so an upgrade loses nothing.
import { desktopBridge } from "./desktop";

export function readKey(key: string): string | null {
  try {
    if (typeof window === "undefined") return null;
    const kv = desktopBridge()?.kv;
    if (kv) {
      const value = kv.get(key);
      if (value !== null && value !== undefined) return value;
      const legacy = window.localStorage.getItem(key);
      if (legacy !== null) {
        try {
          kv.set(key, legacy);
        } catch {
          /* keep the legacy copy if the native insert fails */
        }
      }
      return legacy;
    }
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeKey(key: string, value: string): void {
  try {
    if (typeof window === "undefined") return;
    const kv = desktopBridge()?.kv;
    if (kv) {
      kv.set(key, value);
      return;
    }
    window.localStorage.setItem(key, value);
  } catch {
    /* a storage that refuses to remember is not an error the UI should report */
  }
}

export function deleteKey(key: string): void {
  try {
    if (typeof window === "undefined") return;
    desktopBridge()?.kv?.delete(key);
    window.localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}

export function listKeys(): string[] {
  try {
    if (typeof window === "undefined") return [];
    const out = new Set<string>();
    const kv = desktopBridge()?.kv;
    if (kv) for (const key of kv.keys("")) out.add(key);
    for (let index = 0; index < window.localStorage.length; index += 1) {
      const key = window.localStorage.key(index);
      if (key) out.add(key);
    }
    return [...out];
  } catch {
    return [];
  }
}
