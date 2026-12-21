// The layout has two breakpoints and both halves of each must agree: this file drives the behaviour,
// `styles.css` drives the visuals, and tests/mobile.test.tsx fails if they ever drift apart.
//
// 860 px is the phone's two-screen drill-down (tree, then detail). 1180 px is where the content panel
// has room to be a third column; below it the panel is a sheet over the pane it belongs to. A JS/CSS
// breakpoint split is how a layout ends up half-mobile.

import { useCallback, useSyncExternalStore } from "react";

export const NARROW_BREAKPOINT_PX = 860;
export const NARROW_QUERY = `(max-width: ${NARROW_BREAKPOINT_PX}px)`;
export const WIDE_BREAKPOINT_PX = 1180;
export const WIDE_QUERY = `(min-width: ${WIDE_BREAKPOINT_PX}px)`;

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(NARROW_QUERY);
  // addEventListener landed in Safari 14; the fleet's phones are newer, but addListener costs one line.
  if (typeof mql.addEventListener === "function") {
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }
  mql.addListener(onChange);
  return () => mql.removeListener(onChange);
}

function read(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(NARROW_QUERY).matches;
}

/**
 * True on phones and portrait tablets. Defaults to wide when the environment cannot answer (jsdom,
 * a browser without matchMedia), because every desktop affordance degrades gracefully while the
 * narrow drill-down does not.
 */
export function useNarrow(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}

/**
 * True when a wide window has room for the content panel as a third column. Below this the panel is
 * a sheet; the same component and the same tabs, only arranged as an overlay.
 */
export function useWide(): boolean {
  return useMediaQuery(WIDE_QUERY);
}

/** The window's layout width in CSS px, kept current across resizes (0 before the app can measure). */
export function useViewportWidth(): number {
  const subscribe = useCallback((onChange: () => void) => {
    if (typeof window === "undefined") return () => {};
    window.addEventListener("resize", onChange);
    return () => window.removeEventListener("resize", onChange);
  }, []);
  const get = useCallback(() => (typeof window === "undefined" ? 0 : window.innerWidth), []);
  return useSyncExternalStore(subscribe, get, () => 0);
}

/** The same machinery for any query — the scheme hook needs `prefers-color-scheme` and nothing else. */
export function useMediaQuery(query: string): boolean {
  const subscribeTo = useCallback(
    (onChange: () => void) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
      const mql = window.matchMedia(query);
      if (typeof mql.addEventListener === "function") {
        mql.addEventListener("change", onChange);
        return () => mql.removeEventListener("change", onChange);
      }
      mql.addListener(onChange);
      return () => mql.removeListener(onChange);
    },
    [query],
  );
  const get = useCallback(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
    return window.matchMedia(query).matches;
  }, [query]);
  return useSyncExternalStore(subscribeTo, get, () => false);
}
