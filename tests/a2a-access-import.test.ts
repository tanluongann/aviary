import { describe, expect, it } from "vitest";
import {
  fleetAgentIds,
  legacyTopics,
  populateFullMeshAccess,
} from "../server/a2a-access-import.mjs";
import { parseLegacyTradingMatrix } from "../server/a2a-interest-import.mjs";

const LEGACY = `
cohort:
  internal: [coral, hazel, fennel, maple, willow]
  external: [grove, juniper]
general-exchange:
  categories: [preferences, facts]
trades:
  fennel:
    hazel: [infra, scheduling, health]
    willow: [infra, decisions]
`;

describe("legacy access-matrix import", () => {
  it("collects the union of legacy topics and active fleet ids", () => {
    const matrix = parseLegacyTradingMatrix(LEGACY);
    expect(legacyTopics(matrix)).toEqual(["preferences", "facts", "infra", "scheduling", "health", "decisions"]);
    expect(
      fleetAgentIds({
        dsh: [{ id: "fennel" }, { id: "willow" }],
        other: [{ id: "coral" }],
      }),
    ).toEqual(["coral", "fennel", "willow"]);
  });

  it("builds a full-mesh access matrix and auto-accept policies for every agent", () => {
    const policy = populateFullMeshAccess(
      {
        version: 1,
        enabled: false,
        owner: "avery",
        sharingMatrix: { owner: "avery", never_share: ["health"], cells: [] },
        interests: { hazel: { wantsFrom: { fennel: ["infra"] } } },
        externalPeers: [],
      },
      ["fennel", "hazel", "willow"],
    ) as any;
    expect(policy.enabled).toBe(true);
    expect(policy.sharingMatrix.never_share).toEqual(["health"]);
    expect(policy.interests.hazel.wantsFrom.fennel).toEqual(["infra"]);
    // 3 agents -> 6 ordered yes/no cells, with no topic list on access
    expect(policy.sharingMatrix.cells).toHaveLength(6);
    for (const cell of policy.sharingMatrix.cells) {
      expect(cell.topics).toBeUndefined();
      expect(cell.from_agent).not.toBe(cell.to.agent);
    }
    expect(policy.sharingMatrix.cells.find((c: any) => c.from_agent === "hazel" && c.to.agent === "fennel")).toBeTruthy();
    expect(policy).not.toHaveProperty("acceptPolicies");
  });

  it("can disable the channel while still populating the matrix", () => {
    const policy = populateFullMeshAccess({ version: 1, enabled: true, owner: "avery" }, ["a", "b"], {
      enabled: false,
    }) as any;
    expect(policy.enabled).toBe(false);
    expect(policy.sharingMatrix.cells).toHaveLength(2);
  });
});
