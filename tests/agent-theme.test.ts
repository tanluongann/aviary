// An agent's appearance comes from its harness plugin, and Aviary keeps its own copy of the portrait.
// These tests pin the two promises that makes safe: only a valid-looking theme is passed on, and the
// stored bytes are what the browser is served.

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";

const root = mkdtempSync(join(tmpdir(), "aviary-theme-"));
process.env.AVIARY_AVATARS = join(root, "avatars");
const { extOfType, imageType, normaliseTheme, publicTheme } = await import("../server/theme.mjs");
const { storedAvatar, storeAvatar } = await import("../server/avatar-store.mjs");

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("what a plugin may say an agent looks like", () => {
  it("takes a hue, an avatar hue, initials and an image route", () => {
    expect(normaliseTheme({ hue: 288, avatar: { hue: 24, initials: "cl", image: "/avatar", version: "9-2" } })).toEqual({
      hue: 288,
      avatar: { hue: 24, initials: "CL", image: "/avatar", version: "9-2" },
    });
  });

  it("accepts the bare image route too", () => {
    // a plugin may send {"avatar":"/avatar"}; the obvious shape should work
    expect(normaliseTheme({ avatar: "/avatar" })).toEqual({ avatar: { image: "/avatar" } });
  });

  it("drops anything that is not a colour, letter initials or an image route", () => {
    expect(normaliseTheme({ hue: 400, avatar: { hue: -1, initials: "C1", image: 42 } })).toBeUndefined();
    expect(normaliseTheme({ avatar: { initials: "CC" } })).toEqual({ avatar: { initials: "CC" } });
    expect(normaliseTheme("nope")).toBeUndefined();
    expect(normaliseTheme(null)).toBeUndefined();
    expect(normaliseTheme({})).toBeUndefined();
  });

  it("maps the allowed image types and nothing else", () => {
    expect(imageType("a.GIF")).toBe("image/gif");
    expect(imageType("a.jpeg")).toBe("image/jpeg");
    expect(imageType("a.svg")).toBeUndefined();
    expect(extOfType("image/gif")).toBe("gif");
    expect(extOfType("image/jpeg; charset=binary")).toBe("jpg");
    expect(extOfType("text/html")).toBeUndefined();
  });
});

describe("what the browser is handed", () => {
  it("prefers the plugin's theme over the roster hue and points the image at the bridge", () => {
    expect(publicTheme("coral", 288, { hue: 300, avatar: { hue: 24, initials: "CL", image: "/avatar", version: "9-2" } })).toEqual({
      hue: 300,
      // never the plugin's URL: the browser only talks to Aviary — and the version is the cache key
      avatar: { hue: 24, initials: "CL", image: "/api/agents/coral/avatar?v=9-2" },
    });
  });

  it("keeps an unversioned portrait at the bare route", () => {
    expect(publicTheme("fennel", 165, { avatar: { image: "/avatar" } })).toEqual({
      hue: 165,
      avatar: { image: "/api/agents/fennel/avatar" },
    });
  });

  it("falls back to the roster hue when the plugin says nothing", () => {
    expect(publicTheme("fennel", 165, undefined)).toEqual({ hue: 165 });
    expect(publicTheme("fennel", 165, {})).toEqual({ hue: 165 });
    expect(publicTheme("fennel", 165, { avatar: { initials: "F" } })).toEqual({ hue: 165, avatar: { initials: "F" } });
  });
});

describe("the portrait Aviary keeps", () => {
  it("stores the bytes and can serve them without the plugin", () => {
    // the front end must not depend on the harness being reachable: the bridge keeps its own copy
    const gif = Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01]);
    storeAvatar("coral", "avatar.gif", gif, "42-1");
    const stored = storedAvatar("coral");
    expect(stored?.type).toBe("image/gif");
    expect(stored?.bytes.equals(gif)).toBe(true);
    // the version is what makes a copy happen only when the plugin's image really changed
    expect(stored?.stamp).toBe("42-1");
  });

  it("keeps one portrait per agent, replacing the previous file", () => {
    storeAvatar("coral", "avatar.png", Buffer.from([0x89, 0x50, 0x4e, 0x47]), "9-2");
    expect(readdirSync(join(root, "avatars", "coral")).sort()).toEqual(["avatar.png", "meta.json"]);
    expect(storedAvatar("coral")?.type).toBe("image/png");
  });

  it("answers with nothing for an agent it has never stored", () => {
    expect(storedAvatar("nobody")).toBeUndefined();
  });
});
