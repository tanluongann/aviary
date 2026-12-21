import { useEffect, useState } from "react";

/**
 * Is the window in front of the human: visible, and the one the system has focused? A chat is read
 * only while it is (SPEC §5.2). `document.hasFocus()` is the fact: it stays true while the human works
 * in a panel document (the top window still has the system's focus, though the page's own window sent a
 * blur), and goes false when they move to another app, even if that blur was the last thing heard.
 */
const inFront = (): boolean =>
  typeof document !== "undefined" && !document.hidden && (typeof document.hasFocus !== "function" || document.hasFocus());

export function useWindowFocus(): boolean {
  const [front, setFront] = useState(inFront);
  useEffect(() => {
    let timer: number | undefined;
    const update = () => setFront(inFront());
    // a blur may be the focus moving into a frame on this page: ask again once the move has settled
    const settle = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = window.setTimeout(update, 0);
    };
    window.addEventListener("focus", update);
    window.addEventListener("blur", settle);
    window.addEventListener("pageshow", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      if (timer !== undefined) window.clearTimeout(timer);
      window.removeEventListener("focus", update);
      window.removeEventListener("blur", settle);
      window.removeEventListener("pageshow", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return front;
}
