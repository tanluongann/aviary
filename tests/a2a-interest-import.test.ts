import { describe, expect, it } from "vitest";
import {
  interestsFromLegacy,
  parseLegacyTradingMatrix,
  populateLegacyInterests,
} from "../server/a2a-interest-import.mjs";

const LEGACY = `
# comments are ignored
cohort:
  internal: [coral, hazel, fennel, maple, willow]
  external: [grove, juniper]

general-exchange:
  categories: [preferences, facts]

trades:
  fennel:
    hazel: [infra, scheduling, health]
    willow: [infra, decisions] # inline comment
  willow:
    fennel: [infra, decisions, health]
  coral:
    fennel: [infra, decisions]
`;

describe("legacy DSH interest matrix import", () => {
  it("parses cohort, general categories and source -> target trades", () => {
    expect(parseLegacyTradingMatrix(LEGACY)).toEqual({
      internal: ["coral", "hazel", "fennel", "maple", "willow"],
      external: ["grove", "juniper"],
      generalCategories: ["preferences", "facts"],
      trades: {
        fennel: { hazel: ["infra", "scheduling", "health"], willow: ["infra", "decisions"] },
        willow: { fennel: ["infra", "decisions", "health"] },
        coral: { fennel: ["infra", "decisions"] },
      },
    });
  });

  it("transposes source -> target flows into row-wants-from-column cells", () => {
    const interests = interestsFromLegacy(parseLegacyTradingMatrix(LEGACY));
    // fennel -> hazel is hazel expecting fennel's topics, plus the general internal mesh
    expect(interests.hazel.wantsFrom.fennel).toEqual([
      "preferences",
      "facts",
      "infra",
      "scheduling",
      "health",
    ]);
    // coral -> fennel is fennel expecting from coral
    expect(interests.fennel.wantsFrom.coral).toEqual(["preferences", "facts", "infra", "decisions"]);
    // general mesh reaches every internal pair, including one with no curated trade
    expect(interests.maple.wantsFrom.hazel).toEqual(["preferences", "facts"]);
    // self cells and external agents are absent
    expect(interests.hazel.wantsFrom.hazel).toBeUndefined();
    expect(interests.grove).toBeUndefined();
    expect(interests.juniper).toBeUndefined();
  });

  it("preserves access policy fields and legacy wants when populating", () => {
    const base = {
      version: 1,
      enabled: false,
      owner: "avery",
      sharingMatrix: { owner: "avery", never_share: ["health"], cells: [] },
      interests: {
        hazel: { wants: ["books"], wantsFrom: { grove: ["old"] } },
        grove: { wants: ["news"] },
      },
      externalPeers: [],
    };
    const next = populateLegacyInterests(base, parseLegacyTradingMatrix(LEGACY)) as any;
    expect(next.sharingMatrix.never_share).toEqual(["health"]);
    expect(next.enabled).toBe(false);
    expect(next.interests.hazel.wants).toEqual(["books"]);
    // legacy matrix replaces the migrated agent's map, removing stale pairs
    expect(next.interests.hazel.wantsFrom.grove).toBeUndefined();
    expect(next.interests.hazel.wantsFrom.fennel).toContain("infra");
    // an agent outside the legacy cohort is untouched
    expect(next.interests.grove).toEqual({ wants: ["news"] });
  });
});
