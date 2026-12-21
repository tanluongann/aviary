import { afterEach, describe, expect, it, vi } from "vitest";
import { hydrateReads, readReads, setReadsSink, writeReads } from "../src/lib/reads";

afterEach(() => setReadsSink(undefined));

const T0 = "2026-12-12T10:00:00.000Z";
const at = (seconds: number) => new Date(Date.parse(T0) + seconds * 1000).toISOString();

describe("the read marks this browser keeps", () => {
  it("has none for a signed-out window, and caches a user's marks under their own key", () => {
    expect(readReads()).toEqual({});
    expect(readReads("avery")).toEqual({});
    writeReads({ "hazel/dsh-hazel|s1": { id: "a-2", at: at(3), u: at(3) } }, "avery");
    expect(readReads("avery")).toEqual({ "hazel/dsh-hazel|s1": { id: "a-2", at: at(3), u: at(3) } });
    expect(readReads("diana")).toEqual({});
    expect(window.localStorage.getItem("aviary.user.avery.reads")).toContain('"a-2"');
  });

  it("hands every write to the bridge, and stops when the window is gone", () => {
    const sink = vi.fn();
    setReadsSink(sink);
    writeReads({ k: { u: at(1) } }, "avery");
    expect(sink).toHaveBeenLastCalledWith("avery", { k: { u: at(1) } });
    writeReads({ k: { u: at(2) } });
    expect(sink).toHaveBeenCalledTimes(1);
  });

  it("reads a broken cache as no marks rather than failing the window", () => {
    window.localStorage.setItem("aviary.user.avery.reads", "{not json");
    expect(readReads("avery")).toEqual({});
  });

  it("folds the bridge's copy into the cache: each chat keeps how far either has read", () => {
    writeReads({ here: { id: "a-4", at: at(40), u: at(40) }, onlyHere: { u: at(5) } }, "avery");
    const merged = hydrateReads("avery", { here: { id: "a-2", at: at(20), u: at(20) }, onlyPhone: { u: at(1) } });
    expect(merged).toEqual({ here: { id: "a-4", at: at(40), u: at(40) }, onlyHere: { u: at(5) }, onlyPhone: { u: at(1) } });
    expect(readReads("avery")).toEqual(merged);
  });

  it("drops a cached entry that is not a mark", () => {
    window.localStorage.setItem("aviary.user.avery.reads", JSON.stringify({ ok: { u: T0 }, bad: { u: "soon" } }));
    expect(readReads("avery")).toEqual({ ok: { u: T0 } });
  });
});
