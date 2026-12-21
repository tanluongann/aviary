// The window's scheme, in the form a sandboxed document can use. A frame cannot inherit `:root`, so
// the caller wraps the document's HTML with a style block carrying the current standard tokens under
// --aviary-* names. The observer makes a scheme switch rebuild the frame (a new srcdoc) without the
// transcript or the panel having to pass a scheme down through every component.
import { useLayoutEffect, useState } from "react";
import {
  CONTENT_THEME_VARS,
  contentThemeCss,
  withArtifactContext,
  withContentTheme,
  type ContentScheme,
  type ContentThemeValues,
} from "./content";

function schemeNow(): ContentScheme {
  if (typeof document === "undefined") return "dark";
  return document.documentElement.getAttribute("data-theme") === "light" ? "light" : "dark";
}

function valuesNow(): ContentThemeValues {
  if (typeof document === "undefined") return {};
  const computed = getComputedStyle(document.documentElement);
  const values: ContentThemeValues = {};
  for (const name of CONTENT_THEME_VARS) {
    const value = computed.getPropertyValue(name).trim();
    if (value) values[name] = value;
  }
  return values;
}

function themeFor(scheme: ContentScheme) {
  const css = contentThemeCss(scheme, valuesNow());
  return (html: string) => withArtifactContext(withContentTheme(html, css));
}

export function useContentTheme(): (html: string) => string {
  const [wrap, setWrap] = useState(() => themeFor(schemeNow()));
  useLayoutEffect(() => {
    const update = () => setWrap(() => themeFor(schemeNow()));
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);
  return wrap;
}
