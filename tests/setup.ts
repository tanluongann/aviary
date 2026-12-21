import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach } from "vitest";
import { NARROW_QUERY, WIDE_QUERY } from "../src/lib/useNarrow";

/**
 * jsdom ships no matchMedia, and the app has two layout queries — the phone's drill-down and the
 * width at which the content panel is a column. The stand-in is functional, not a stub:
 * `setViewport("narrow")` flips both and fires `change` on every listener with its own query, exactly
 * as a rotating phone or a resized window would. Tests that do not care stay wide, which is also the
 * hooks' fallback. The queries come from the hook, so the fake cannot drift from the app.
 */

type Listener = (event: { matches: boolean; media: string }) => void;

const listeners = new Map<string, Set<Listener>>();
let narrow = false;

const matches = (query: string): boolean =>
  query === NARROW_QUERY ? narrow : query === WIDE_QUERY ? !narrow : false;

export function setViewport(mode: "narrow" | "wide"): void {
  narrow = mode === "narrow";
  for (const [query, set] of listeners) {
    // a viewport change is not a colour-scheme change; only the two layout queries answer it
    if (query !== NARROW_QUERY && query !== WIDE_QUERY) continue;
    const value = matches(query);
    for (const listener of [...set]) listener({ matches: value, media: query });
  }
}

// The suite is mostly jsdom, but a server-only test can ask for the node environment; there is no
// window to dress there, and the exported helpers are only called by browser tests.
const browser = typeof window !== "undefined";

if (browser) {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: (query: string) => {
      const set = listeners.get(query) ?? new Set<Listener>();
      listeners.set(query, set);
      const add = (listener: Listener) => {
        set.add(listener);
      };
      const remove = (listener: Listener) => {
        set.delete(listener);
      };
      return {
        media: query,
        matches: matches(query),
        onchange: null,
        addEventListener: (_type: string, listener: Listener) => add(listener),
        removeEventListener: (_type: string, listener: Listener) => remove(listener),
        addListener: add,
        removeListener: remove,
        dispatchEvent: () => true,
      };
    },
  });
}

/**
 * The tests get one in-memory Web Storage, defined here rather than left to jsdom.
 *
 * Node 25+ ships its own `localStorage` global — undefined unless Node is started with
 * `--localstorage-file` — and because the name already exists on the global, vitest's jsdom environment
 * leaves it alone instead of replacing it with jsdom's. Every test then died on the `clear()` below
 * (measured 2026-12-04: 140 of 140 failed on Node 26.14.0, all 140 passed on 22.14.0). Defining the
 * storage here makes the suite independent of which of the two is running; the durable fix is a vitest
 * new enough to override it itself.
 */
const memoryStorage = (): Storage => {
  const entries = new Map<string, string>();
  return {
    get length() {
      return entries.size;
    },
    clear: () => entries.clear(),
    getItem: (key) => entries.get(String(key)) ?? null,
    key: (index) => [...entries.keys()][index] ?? null,
    removeItem: (key) => {
      entries.delete(String(key));
    },
    setItem: (key, value) => {
      entries.set(String(key), String(value));
    },
  };
};

if (browser) {
  Object.defineProperty(window, "localStorage", { value: memoryStorage(), configurable: true, writable: true });
}

beforeEach(() => {
  if (!browser) return;
  setViewport("wide");
  setWindowFront({ visible: true, focused: true });
  window.localStorage.clear();
  // jsdom keeps one history across tests, and the app writes its route into the location: reset the
  // current entry to the bare app so a later test does not open the previous test's conversation.
  window.history.replaceState(null, "", "/");
  delete document.documentElement.dataset.theme;
});

/**
 * jsdom's document says it is hidden and unfocused, and the app reads a chat only in a window that is
 * in front of the human. The tests open in front. `setWindowFront` moves the window the way a real one
 * moves: a tab hidden or shown fires `visibilitychange`; losing or taking the system's focus fires
 * `blur` or `focus`. The app learns it from those, as it would in a browser.
 */
const front = { visible: true, focused: true };
const notify = (target: EventTarget, type: string) => target.dispatchEvent(new window.Event(type));

export function setWindowFront(next: Partial<{ visible: boolean; focused: boolean }>): void {
  const before = { ...front };
  Object.assign(front, next);
  Object.defineProperty(document, "hidden", { configurable: true, get: () => !front.visible });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (front.visible ? "visible" : "hidden") });
  document.hasFocus = () => front.visible && front.focused;
  if (before.visible !== front.visible) notify(document, "visibilitychange");
  const wasFront = before.visible && before.focused;
  const isFront = front.visible && front.focused;
  if (wasFront !== isFront) notify(window, isFront ? "focus" : "blur");
}

afterEach(() => {
  if (!browser) return;
  setViewport("wide");
});
