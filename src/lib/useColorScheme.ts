// The scheme is a preference: the human's choice if they made one, else the system's. The resolved
// value is written to <html data-theme> — the token file keys the light palette off that attribute, so
// CSS never has to duplicate the palette inside a media query.

import { useCallback, useEffect, useState } from "react";
import { readScheme, writeScheme } from "./prefs";
import { useMediaQuery } from "./useNarrow";
import type { Scheme } from "./theme";

export function useColorScheme(): { scheme: Scheme; toggle: () => void } {
  const systemLight = useMediaQuery("(prefers-color-scheme: light)");
  const [choice, setChoice] = useState<"dark" | "light" | null>(() => readScheme());
  const scheme: Scheme = choice ?? (systemLight ? "light" : "dark");

  useEffect(() => {
    document.documentElement.dataset.theme = scheme;
  }, [scheme]);

  const toggle = useCallback(() => {
    setChoice((prev) => {
      const next = (prev ?? scheme) === "dark" ? "light" : "dark";
      writeScheme(next);
      return next;
    });
  }, [scheme]);

  return { scheme, toggle };
}
