// Everything the human can change about how the app looks, in one place: scheme, text size, accent hue
// and the width of the tree. The DOM carries the result (`data-theme`, `--scale`, `--accent-hue`,
// `--rail-w`) so CSS stays declarative and tokens.css stays the only file with a colour literal.

import { useCallback, useEffect, useState } from "react";
import { useMediaQuery } from "./useNarrow";
import {
  readAccentHue,
  readPanelWidth,
  readRailCollapsed,
  readRailWidth,
  readScheme,
  readTypeScale,
  writeAccentHue,
  writePanelWidth,
  writeRailCollapsed,
  writeRailWidth,
  writeScheme,
  writeTypeScale,
  type TypeScale,
} from "./prefs";
import type { Scheme } from "./theme";

export const RAIL_MIN = 240;
export const RAIL_MAX = 560;
export const RAIL_DEFAULT = 336;
/** Width of the avatar-only collapsed rail (kept in step with `.app.is-rail-collapsed` in styles.css). */
export const RAIL_COLLAPSED_WIDTH = 72;
/** The content panel is narrower than a rail at its smallest and wider than the rail's maximum. */
export const PANEL_MIN = 320;
/** Stored upper bound; the effective maximum also leaves CHAT_MIN_WIDTH for the conversation. */
export const PANEL_MAX = 1600;
export const PANEL_DEFAULT = 420;
/** The reading pane keeps at least this much width however wide the content panel is dragged. */
export const CHAT_MIN_WIDTH = 200;

/** The widest the docked content panel may be on this window, so the conversation never disappears. */
export function panelMaxWidth(viewportWidth: number, railWidth: number, popout = false): number {
  if (!Number.isFinite(viewportWidth) || viewportWidth <= 0) return PANEL_MAX;
  const room = viewportWidth - (popout ? 0 : railWidth) - CHAT_MIN_WIDTH;
  return Math.max(PANEL_MIN, Math.min(PANEL_MAX, Math.round(room)));
}

const SCALES: Record<TypeScale, number> = { sm: 0.92, md: 1, lg: 1.1 };

export interface Appearance {
  scheme: Scheme;
  /** null means "follow the system" */
  schemeChoice: "dark" | "light" | null;
  setSchemeChoice: (choice: "dark" | "light" | null) => void;
  toggleScheme: () => void;
  typeScale: TypeScale;
  setTypeScale: (scale: TypeScale) => void;
  accentHue: number | undefined;
  setAccentHue: (hue: number | undefined) => void;
  railWidth: number;
  setRailWidth: (width: number) => void;
  railCollapsed: boolean;
  setRailCollapsed: (collapsed: boolean) => void;
  toggleRailCollapsed: () => void;
  panelWidth: number;
  setPanelWidth: (width: number) => void;
}

export function useAppearance(userId: string): Appearance {
  const systemLight = useMediaQuery("(prefers-color-scheme: light)");
  const [schemeChoice, setSchemeChoiceState] = useState<"dark" | "light" | null>(() => readScheme(userId));
  const [typeScale, setTypeScaleState] = useState<TypeScale>(() => readTypeScale(userId));
  const [accentHue, setAccentHueState] = useState<number | undefined>(() => readAccentHue(userId));
  const [railWidth, setRailWidthState] = useState<number>(() => readRailWidth(userId) ?? RAIL_DEFAULT);
  const [railCollapsed, setRailCollapsedState] = useState<boolean>(() => readRailCollapsed(userId));
  const [panelWidth, setPanelWidthState] = useState<number>(() => readPanelWidth(userId) ?? PANEL_DEFAULT);

  const scheme: Scheme = schemeChoice ?? (systemLight ? "light" : "dark");

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = scheme;
    root.style.setProperty("--scale", String(SCALES[typeScale]));
    if (accentHue === undefined) root.style.removeProperty("--accent-hue");
    else root.style.setProperty("--accent-hue", String(accentHue));
  }, [scheme, typeScale, accentHue]);

  const setSchemeChoice = useCallback((choice: "dark" | "light" | null) => {
    writeScheme(choice, userId);
    setSchemeChoiceState(choice);
  }, [userId]);

  const toggleScheme = useCallback(() => {
    setSchemeChoiceState((prev) => {
      const current = prev ?? (systemLight ? "light" : "dark");
      const next = current === "dark" ? "light" : "dark";
      writeScheme(next, userId);
      return next;
    });
  }, [systemLight, userId]);

  const setTypeScale = useCallback((scale: TypeScale) => {
    writeTypeScale(scale, userId);
    setTypeScaleState(scale);
  }, [userId]);

  const setAccentHue = useCallback((hue: number | undefined) => {
    writeAccentHue(hue, userId);
    setAccentHueState(hue);
  }, [userId]);

  const setRailWidth = useCallback((width: number) => {
    const clamped = Math.min(RAIL_MAX, Math.max(RAIL_MIN, Math.round(width)));
    writeRailWidth(clamped, userId);
    setRailWidthState(clamped);
  }, [userId]);

  const setRailCollapsed = useCallback((collapsed: boolean) => {
    writeRailCollapsed(collapsed, userId);
    setRailCollapsedState(collapsed);
  }, [userId]);

  const toggleRailCollapsed = useCallback(() => {
    setRailCollapsedState((prev) => {
      const next = !prev;
      writeRailCollapsed(next, userId);
      return next;
    });
  }, [userId]);

  const setPanelWidth = useCallback((width: number) => {
    const clamped = Math.min(PANEL_MAX, Math.max(PANEL_MIN, Math.round(width)));
    writePanelWidth(clamped, userId);
    setPanelWidthState(clamped);
  }, [userId]);

  return {
    scheme,
    schemeChoice,
    setSchemeChoice,
    toggleScheme,
    typeScale,
    setTypeScale,
    accentHue,
    setAccentHue,
    railWidth,
    setRailWidth,
    railCollapsed,
    setRailCollapsed,
    toggleRailCollapsed,
    panelWidth,
    setPanelWidth,
  };
}
