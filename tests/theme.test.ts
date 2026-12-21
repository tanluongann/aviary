// Colour resolution in three layers — session, agent, app — plus the avatar, which is the agent's own.
// The colours themselves live in tokens.css; these tests pin the numbers and the precedence.

import { describe, expect, it } from "vitest";
import { resolveAvatar, resolveSessionTheme, themeStyle } from "../src/lib/theme";
import { avatarHue } from "../src/lib/derive";
import type { Agent, Session } from "../src/types";

const agent = (theme?: Agent["theme"]): Agent => ({ id: "coral", name: "Coral", runtimes: [], theme });
const session = (theme?: Session["theme"]) => ({ theme }) as Pick<Session, "theme">;

describe("resolveSessionTheme — session, then agent, then the app", () => {
  it("lets the session's own colour beat the agent's default", () => {
    expect(resolveSessionTheme(session({ hue: 120 }), agent({ hue: 300 })).hue).toBe(120);
  });

  it("falls back to the agent's default when the session declares nothing", () => {
    expect(resolveSessionTheme(session(), agent({ hue: 300 })).hue).toBe(300);
    expect(resolveSessionTheme(undefined, agent({ hue: 300 })).hue).toBe(300);
  });

  it("has no hue when neither declares one: that is the app default, neutral text", () => {
    expect(resolveSessionTheme(session(), agent()).hue).toBeUndefined();
    // and no id-derived colour sneaks in at the session level — identity lives on the avatar
    expect(resolveSessionTheme(session(), agent()).hue).not.toBe(avatarHue("coral"));
  });

  it("lets the human's pick for this session win over both, and keeps the agent's overrides out", () => {
    const themed = resolveSessionTheme(session(), agent({ hue: 300, dark: { text: "#cfe9ff" } }), 90);
    expect(themed.hue).toBe(90);
    expect(themed.dark).toBeUndefined();
  });
});

describe("resolveAvatar — the agent's, whatever session is open", () => {
  it("uses the declared avatar hue, then the declared hue, then the id", () => {
    expect(resolveAvatar(agent({ hue: 300, avatar: { hue: 20 } })).hue).toBe(20);
    expect(resolveAvatar(agent({ hue: 300 })).hue).toBe(300);
    expect(resolveAvatar(agent()).hue).toBe(avatarHue("coral"));
  });

  it("carries the agent's monogram initials", () => {
    expect(resolveAvatar(agent({ avatar: { initials: "AT" } })).initials).toBe("AT");
    expect(resolveAvatar(agent()).initials).toBeUndefined();
  });

  it("carries the agent's own portrait, and leaves it absent when there is none", () => {
    // an image replaces the monogram in the same box; the hue is still resolved for the fallback
    expect(resolveAvatar(agent({ avatar: { image: "/api/agents/coral/avatar" } })).image).toBe("/api/agents/coral/avatar");
    expect(resolveAvatar(agent({ avatar: { image: "/api/agents/coral/avatar" } })).hue).toBe(avatarHue("coral"));
    expect(resolveAvatar(agent()).image).toBeUndefined();
  });

  it("does not move because a conversation was recoloured", () => {
    // the two axes are independent: a session hue never reaches the avatar
    const a = agent({ hue: 300, avatar: { hue: 20 } });
    resolveSessionTheme(session(), a, 90);
    expect(resolveAvatar(a).hue).toBe(20);
  });
});

describe("themeStyle", () => {
  it("hands CSS the hue, and nothing at all when there is no colour", () => {
    expect(themeStyle({ hue: 288 }, "dark")["--chat-hue"]).toBe("288");
    expect(themeStyle({}, "dark")).toEqual({});
  });

  it("applies an explicit override only in the scheme that declares it", () => {
    const themed = { hue: 200, dark: { text: "#cfe9ff" }, light: { text: "#123a58", icon: "#0b5" } };
    expect(themeStyle(themed, "dark")["--chat-text"]).toBe("#cfe9ff");
    expect(themeStyle(themed, "dark")["--chat-icon"]).toBeUndefined();
    expect(themeStyle(themed, "light")["--chat-text"]).toBe("#123a58");
    expect(themeStyle(themed, "light")["--chat-icon"]).toBe("#0b5");
  });
});
