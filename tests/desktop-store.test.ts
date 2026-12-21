// @vitest-environment jsdom
// The frontend storage door: Electron's SQLite kv when present, localStorage fallback/migration in
// the browser.

import { afterEach, describe, expect, it } from "vitest";
import { deleteKey, listKeys, readKey, writeKey } from "../src/lib/localStore";

afterEach(() => {
  delete window.aviaryDesktop;
  window.localStorage.clear();
});

describe("local storage door", () => {
  it("falls back to localStorage in a browser", () => {
    writeKey("aviary.user.u.reads", "{}");
    expect(window.localStorage.getItem("aviary.user.u.reads")).toBe("{}");
    expect(readKey("aviary.user.u.reads")).toBe("{}");
    expect(listKeys()).toContain("aviary.user.u.reads");
    deleteKey("aviary.user.u.reads");
    expect(readKey("aviary.user.u.reads")).toBeNull();
  });

  it("uses Electron's kv store when available and migrates existing localStorage values once", () => {
    const map = new Map<string, string>();
    window.localStorage.setItem("aviary.user.u.stream", "17");
    window.aviaryDesktop = {
      kv: {
        get: (key) => map.get(key) ?? null,
        set: (key, value) => {
          map.set(key, value);
          return true;
        },
        delete: (key) => map.delete(key),
        keys: (prefix = "") => [...map.keys()].filter((key) => key.startsWith(prefix)),
      },
    };
    expect(readKey("aviary.user.u.stream")).toBe("17");
    expect(map.get("aviary.user.u.stream")).toBe("17");
    writeKey("aviary.user.u.reads", '{"x":1}');
    expect(map.get("aviary.user.u.reads")).toBe('{"x":1}');
    expect(window.localStorage.getItem("aviary.user.u.reads")).toBeNull();
    deleteKey("aviary.user.u.stream");
    expect(map.has("aviary.user.u.stream")).toBe(false);
    expect(window.localStorage.getItem("aviary.user.u.stream")).toBeNull();
    expect(listKeys()).toEqual(["aviary.user.u.reads"]);
  });
});
