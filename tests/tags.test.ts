import { describe, expect, it } from "vitest";
import {
  MAX_TAGS,
  cleanTag,
  normaliseTags as fromServer,
  tagProblem,
  validateTags,
} from "../server/tags.mjs";
import {
  addTags,
  normaliseTags as fromClient,
} from "../src/lib/tags";

/** The rules are written twice on purpose (the bridge is not bundled into the browser); they must agree. */
describe("the tag rules, on both sides", () => {
  it("trims, drops the search sigil and keeps the spelling", () => {
    expect(cleanTag("  #infra ")).toBe("infra");
    expect(cleanTag("##media")).toBe("media");
    expect(cleanTag(42 as unknown as string)).toBe("");
    expect(fromServer(["  #infra ", "Media"])).toEqual(["infra", "Media"]);
    expect(fromClient(["  #infra ", "Media"])).toEqual(["infra", "Media"]);
  });

  it("dedupes case-insensitively, keeping the first spelling", () => {
    expect(fromServer(["Infra", "infra", "INFRA"])).toEqual(["Infra"]);
    expect(fromClient(["Infra", "infra", "INFRA"])).toEqual(["Infra"]);
  });

  it("drops what is not a tag when reading, and refuses it when writing", () => {
    const mixed: unknown[] = ["ok", "", "two words", "-lead", "a/b", "#", "x".repeat(25), 7, "fine"];
    expect(fromServer(mixed)).toEqual(["ok", "fine"]);
    expect(fromClient(mixed.filter((v) => typeof v === "string"))).toEqual(["ok", "fine"]);
    for (const bad of ["", "two words", "-lead", "a/b", "#", "x".repeat(25)]) {
      expect(tagProblem(bad)).toBeTruthy();
      const checked = validateTags(["ok", bad]);
      expect("error" in checked && checked.error).toBeTruthy();
    }
    expect(tagProblem("a.b_c-1")).toBeUndefined();
  });

  it("reads both envelopes and caps at twelve", () => {
    const many = Array.from({ length: 20 }, (_, i) => `t${i}`);
    expect(fromServer({ tags: many })).toHaveLength(MAX_TAGS);
    expect(fromServer(many)).toHaveLength(MAX_TAGS);
    expect(fromClient(many)).toEqual(fromServer(many));
    expect(fromServer({ not: "tags" })).toEqual([]);
    expect(fromServer("nope")).toEqual([]);
    expect(fromClient("nope")).toEqual([]);
  });

  it("accepts exactly twelve on a write and refuses thirteen", () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `t${i}`);
    expect(validateTags(twelve)).toEqual({ tags: twelve });
    expect(validateTags([...twelve, "extra"])).toEqual({ error: "12 tags at most" });
    expect(validateTags("infra")).toEqual({ error: "tags must be a list" });
    // a duplicate is not a thirteenth tag
    expect(validateTags([...twelve, "T0"])).toEqual({ tags: twelve });
  });

  it("compares the two implementations on the same samples", () => {
    const samples = [
      [],
      ["infra"],
      ["#infra", "media", "INFRA"],
      ["two words", "ok", "ok", "x".repeat(30), 5],
      Array.from({ length: 15 }, (_, i) => `Tag${i}`),
    ];
    for (const sample of samples) {
      expect(fromClient(sample)).toEqual(fromServer(sample));
    }
  });
});

describe("adding tags from one input line", () => {
  it("splits on spaces and commas, strips the sigil, and skips duplicates", () => {
    expect(addTags([], "infra media, #homelab")).toEqual({ tags: ["infra", "media", "homelab"] });
    expect(addTags(["infra"], "INFRA, media")).toEqual({ tags: ["infra", "media"] });
  });

  it("says what is wrong instead of adding a bad tag", () => {
    expect(addTags(["infra"], "a/b")).toEqual({ tags: ["infra"], error: "a tag uses letters, numbers and . _ - only" });
    expect(addTags(["infra"], "x".repeat(25))).toEqual({ tags: ["infra"], error: "a tag is at most 24 characters" });
    expect(addTags(["infra"], "   ")).toEqual({ tags: ["infra"], error: "type a tag" });
  });

  it("refuses the thirteenth tag", () => {
    const twelve = Array.from({ length: 12 }, (_, i) => `t${i}`);
    expect(addTags(twelve, "extra")).toEqual({ tags: twelve, error: "12 tags at most" });
    expect(addTags(twelve, "t0")).toEqual({ tags: twelve });
  });
});
