// The command palette's matcher: non-contiguous characters find a row, exact and boundary matches
// rank above scattered ones, every word of the query must match, and tags keep their `#` sigil.

import { describe, expect, it } from "vitest";
import { fuzzyQueryScore, fuzzyScore } from "../src/lib/fuzzy";

describe("fuzzy matching", () => {
  it("matches characters in order even when they are not adjacent", () => {
    expect(fuzzyScore("stg", "Open settings")).toBeTypeOf("number");
    expect(fuzzyScore("opst", "Open settings")).toBeTypeOf("number");
    expect(fuzzyScore("swt", "Switch to dark theme")).toBeTypeOf("number");
    // order matters: the letters are there but backwards
    expect(fuzzyScore("gtss", "Open settings")).toBeUndefined();
    expect(fuzzyScore("zz", "Open settings")).toBeUndefined();
    expect(fuzzyScore("a", "Open settings")).toBeUndefined();
  });

  it("prefers exact, prefix and word-boundary hits over scattered subsequences", () => {
    const exact = fuzzyScore("settings", "settings")!;
    const prefix = fuzzyScore("set", "settings")!;
    const wordStart = fuzzyScore("set", "Open settings")!;
    const inside = fuzzyScore("set", "reset")!;
    const scattered = fuzzyScore("stg", "Open settings")!;
    expect(exact).toBeGreaterThan(prefix);
    expect(prefix).toBeGreaterThan(wordStart);
    expect(wordStart).toBeGreaterThan(inside);
    expect(wordStart).toBeGreaterThan(scattered);
  });

  it("requires every whitespace-separated term to match some field", () => {
    const fields = [
      { text: "New session — Fennel", weight: 1 },
      { text: "dsh · fennel · agent-host", weight: 0.65 },
      { text: "new session create start Fennel fennel dsh fennel agent-host", weight: 0.45 },
    ];
    expect(fuzzyQueryScore("nw fel", fields)).toBeGreaterThan(0);
    expect(fuzzyQueryScore("fel new", fields)).toBeGreaterThan(0);
    expect(fuzzyQueryScore("new zzz", fields)).toBeUndefined();
    expect(fuzzyQueryScore("", fields)).toBe(0);
  });

  it("weights the label above keywords and keeps # as a tag sigil", () => {
    const labelHit = fuzzyQueryScore("infra", [{ text: "#infra", weight: 1 }]);
    const keywordHit = fuzzyQueryScore("infra", [{ text: "an unrelated long keyword list with infra inside", weight: 0.45 }]);
    expect(labelHit).toBeGreaterThan(keywordHit!);
    expect(fuzzyQueryScore("#inf", [{ text: "#infra", weight: 1 }])).toBeTypeOf("number");
    expect(fuzzyQueryScore("#inf", [{ text: "infra", weight: 1 }])).toBeUndefined();
  });
});
