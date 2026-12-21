// Colour resolution, in three layers — the conversation, the agent, the app — and the avatar, which is
// the agent's own and never moves because a conversation was recoloured.
//
//   session colour  : the human's pick for this session, else `session.theme`
//   agent default   : `agent.theme`
//   app default     : no hue at all — the neutral `--text` / `--text-muted` tokens
//
// Everything here is numbers and scheme-specific overrides; the colours themselves live in tokens.css,
// the only file allowed a literal (DESIGN.md).

import type { CSSProperties } from "react";
import type { Agent, ChatTheme, Session } from "../types";
import { avatarHue } from "./derive";

export type Scheme = "dark" | "light";

export interface SessionTheme {
  /** absent means "no colour": the app default, neutral text */
  hue?: number;
  dark?: { text?: string; icon?: string };
  light?: { text?: string; icon?: string };
}

/** The agent's identity: its own, whatever session is open. */
export interface AvatarTheme {
  hue: number;
  initials?: string;
  /** a same-origin portrait the connector serves; it replaces the monogram */
  image?: string;
}

/**
 * Session hue beats the session's declaration, which beats the agent's default; nothing declared means
 * no hue, and the chat column renders in the app's own text colour.
 */
export function resolveSessionTheme(
  session: Pick<Session, "theme"> | undefined,
  agent: Pick<Agent, "theme"> | undefined,
  userHue?: number,
): SessionTheme {
  if (userHue !== undefined) return { hue: userHue };
  const declared: ChatTheme | undefined = session?.theme ?? agent?.theme;
  return { hue: declared?.hue, dark: declared?.dark, light: declared?.light };
}

/** The monogram: the agent's declared avatar colour, else its declared hue, else a hue from its id. */
export function resolveAvatar(agent: Pick<Agent, "id" | "theme">): AvatarTheme {
  const theme = agent.theme;
  return {
    hue: theme?.avatar?.hue ?? theme?.hue ?? avatarHue(agent.id),
    initials: theme?.avatar?.initials,
    image: theme?.avatar?.image,
  };
}

/** CSS custom properties, typed so a test (and a component) can read them by name. */
export type ThemeStyle = CSSProperties & Record<`--${string}`, string>;

/** The custom properties the chat column needs for the scheme on screen. */
export function themeStyle(theme: SessionTheme, scheme: Scheme): ThemeStyle {
  const props: Record<string, string> = {};
  if (theme.hue !== undefined) props["--chat-hue"] = String(theme.hue);
  const overrides = scheme === "dark" ? theme.dark : theme.light;
  if (overrides?.text) props["--chat-text"] = overrides.text;
  if (overrides?.icon) props["--chat-icon"] = overrides.icon;
  return props as ThemeStyle;
}
